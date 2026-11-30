from zoneinfo import ZoneInfo

from sqlalchemy import or_, select

from app.accounting import local_midnight, measured_intervals
from app.analytics_input import fingerprint, office_features
from app.records import readings_query
from app.tables import meter_resets, meters, readings

SNAPSHOT_METER_FIELDS = ("id", "active_from", "active_to", "replaces_meter_id", "measurement_scope",
                         "heat_load_type", "include_in_total")


def period_bounds(start, end, timezone):
    zone = ZoneInfo(timezone)
    return local_midnight(start, zone), local_midnight(end, zone)


def period_snapshot(db, service_id, office, start, end):
    left, right = period_bounds(start, end, office["timezone"])
    active_meters = db.execute(select(*(meters.c[name] for name in SNAPSHOT_METER_FIELDS)).where(
        meters.c.office_resource_id == service_id, meters.c.active_from < right,
        or_(meters.c.active_to.is_(None), meters.c.active_to > left),
    ).order_by(meters.c.id)).mappings().all()
    meter_ids = [row["id"] for row in active_meters]

    revisions = readings_query().where(
        readings.c.meter_id.in_(meter_ids), ~readings.c.voided,
        readings.c.observed_at >= left, readings.c.observed_at <= right,
    ).order_by(readings.c.id)
    revision_ids = [row["revision_id"] for row in db.execute(revisions).mappings()]
    resets = db.execute(select(meter_resets.c.id).where(
        meter_resets.c.meter_id.in_(meter_ids), meter_resets.c.reset_at >= left, meter_resets.c.reset_at <= right,
    ).order_by(meter_resets.c.id)).scalars().all()
    _, intervals = measured_intervals(db, service_id)
    snapshot = snapshot_version(service_id, office, start, end, left, right, active_meters,
                                revision_ids, resets, intervals)
    return snapshot, any(row["measurement_scope"] != "office" for row in active_meters)


def snapshot_version(service_id, office, start, end, left, right, active_meters, revision_ids, resets, intervals):
    overlapping = [
        interval.model_dump(mode="json") for interval in intervals
        if interval.period_start < right and interval.period_end_exclusive > left
    ]

    return fingerprint({
        "schema": "backend_snapshot_v1",
        "service_id": service_id,
        "start": start,
        "end": end,
        "timezone": office["timezone"],
        "office_features": office_features(office),
        "weather_series_id": office["weather_series_id"],
        "meters": [dict(row) for row in active_meters],
        "reading_revision_ids": revision_ids,
        "resets": resets,
        "intervals": overlapping,
    })
