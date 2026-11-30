"""Scoped period discovery and monitoring totals derived from the existing reports."""

from contextlib import contextmanager
from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from fastapi import APIRouter, BackgroundTasks, HTTPException
from pydantic import BaseModel
from sqlalchemy import String, and_, any_, bindparam, func, literal, select, true, tuple_
from sqlalchemy.dialects.postgresql import ARRAY, insert

from app.accounting import reduction_amount
from app.analytics import positive_deviation, valid_period
from app.auth import Snapshot, SnapshotUser, office_scope
from app.db import snapshot, transaction
from app.monitoring_inputs import monitoring_inputs
from app.schemas import Id
from app.tables import (
    analytics_results, monitoring_cache, monitoring_revisions, network_monitoring_cache, office_resources, offices,
    resources,
)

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
    if office_id or user["role"] not in {"network_manager", "admin"}:
        query = select(
            office_resources.c.resource_id.label("resource"), analytics_results.c.period_start.label("start"),
            analytics_results.c.period_end_exclusive.label("end"),
        ).select_from(results).where(~offices.c.archived)
        if office_id:
            query = query.where(offices.c.id == office_id)
        return db.execute(office_scope(query, user).distinct().order_by("start", "resource")).mappings().all()

    # Step between distinct bounds through the period index, without scanning
    # every calculation in the network. Check whether each pair exists in scope.
    first = select(analytics_results.c.period_start.label("start"),
                   analytics_results.c.period_end_exclusive.label("end"))
    pair_order = (analytics_results.c.period_start, analytics_results.c.period_end_exclusive)
    pairs = first.order_by(*pair_order).limit(1).cte("period_bounds", recursive=True)
    following = first.where(tuple_(*pair_order) > tuple_(pairs.c.start, pairs.c.end)).order_by(
        *pair_order,
    ).limit(1).correlate(pairs).lateral()
    pairs = pairs.union_all(select(following.c.start, following.c.end).select_from(pairs.join(following, true())))
    exists_in_scope = office_scope(select(literal(1)).select_from(results).where(
        ~offices.c.archived, office_resources.c.resource_id == resources.c.id,
        analytics_results.c.period_start == pairs.c.start,
        analytics_results.c.period_end_exclusive == pairs.c.end,
    ).correlate(resources, pairs), user).offset(0).exists()
    query = select(resources.c.id.label("resource"), pairs.c.start, pairs.c.end).select_from(
        pairs.join(resources, true()),
    ).where(exists_in_scope).order_by(pairs.c.start, resources.c.id, pairs.c.end)
    return db.execute(query).mappings().all()


def scoped_registry(resource, user, region_id):
    registry = select(
        offices.c.id, offices.c.region_id, offices.c.timezone, offices.c.weather_series_id,
        offices.c.heated_area_m2, offices.c.heated_area_source, offices.c.placement_type,
        offices.c.latitude, offices.c.longitude, office_resources.c.id.label("service_id"),
        literal(resource).label("resource"), resources.c.unit,
        func.coalesce(monitoring_revisions.c.revision, 0).label("revision"),
    ).select_from(offices.outerjoin(office_resources, and_(
        office_resources.c.office_id == offices.c.id, office_resources.c.resource_id == resource,
    )).outerjoin(resources, resources.c.id == office_resources.c.resource_id).outerjoin(
        monitoring_revisions, monitoring_revisions.c.office_id == offices.c.id,
    )).where(~offices.c.archived)
    if region_id:
        registry = registry.where(offices.c.region_id == region_id)
    return office_scope(registry, user)


metric_fields = ("analysis_status", "peer_status", "charge", "billed", "potential", "positive_deviation")


def office_metrics(office, result, rate, charge, billed, start, end):
    excess = None
    if result is not None:
        excess = positive_deviation(SimpleNamespace(
            freshness_status="current", data_status=result["data_status"], analysis_status=result["analysis_status"],
            **{field: Decimal(result[field]) if result[field] is not None else None for field in (
                "actual_consumption", "expected_consumption", "expected_consumption_lower",
            )},
        ))
    return dict(
        office_id=office["id"], revision=office["revision"], resource=office["resource"], period_start=start,
        period_end=end, charge=charge, billed=billed, positive_deviation=excess,
        potential=reduction_amount(excess, rate) if excess is not None else None,
        analysis_status=result["analysis_status"] if result else None,
        peer_status=result["peer_status"] if result else None,
    )


def save_monitoring_cache(rows):
    rows = sorted(rows, key=lambda row: (row["resource"], row["period_start"], row["period_end"], row["office_id"]))
    with contextmanager(transaction)() as db:
        for offset in range(0, len(rows), 1500):
            insert_rows = insert(monitoring_cache).values(rows[offset:offset + 1500])
            db.execute(insert_rows.on_conflict_do_update(
                index_elements=list(monitoring_cache.primary_key),
                set_={field: insert_rows.excluded[field] for field in ("revision", *metric_fields)},
                where=monitoring_cache.c.revision <= insert_rows.excluded.revision,
            ))


def save_network_cache(resource, start, end, revision, result):
    cache = network_monitoring_cache
    statement = insert(cache).values(resource=resource, period_start=start, period_end=end, revision=revision,
                                     payload=result.model_dump(mode="json"))
    with contextmanager(transaction)() as db:
        db.execute(statement.on_conflict_do_update(
            index_elements=list(cache.primary_key),
            set_={"revision": revision, "payload": statement.excluded.payload},
            where=cache.c.revision <= revision,
        ))


def monitoring_rows(db, registry, resource, start, end, *, network=False):
    scope = registry.cte("scoped_offices")
    cache = monitoring_cache.c
    period = and_(cache.resource == resource, cache.period_start == start, cache.period_end == end)
    if network:
        # Sequentially read the selected month's cached rows. One index probe per
        # office is much slower on a cold database even with a covering period.
        cached_period = select(monitoring_cache).where(period).cte("cached_period").prefix_with("MATERIALIZED")
        cache = cached_period.c
        joined = scope.outerjoin(cached_period, and_(cache.office_id == scope.c.id, cache.revision == scope.c.revision))
    else:
        joined = scope.outerjoin(monitoring_cache, and_(period, cache.office_id == scope.c.id,
                                                       cache.revision == scope.c.revision))
    stored = select(scope.c.id, scope.c.region_id, cache.revision,
                    *(cache[field] for field in metric_fields)).select_from(joined)
    cached = db.execute(stored).mappings().all()
    missing = sorted(row["id"] for row in cached if row["revision"] is None)
    if not missing:
        return cached, []
    current = [row for row in cached if row["revision"] is not None]
    fresh = []
    for offset in range(0, len(missing), 2000):
        candidates = select(scope).where(scope.c.id == any_(bindparam(
            "monitoring_offices", missing[offset:offset + 2000], type_=ARRAY(String),
        ))).cte("offices_to_calculate")
        for office, result, rate, amount, complete, _, _ in monitoring_inputs(db, candidates, [(start, end)]):
            row = office_metrics(office, result, rate, amount, complete, start, end)
            current.append(row | {"id": office["id"], "region_id": office["region_id"]})
            fresh.append(row)
    return current, fresh


def warm_monitoring(resource, periods, batch_size):
    registry = scoped_registry(resource, {"role": "network_manager"}, None)
    scoped = registry.subquery()
    with contextmanager(snapshot)() as db:
        office_ids = db.scalars(select(scoped.c.id).order_by(scoped.c.id)).all()
    for offset in range(0, len(office_ids), batch_size):
        chunk = office_ids[offset:offset + batch_size]
        scope = registry.where(offices.c.id == any_(bindparam(
            "warm_offices", chunk, type_=ARRAY(String),
        ))).cte("offices_to_warm")
        with contextmanager(snapshot)() as db:
            rows = [office_metrics(office, result, rate, amount, complete, start, end)
                    for office, result, rate, amount, complete, start, end in monitoring_inputs(db, scope, periods)]
        save_monitoring_cache(rows)
        print(f"{resource}: {offset + len(chunk)}/{len(office_ids)} offices, {len(periods)} periods", flush=True)


@router.get("/monitoring")
def monitoring(resource: Id, start: date, end: date, db: Snapshot, user: SnapshotUser,
               region_id: Id | None = None, background_tasks: BackgroundTasks = None) -> Monitoring:
    if user["role"] not in {"network_manager", "regional_manager"}:
        raise HTTPException(403, "Monitoring requires manager access")
    if not valid_period(start, end):
        raise HTTPException(422, "Invalid period")
    network = user["role"] == "network_manager" and region_id is None
    revision = None
    if network:
        # This sum advances with each office revision. Both reads use the same
        # transaction snapshot as the office rows if the network entry is absent.
        revision = db.scalar(select(func.coalesce(func.sum(monitoring_revisions.c.revision), 0)))
        cache = network_monitoring_cache.c
        payload = db.scalar(select(cache.payload).where(cache.resource == resource, cache.period_start == start,
                                                        cache.period_end == end, cache.revision == revision))
        if payload is not None:
            return Monitoring.model_validate(payload)
    rows, fresh = monitoring_rows(db, scoped_registry(resource, user, region_id), resource, start, end,
                                  network=network)
    if fresh and background_tasks is not None:
        background_tasks.add_task(save_monitoring_cache, fresh)
    grouped = {}
    statuses = []
    for row in rows:
        region = row["region_id"]
        group = grouped.get(region)
        if group is None:
            group = grouped[region] = RegionMonitoring(id=region)
        group.offices += 1
        analysis_status = row["analysis_status"]
        peer_status = row["peer_status"]
        if analysis_status is not None:
            statuses.append(OfficeMonitoring(id=row["id"], status=analysis_status, peer_status=peer_status))
            group.assessed += int(analysis_status in {"within_expected", "review_required"})
            group.deviations += int(analysis_status == "review_required" or peer_status == "persistently_above_peers")
        if row["positive_deviation"] is not None:
            group.positive_deviation = (group.positive_deviation or Decimal(0)) + row["positive_deviation"]
        if row["potential"] is not None:
            group.potential_offices += 1
            group.potential = (group.potential or Decimal(0)) + row["potential"]
        if row["charge"] is not None:
            group.charge = (group.charge or Decimal(0)) + row["charge"]
        group.billed += int(row["billed"])
    result = Monitoring(regions=list(grouped.values()), offices=statuses)
    if network and background_tasks is not None:
        background_tasks.add_task(save_network_cache, resource, start, end, revision, result)
    return result
