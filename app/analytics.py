from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, HTTPException
from pydantic import AwareDatetime, Field, JsonValue, StringConstraints, ValidationInfo, field_validator, model_validator
from sqlalchemy import insert, select, update

from app.analytics_input import input_rows
from app.analytics_snapshot import period_bounds, period_snapshot
from app.auth import Snapshot, SnapshotUser
from app.peer_comparison import ElectricityPeerComparison, LegacyElectricityPeers
from app.records import get_row, office_row
from app.schemas import DataStatus, Id, Input, Quantity
from app.tables import analytics_results, office_resources, offices, resources

router = APIRouter(tags=["analytics"])
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
InputVersion = Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")]
OperationalStatus = Literal["NORMAL", "MINOR_DEVIATION", "MONITORING", "ACTION_REQUIRED", "DATA_QUALITY_ISSUE"]


class Hypothesis(Input):
    type: Label
    status: Label
    description: str = Field(min_length=1)
    evidence: list[Annotated[str, Field(min_length=1)]] = Field(min_length=1)
    recommended_action: str = Field(min_length=1)


class WaterUsageIndicators(Input):
    visitors: Annotated[int, Field(strict=True, ge=0)]
    liters_per_visitor: Annotated[str, StringConstraints(pattern=r"^[0-9]+(?:\.[0-9]+)?$")] | None

    @model_validator(mode="after")
    def validate_visitors(self):
        if self.visitors == 0 and self.liters_per_visitor is not None:
            raise ValueError("liters_per_visitor must be null when there are no visitors")
        return self


class EnvelopeFragment(Input):
    name: Label
    label: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)] | None = None
    conductance_w_c: Quantity


class ThermalDetails(Input):
    source: Literal["synthetic", "estimated", "observed"]
    k_envelope: Quantity
    fragments: list[EnvelopeFragment]
    wall_insulation_expected_gcal: Quantity


class AnalyticsResult(Input):
    office_id: Id
    resource: Id
    period_start: date
    period_end_exclusive: date
    timezone: Label
    unit: Label
    actual_consumption: Quantity | None = None
    expected_consumption: Quantity | None = None
    expected_consumption_lower: Quantity | None = None
    expected_consumption_upper: Quantity | None = None
    deviation_consumption: Decimal | None = None
    deviation_pct: Decimal | None = None
    scenario_avoidable_consumption: None = None
    potential_payment_savings_rub: None = None
    data_completeness: Decimal | None = Field(default=None, ge=0, le=1)
    data_status: DataStatus = "complete"
    analysis_status: Label
    operational_status: OperationalStatus | None = None
    status_reasons: list[str] = Field(default_factory=list)
    peer_comparison: ElectricityPeerComparison | LegacyElectricityPeers | dict[str, JsonValue] | None = None
    usage_indicators: WaterUsageIndicators | None = None
    thermal_details: ThermalDetails | None = None
    model_type: Label | None = None
    model_version: Label | None = None
    input_version: InputVersion | None = None
    calculated_at: AwareDatetime | None = None
    hypotheses: list[Hypothesis] = Field(default_factory=list)

    @field_validator("peer_comparison", mode="before")
    @classmethod
    def validate_electricity_peers(cls, value, fields: ValidationInfo):
        if value is None or fields.data.get("resource") != "electricity":
            return value
        if isinstance(value, LegacyElectricityPeers):
            value = value.model_dump()
        if isinstance(value, dict) and value.keys() <= LegacyElectricityPeers.model_fields.keys():
            peers = LegacyElectricityPeers.model_validate(value)
        else:
            peers = ElectricityPeerComparison.model_validate(value)
        if peers.unit != fields.data.get("unit"):
            raise ValueError("Peer unit must match the analytics result unit")
        return peers

    @model_validator(mode="after")
    def validate_result(self):
        if not valid_period(self.period_start, self.period_end_exclusive):
            raise ValueError("Expected local dates with period_end_exclusive after period_start")
        if self.usage_indicators is not None:
            if self.resource != "water" or self.analysis_status == "not_applicable":
                raise ValueError("usage_indicators are only available for water")
            if self.actual_consumption is None and self.usage_indicators.liters_per_visitor is not None:
                raise ValueError("liters_per_visitor requires measured water consumption")
        if self.thermal_details is not None and (self.resource != "heat" or self.expected_consumption is None):
            raise ValueError("Thermal details require a heat comparison")
        comparison = (
            self.expected_consumption, self.expected_consumption_lower, self.expected_consumption_upper,
            self.deviation_consumption,
        )
        if self.analysis_status in {"insufficient_data", "not_applicable"}:
            if not self.status_reasons or any(not reason.strip() for reason in self.status_reasons):
                raise ValueError(f"{self.analysis_status} requires at least one status_reasons code")
            if self.analysis_status == "not_applicable" and self.status_reasons != ["resource_absent"]:
                raise ValueError("not_applicable requires the resource_absent reason")
            if any(value is not None for value in (*comparison, self.deviation_pct, self.peer_comparison)):
                raise ValueError("Unavailable comparison fields must be null")
            if self.actual_consumption is not None:
                if "measurement_scope_not_office" in self.status_reasons:
                    raise ValueError("Office consumption must be null for a non-office meter")
                if "resource_absent" in self.status_reasons:
                    raise ValueError("Office consumption must be null for an absent resource")
            return self
        if self.input_version is None or self.actual_consumption is None or any(value is None for value in comparison):
            raise ValueError("A completed comparison requires an exported input, fact, prediction, range and deviation")
        if not self.expected_consumption_lower <= self.expected_consumption <= self.expected_consumption_upper:
            raise ValueError("Expected consumption must be within its prediction range")
        if self.deviation_consumption != self.actual_consumption - self.expected_consumption:
            raise ValueError("deviation_consumption must equal actual_consumption minus expected_consumption")
        return self


class AnalyticsImport(AnalyticsResult):
    model_type: Label
    model_version: Label
    calculated_at: AwareDatetime

    # Both fields can be present in the draft context.md payload.
    payment_type: Literal["metered", "fixed", "mixed"] | None = None
    freshness_status: Literal["current", "stale"] | None = None

    @model_validator(mode="after")
    def validate_peer_status(self):
        peers = self.peer_comparison
        if self.resource == "electricity" and isinstance(peers, ElectricityPeerComparison):
            peers.check_current_month_status()
        return self


class AnalyticsResponse(AnalyticsResult):
    freshness_status: Literal["current", "stale"] | None = None


def valid_period(start, end):
    return start < end and start.year >= 2 and end.year <= 9998


def matching_inputs(db, service_id, start, end, timezone):
    start_utc, end_utc = period_bounds(start, end, timezone)
    return {
        row["input_version"]: row
        for row in input_rows(db, service_id=service_id)
        if datetime.fromisoformat(row["period_start"]) == start_utc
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


def import_result(db, imported) -> bool | None:
    result = AnalyticsResult.model_validate(imported.model_dump(exclude={"payment_type", "freshness_status"}))
    office = db.execute(select(offices).where(
        offices.c.id == result.office_id,
    ).with_for_update()).mappings().one_or_none()
    unit = db.scalar(select(resources.c.unit).where(resources.c.id == result.resource))
    if office is None or unit is None:
        raise ValueError("Office and resource must exist")
    if result.unit != unit or result.timezone != office["timezone"]:
        raise ValueError("Unit and timezone must match the resource and office")

    service_id = service_for_resource(db, result.office_id, result.resource)
    resource_absent = (
        result.analysis_status in {"insufficient_data", "not_applicable"} and "resource_absent" in result.status_reasons
    )
    if not service_id:
        if resource_absent:
            return None
        raise ValueError("Office and resource must refer to an existing resource connection")
    if resource_absent:
        raise ValueError("resource_absent does not apply to a connected resource")

    unavailable = result.analysis_status == "insufficient_data"
    supplied_version = result.input_version
    snapshot = None
    query = results_query(service_id, result.period_start, result.period_end_exclusive).where(
        analytics_results.c.model_type == result.model_type,
        analytics_results.c.model_version == result.model_version,
    )
    if unavailable:
        snapshot, has_non_office_meter = period_snapshot(
            db, service_id, office, result.period_start, result.period_end_exclusive,
        )
        if "measurement_scope_not_office" in result.status_reasons and not has_non_office_meter:
            raise ValueError("measurement_scope_not_office requires an active non-office meter")
        if supplied_version is None:
            if "no_exact_interval" in result.status_reasons:
                sources = matching_inputs(
                    db, service_id, result.period_start, result.period_end_exclusive, office["timezone"],
                )
                if any(source["measurement_scope"] == "office" for source in sources.values()):
                    raise ValueError("no_exact_interval does not apply: an exact office interval is now available")
            previous_attempts = db.execute(query.where(
                analytics_results.c.calculated_at == result.calculated_at,
                analytics_results.c.input_version == analytics_results.c.backend_snapshot,
            )).mappings()
            if any(
                AnalyticsResult.model_validate(row["payload"]).model_dump(exclude={"input_version"})
                == result.model_dump(exclude={"input_version"})
                for row in previous_attempts
            ):
                return False
            result.input_version = snapshot

    existing = db.execute(query.where(
        analytics_results.c.input_version == result.input_version,
        analytics_results.c.backend_snapshot == snapshot,
    )).mappings().one_or_none()
    if existing:
        previous = AnalyticsResult.model_validate(existing["payload"])
        if previous.model_dump(exclude={"calculated_at"}) == result.model_dump(exclude={"calculated_at"}):
            return False
        shared_fields = {"calculated_at", "usage_indicators"}
        if (
            result.resource == "water"
            and previous.model_dump(exclude=shared_fields) == result.model_dump(exclude=shared_fields)
        ):
            if result.usage_indicators is None:
                return False
            if previous.usage_indicators is None:
                enriched = previous.model_copy(update={"usage_indicators": result.usage_indicators})
                db.execute(update(analytics_results).where(analytics_results.c.id == existing["id"]).values(
                    payload=enriched.model_dump(mode="json"),
                ))
                return True
        raise ValueError("A different result already exists for this input and model version")

    if supplied_version is not None:
        sources = matching_inputs(db, service_id, result.period_start, result.period_end_exclusive, office["timezone"])
        source = sources.get(supplied_version)
        if source is None or (not unavailable and source["measurement_scope"] != "office"):
            raise ValueError("input_version does not match a current exported interval for this period")
        if "measurement_scope_not_office" in result.status_reasons and source["measurement_scope"] == "office":
            raise ValueError("measurement_scope_not_office requires an export from a non-office meter")
        if result.actual_consumption is not None and (
            source["measurement_scope"] != "office" or Decimal(source["consumption"]) != result.actual_consumption
        ):
            raise ValueError("Actual consumption must match the exported office interval")
    elif result.actual_consumption is not None:
        raise ValueError("Actual consumption requires a current exported office interval")

    db.execute(insert(analytics_results).values(
        id=uuid4().hex, office_resource_id=service_id,
        period_start=result.period_start, period_end_exclusive=result.period_end_exclusive,
        input_version=result.input_version, backend_snapshot=snapshot, model_type=result.model_type,
        model_version=result.model_version,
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
    if service_id is None:
        resource_row = get_row(db, select(resources.c.unit).where(resources.c.id == resource))
        return AnalyticsResponse(
            office_id=office_id, resource=resource, timezone=office["timezone"], unit=resource_row["unit"],
            period_start=start, period_end_exclusive=end, data_status="not_applicable",
            analysis_status="not_applicable", status_reasons=["resource_absent"],
        )
    query = results_query(service_id, start, end).order_by(
        analytics_results.c.calculated_at.desc(), analytics_results.c.id,
    )
    rows = db.execute(query).mappings().all()
    if not rows:
        raise HTTPException(404, "Analytics result not found")

    office_versions = set()
    if any(row["backend_snapshot"] is None for row in rows):
        sources = matching_inputs(db, service_id, start, end, office["timezone"])
        office_versions = {version for version, source in sources.items() if source["measurement_scope"] == "office"}
    snapshot = None
    if any(row["backend_snapshot"] is not None for row in rows):
        snapshot, _ = period_snapshot(db, service_id, office, start, end)

    def is_current(row):
        if row["backend_snapshot"] is not None:
            return row["backend_snapshot"] == snapshot
        return row["input_version"] in office_versions

    current = next((row for row in rows if is_current(row)), None)
    row = current if current is not None else rows[0]
    payload = dict(row["payload"])
    if payload["analysis_status"] == "insufficient_data" and not payload.get("operational_status"):
        payload["operational_status"] = "DATA_QUALITY_ISSUE"
    return AnalyticsResponse(**payload, freshness_status="current" if current is not None else "stale")
