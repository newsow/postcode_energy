from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException
from pydantic import AwareDatetime, Field, JsonValue, StringConstraints, model_validator
from sqlalchemy import insert, select

from app.accounting import local_midnight
from app.analytics_input import input_rows
from app.auth import Snapshot, SnapshotUser
from app.records import office_row
from app.schemas import DataStatus, Id, Input, Quantity
from app.tables import analytics_results, office_resources, offices

router = APIRouter(tags=["analytics"])
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
InputVersion = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]


class Hypothesis(Input):
    type: Label
    status: Label
    description: str = Field(min_length=1)
    evidence: list[Annotated[str, Field(min_length=1)]] = Field(min_length=1)
    recommended_action: str = Field(min_length=1)


class AnalyticsResult(Input):
    office_id: Id
    resource: Id
    period_start: date
    period_end_exclusive: date
    timezone: Label
    unit: Label
    actual_consumption: Quantity
    expected_consumption: Quantity
    expected_consumption_lower: Quantity
    expected_consumption_upper: Quantity
    deviation_consumption: Decimal
    deviation_pct: Decimal | None = None
    scenario_avoidable_consumption: None = None
    potential_payment_savings_rub: None = None
    data_completeness: Decimal | None = Field(default=None, ge=0, le=1)
    data_status: DataStatus = "complete"
    analysis_status: Label
    status_reasons: list[str] = Field(default_factory=list)
    peer_comparison: dict[str, JsonValue] | None = None
    model_type: Label
    model_version: Label
    input_version: InputVersion
    calculated_at: AwareDatetime
    hypotheses: list[Hypothesis] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_result(self):
        if not valid_period(self.period_start, self.period_end_exclusive):
            raise ValueError("Expected local dates with period_end_exclusive after period_start")
        if not self.expected_consumption_lower <= self.expected_consumption <= self.expected_consumption_upper:
            raise ValueError("Expected consumption must be within its prediction range")
        if self.deviation_consumption != self.actual_consumption - self.expected_consumption:
            raise ValueError("deviation_consumption must equal actual_consumption minus expected_consumption")
        return self


class AnalyticsImport(AnalyticsResult):
    # Both fields can be present in the draft context.md payload.
    payment_type: Literal["metered", "fixed", "mixed"] | None = None
    freshness_status: Literal["current", "stale"] | None = None


class AnalyticsResponse(AnalyticsResult):
    freshness_status: Literal["current", "stale"]


def valid_period(start, end):
    return start < end and start.year >= 2 and end.year <= 9998


def matching_inputs(db, service_id, start, end, timezone):
    zone = ZoneInfo(timezone)
    start_utc, end_utc = local_midnight(start, zone), local_midnight(end, zone)
    return {
        row["input_version"]: row
        for row in input_rows(db, service_id=service_id)
        if row["measurement_scope"] == "office"
        and datetime.fromisoformat(row["period_start"]) == start_utc
        and datetime.fromisoformat(row["period_end_exclusive"]) == end_utc
    }


def service_for_resource(db, office_id, resource):
    return db.scalar(select(office_resources.c.id).where(
        office_resources.c.office_id == office_id, office_resources.c.resource_id == resource,
    ))


def results_query(service_id, start, end):
    return select(analytics_results).where(
        analytics_results.c.office_resource_id == service_id,
        analytics_results.c.period_start == start,
        analytics_results.c.period_end_exclusive == end,
    )


def import_result(db, imported):
    result = AnalyticsResult.model_validate(imported.model_dump(exclude={"payment_type", "freshness_status"}))
    office = db.execute(select(offices.c.timezone).where(
        offices.c.id == result.office_id,
    ).with_for_update()).mappings().one_or_none()
    service_id = service_for_resource(db, result.office_id, result.resource)
    if office is None or not service_id:
        raise ValueError("Office and resource must refer to an existing resource connection")

    query = results_query(service_id, result.period_start, result.period_end_exclusive)
    existing = db.execute(query.where(
        analytics_results.c.input_version == result.input_version,
        analytics_results.c.model_type == result.model_type,
        analytics_results.c.model_version == result.model_version,
    )).mappings().one_or_none()
    if existing:
        previous = AnalyticsResult.model_validate(existing["payload"])
        if previous.model_dump(exclude={"calculated_at"}) == result.model_dump(exclude={"calculated_at"}):
            return False
        raise ValueError("A different result already exists for this input and model version")

    sources = matching_inputs(db, service_id, result.period_start, result.period_end_exclusive, office["timezone"])
    source = sources.get(result.input_version)
    if not source:
        raise ValueError("input_version does not match a current exported office interval for this period")
    if (
        source["unit"] != result.unit or source["timezone"] != result.timezone
        or Decimal(source["consumption"]) != result.actual_consumption
    ):
        raise ValueError("Unit, timezone and actual consumption must match the exported interval")

    db.execute(insert(analytics_results).values(
        id=uuid4().hex, office_resource_id=service_id,
        period_start=result.period_start, period_end_exclusive=result.period_end_exclusive,
        input_version=result.input_version, model_type=result.model_type, model_version=result.model_version,
        calculated_at=result.calculated_at, payload=result.model_dump(mode="json"),
    ))
    return True


@router.get("/offices/{office_id}/analytics")
def get_analytics(office_id: Id, resource: Id, start: date, end: date,
                  db: Snapshot, user: SnapshotUser) -> AnalyticsResponse:
    if not valid_period(start, end):
        raise HTTPException(422, "Expected a valid period with end after start")
    office = office_row(db, user, office_id)
    service_id = service_for_resource(db, office_id, resource)
    query = results_query(service_id, start, end).order_by(
        analytics_results.c.calculated_at.desc(), analytics_results.c.id,
    )
    rows = db.execute(query).mappings().all() if service_id else []
    if not rows:
        raise HTTPException(404, "Analytics result not found")

    sources = matching_inputs(db, service_id, start, end, office["timezone"])
    current = next((row for row in rows if row["input_version"] in sources), None)
    row = current if current is not None else rows[0]
    return AnalyticsResponse(**row["payload"], freshness_status="current" if current is not None else "stale")
