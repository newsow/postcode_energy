"""Scoped period discovery and monitoring totals derived from the existing reports."""

from datetime import date
from decimal import Decimal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel
from sqlalchemy import select

from app.accounting import report
from app.analytics import get_analytics, positive_deviation, valid_period
from app.auth import Snapshot, SnapshotUser, office_scope
from app.schemas import Id
from app.tables import analytics_results, contracts, office_resources, offices

router = APIRouter(tags=["monitoring"])
connections = offices.join(office_resources)
results = connections.join(analytics_results)


class AnalysisPeriod(BaseModel):
    resource: Id
    start: date
    end: date


class RegionMonitoring(BaseModel):
    id: Id
    offices: int = 0
    assessed: int = 0
    deviations: int = 0
    charge: Decimal | None = None
    billed: int = 0
    potential: Decimal | None = None
    potential_offices: int = 0
    positive_deviation: Decimal | None = None


class OfficeMonitoring(BaseModel):
    id: Id
    status: str
    peer_status: str | None = None


class Monitoring(BaseModel):
    regions: list[RegionMonitoring]
    offices: list[OfficeMonitoring]


@router.get("/analysis-periods")
def periods(db: Snapshot, user: SnapshotUser, office_id: Id | None = None) -> list[AnalysisPeriod]:
    query = select(
        office_resources.c.resource_id.label("resource"), analytics_results.c.period_start.label("start"),
        analytics_results.c.period_end_exclusive.label("end"),
    ).select_from(results).where(~offices.c.archived)
    if office_id:
        query = query.where(offices.c.id == office_id)
    return db.execute(office_scope(query, user).distinct().order_by("start", "resource")).mappings().all()


@router.get("/monitoring")
def monitoring(resource: Id, start: date, end: date, db: Snapshot, user: SnapshotUser,
               region_id: Id | None = None) -> Monitoring:
    if user["role"] not in {"network_manager", "regional_manager"}:
        raise HTTPException(403, "Monitoring requires manager access")
    if not valid_period(start, end):
        raise HTTPException(422, "Invalid period")
    registry = select(offices.c.id, offices.c.region_id).where(~offices.c.archived)
    assessments = select(offices.c.id).select_from(results).where(
        office_resources.c.resource_id == resource, analytics_results.c.period_start == start,
        analytics_results.c.period_end_exclusive == end,
    )
    charges = select(offices.c.id).select_from(connections.join(contracts)).where(
        office_resources.c.resource_id == resource,
        contracts.c.valid_from < end, (contracts.c.valid_to.is_(None) | (contracts.c.valid_to > start)),
    )
    if region_id:
        registry = registry.where(offices.c.region_id == region_id)
        assessments = assessments.where(offices.c.region_id == region_id)
        charges = charges.where(offices.c.region_id == region_id)
    assessed_ids = set(db.scalars(office_scope(assessments, user).where(~offices.c.archived).distinct()))
    charge_ids = set(db.scalars(office_scope(charges, user).where(~offices.c.archived).distinct()))
    grouped = {}
    statuses = []
    for office_id, region in db.execute(office_scope(registry, user)):
        group = grouped.setdefault(region, RegionMonitoring(id=region))
        group.offices += 1
        if office_id in assessed_ids:
            result = get_analytics(office_id, resource, start, end, db, user)
            if result.freshness_status == "current":
                peers = result.peer_comparison
                peer_status = peers.get("status") if isinstance(peers, dict) else getattr(peers, "status", None)
                statuses.append(OfficeMonitoring(id=office_id, status=result.analysis_status, peer_status=peer_status))
                group.assessed += int(result.analysis_status in {"within_expected", "review_required"})
                group.deviations += int(result.analysis_status == "review_required" or peer_status == "persistently_above_peers")
                excess = positive_deviation(result)
                if excess is not None:
                    group.positive_deviation = (group.positive_deviation or Decimal(0)) + excess
                if result.potential_payment_savings_rub is not None:
                    group.potential_offices += 1
                    group.potential = (group.potential or Decimal(0)) + result.potential_payment_savings_rub
        if office_id in charge_ids:
            bill = report(office_id, resource, start, end, db, user)
            amount = bill.charge_rub if bill.charge_rub is not None else bill.known_charge_rub
            if amount is not None:
                group.charge = (group.charge or Decimal(0)) + amount
            group.billed += int(bill.billing_status == "complete")
    return Monitoring(regions=list(grouped.values()), offices=statuses)
