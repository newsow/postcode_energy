from calendar import monthrange
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import Field, field_validator, model_validator
from sqlalchemy import select

from app.auth import Admin, Db, Snapshot, SnapshotUser
from app.records import add, conflict, office_row, service_office
from app.reference import contained, get_contract
from app.schemas import BillingPeriod, Id, Input, Name, Reason
from app.tables import contracts, office_resources, temperature_schedules, temperature_statements

router = APIRouter(tags=["heat supply"])

Temperature = Annotated[Decimal, Field(ge=Decimal("-273.15"), max_digits=12, decimal_places=6)]
Tolerance = Annotated[Decimal, Field(ge=0, max_digits=12, decimal_places=6)]
DayStatus = Literal["within_tolerance", "below_tolerance", "above_tolerance", "insufficient_data"]
DayReason = Literal[
    "missing_contract", "missing_schedule", "missing_measurement", "delivery_point_mismatch",
    "weather_source_mismatch", "missing_outdoor_temperature", "missing_supply_temperature",
    "outdoor_temperature_outside_schedule",
]
DISPLAY_PRECISION = Decimal("0.000001")


class SchedulePoint(Input):
    outdoor_temperature_c: Temperature
    expected_supply_temperature_c: Temperature


class ScheduleImport(BillingPeriod):
    delivery_point_id: Id
    delivery_point_name: Name
    weather_source: Name
    document_ref: Reason | None = None
    tolerance_c: Tolerance
    points: list[SchedulePoint] = Field(min_length=2)

    @field_validator("points")
    @classmethod
    def sorted_points(cls, points: list[SchedulePoint]) -> list[SchedulePoint]:
        if len({point.outdoor_temperature_c for point in points}) != len(points):
            raise ValueError("Schedule outdoor temperatures must be unique")
        return sorted(points, key=lambda point: point.outdoor_temperature_c)


class ScheduleResult(ScheduleImport):
    id: Id
    contract_id: Id
    author_id: Id


class StatementRow(Input):
    date: date
    outdoor_temperature_c: Temperature | None
    actual_supply_temperature_c: Temperature | None


class StatementImport(Input):
    month: date
    delivery_point_id: Id
    weather_source: Name
    supply_source: Name
    document_ref: Reason | None = None
    rows: list[StatementRow] = Field(min_length=1, max_length=31)

    @model_validator(mode="after")
    def check_rows(self):
        if self.month.day != 1:
            raise ValueError("month must be the first day of a calendar month")
        if len({row.date for row in self.rows}) != len(self.rows):
            raise ValueError("Statement dates must be unique")
        if any(row.date.replace(day=1) != self.month for row in self.rows):
            raise ValueError("Statement dates must fall within month")
        self.rows.sort(key=lambda row: row.date)
        return self


class StatementResult(StatementImport):
    id: Id
    contract_id: Id
    author_id: Id


class HeatSupplyDay(Input):
    date: date
    status: DayStatus = "insufficient_data"
    reason_code: DayReason | None = None
    contract_id: Id | None = None
    schedule_id: Id | None = None
    statement_id: Id | None = None
    delivery_point_id: Id | None = None
    delivery_point_name: Name | None = None
    measurement_point_id: Id | None = None
    contract_weather_source: Name | None = None
    weather_source: Name | None = None
    supply_source: Name | None = None
    schedule_document_ref: Reason | None = None
    statement_document_ref: Reason | None = None
    outdoor_temperature_c: Decimal | None = None
    actual_supply_temperature_c: Decimal | None = None
    expected_supply_temperature_c: Decimal | None = None
    tolerance_c: Decimal | None = None
    deviation_c: Decimal | None = None
    outside_tolerance_by_c: Decimal | None = None


class HeatSupplyReport(Input):
    office_id: Id
    month: date
    timezone: str
    checked_days: int
    below_tolerance_days: int
    above_tolerance_days: int
    insufficient_data_days: int
    days: list[HeatSupplyDay]


def heat_contract_for_import(db, user, contract_id):
    contract = get_contract(contract_id, db, user)
    service_office(db, user, contract["office_resource_id"], active=True, lock=True)
    contract = get_contract(contract_id, db, user)
    resource_id = db.scalar(select(office_resources.c.resource_id).where(
        office_resources.c.id == contract["office_resource_id"],
    ))
    if resource_id != "heat":
        conflict("Temperature data requires a heat contract")
    return contract


def save_import(db, table, query, body, contract_id, author_id, rows_field):
    existing = db.execute(query).mappings().one_or_none()
    values = body.model_dump()
    if existing is not None:
        stored = dict(existing)
        if "id" in values and body.id is None:
            stored["id"] = None
        if type(body).model_validate({key: stored[key] for key in values}) != body:
            conflict("Different temperature data is already stored for this key")
        return existing
    values[rows_field] = body.model_dump(mode="json")[rows_field]
    return add(db, table, dict(values, contract_id=contract_id, author_id=author_id))


@router.post("/contracts/{contract_id}/temperature-schedules", status_code=201)
def import_schedule(contract_id: Id, body: ScheduleImport, db: Db, user: Admin) -> ScheduleResult:
    contract = heat_contract_for_import(db, user, contract_id)
    if not contained(body.valid_from, body.valid_to, contract):
        conflict("Temperature schedule must be within the contract period")
    query = select(temperature_schedules).where(
        temperature_schedules.c.contract_id == contract_id,
        temperature_schedules.c.valid_from == body.valid_from,
    )
    return save_import(db, temperature_schedules, query, body, contract_id, user["id"], "points")


@router.post("/contracts/{contract_id}/temperature-statements", status_code=201)
def import_statement(contract_id: Id, body: StatementImport, db: Db, user: Admin) -> StatementResult:
    contract = heat_contract_for_import(db, user, contract_id)
    if not covers(contract, body.rows[0].date) or not covers(contract, body.rows[-1].date):
        conflict("Statement dates must be within the contract period")
    query = select(temperature_statements).where(
        temperature_statements.c.contract_id == contract_id, temperature_statements.c.month == body.month,
        temperature_statements.c.delivery_point_id == body.delivery_point_id,
    )
    return save_import(db, temperature_statements, query, body, contract_id, user["id"], "rows")


def covers(record, day):
    return record["valid_from"] <= day and (record["valid_to"] is None or day < record["valid_to"])


def compare_temperatures(result, points):
    outdoor = result.outdoor_temperature_c
    for left, right in zip(points, points[1:]):
        low, high = left.outdoor_temperature_c, right.outdoor_temperature_c
        if low <= outdoor <= high:
            span = high - low
            # Compare before dividing so rounding never changes a day at the tolerance boundary.
            weighted = (high - outdoor) * left.expected_supply_temperature_c + (
                outdoor - low
            ) * right.expected_supply_temperature_c
            result.expected_supply_temperature_c = (weighted / span).quantize(DISPLAY_PRECISION)
            if result.actual_supply_temperature_c is None:
                result.reason_code = "missing_supply_temperature"
                return
            delta = result.actual_supply_temperature_c * span - weighted
            limit = result.tolerance_c * span
            result.deviation_c = (delta / span).quantize(DISPLAY_PRECISION)
            result.outside_tolerance_by_c = (max(Decimal(0), abs(delta) - limit) / span).quantize(
                DISPLAY_PRECISION,
            )
            if delta < -limit:
                result.status = "below_tolerance"
            elif delta > limit:
                result.status = "above_tolerance"
            else:
                result.status = "within_tolerance"
            return
    result.reason_code = "outdoor_temperature_outside_schedule"


def report_day(day, contract, schedule, measurements):
    result = HeatSupplyDay(date=day)
    if contract is None:
        result.reason_code = "missing_contract"
        return result
    result.contract_id = contract["id"]
    point_id = schedule.delivery_point_id if schedule else None
    if schedule:
        result.schedule_id = schedule.id
        result.delivery_point_id = point_id
        result.delivery_point_name = schedule.delivery_point_name
        result.contract_weather_source = schedule.weather_source
        result.schedule_document_ref = schedule.document_ref
        result.tolerance_c = schedule.tolerance_c
    measurement = measurements.get(point_id)
    if measurement is None and len(measurements) == 1:
        measurement = next(iter(measurements.values()))
    if measurement is not None:
        statement, row = measurement
        result.statement_id = statement.id
        result.measurement_point_id = statement.delivery_point_id
        result.weather_source = statement.weather_source
        result.supply_source = statement.supply_source
        result.statement_document_ref = statement.document_ref
        result.outdoor_temperature_c = row.outdoor_temperature_c
        result.actual_supply_temperature_c = row.actual_supply_temperature_c

    if schedule is None:
        result.reason_code = "missing_schedule"
    elif measurements and result.measurement_point_id != point_id:
        result.reason_code = "delivery_point_mismatch"
    elif measurement is None:
        result.reason_code = "missing_measurement"
    elif result.weather_source != schedule.weather_source:
        result.reason_code = "weather_source_mismatch"
    elif result.outdoor_temperature_c is None:
        result.reason_code = "missing_outdoor_temperature"
    else:
        compare_temperatures(result, schedule.points)
    return result


@router.get("/offices/{office_id}/heat-supply")
def heat_supply_report(office_id: Id, month: date, db: Snapshot, user: SnapshotUser) -> HeatSupplyReport:
    if month.day != 1:
        raise HTTPException(422, "month must be the first day of a calendar month")
    office = office_row(db, user, office_id)
    last = month.replace(day=monthrange(month.year, month.month)[1])
    active_contracts = db.execute(select(contracts).join(office_resources).where(
        office_resources.c.office_id == office_id, office_resources.c.resource_id == "heat",
        contracts.c.valid_from <= last, (contracts.c.valid_to.is_(None) | (contracts.c.valid_to > month)),
    )).mappings().all()
    contract_ids = [contract["id"] for contract in active_contracts]
    schedules = [ScheduleResult.model_validate(row) for row in db.execute(select(temperature_schedules).where(
        temperature_schedules.c.contract_id.in_(contract_ids), temperature_schedules.c.valid_from <= last,
        (temperature_schedules.c.valid_to.is_(None) | (temperature_schedules.c.valid_to > month)),
    )).mappings()]
    measurements = {}
    for row in db.execute(select(temperature_statements).where(
        temperature_statements.c.contract_id.in_(contract_ids), temperature_statements.c.month == month,
    )).mappings():
        statement = StatementResult.model_validate(row)
        for row in statement.rows:
            measurements.setdefault((statement.contract_id, row.date), {})[statement.delivery_point_id] = (
                statement, row,
            )

    days = []
    for number in range(1, last.day + 1):
        day = month.replace(day=number)
        contract = next((row for row in active_contracts if covers(row, day)), None)
        contract_id = contract["id"] if contract else None
        schedule = next((row for row in schedules if row.contract_id == contract_id and
                         row.valid_from <= day and (row.valid_to is None or day < row.valid_to)), None)
        days.append(report_day(day, contract, schedule, measurements.get((contract_id, day), {})))
    insufficient = sum(day.status == "insufficient_data" for day in days)
    return HeatSupplyReport(
        office_id=office_id, month=month, timezone=office["timezone"], days=days,
        checked_days=len(days) - insufficient, insufficient_data_days=insufficient,
        below_tolerance_days=sum(day.status == "below_tolerance" for day in days),
        above_tolerance_days=sum(day.status == "above_tolerance" for day in days),
    )
