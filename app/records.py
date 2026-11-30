from datetime import UTC, datetime
from uuid import uuid4

from fastapi import HTTPException
from pydantic import ValidationError
from sqlalchemy import insert, select, update

from app.auth import office_scope
from app.tables import meter_resets, meters, office_resources, offices, readings, revisions


def get_row(db, query):
    row = db.execute(query).mappings().one_or_none()
    if row is None:
        raise HTTPException(404, "Record not found")
    return dict(row)


def add(db, table, values):
    row = {**values, "id": values.get("id") or uuid4().hex}
    return get_row(db, insert(table).values(row).returning(table))


def change(db, table, record_id, values):
    return get_row(db, update(table).where(table.c.id == record_id).values(values).returning(table))


def conflict(message):
    raise HTTPException(409, message)


def merged(model, old, changes):
    data = {key: old[key] for key in model.model_fields if key in old}
    try:
        return model.model_validate(data | changes)
    except ValidationError as error:
        raise HTTPException(422, error.errors(include_context=False, include_input=False)) from None


def office_row(db, user, office_id, *, lock=False, active=False):
    query = office_scope(select(offices).where(offices.c.id == office_id), user)
    if lock:
        query = query.with_for_update()
    office = get_row(db, query)
    if active and office["archived"]:
        conflict("Office is archived")
    return office


connection_office = office_resources.join(offices)
meter_office = meters.join(connection_office)


def service_office(db, user, service_id, *, lock=False, active=False):
    query = select(office_resources.c.office_id).select_from(connection_office).where(
        office_resources.c.id == service_id,
    )
    service = get_row(db, office_scope(query, user))
    return office_row(db, user, service["office_id"], lock=lock, active=active)


def meter_row(db, user, meter_id, *, lock=False):
    query = office_scope(select(meters).select_from(meter_office).where(meters.c.id == meter_id), user)
    meter = get_row(db, query)
    if lock:
        service_office(db, user, meter["office_resource_id"], lock=True, active=True)
        meter = get_row(db, query)
    return meter


def reading_revision_query(source):
    latest = select(revisions).where(revisions.c.reading_id == source.c.id).order_by(
        revisions.c.revision.desc(),
    ).limit(1).lateral("latest_reading_revision")
    fields = [column for column in latest.c if column.name not in {"id", "reading_id"}]
    return select(source.c.id, source.c.meter_id, latest.c.id.label("revision_id"), *fields).select_from(
        source.join(latest, source.c.id == latest.c.reading_id),
    )


def readings_query():
    return reading_revision_query(readings).join(meter_office, readings.c.meter_id == meters.c.id)


def check_observed_at(meter, moment):
    if moment < meter["active_from"] or (meter["active_to"] is not None and moment > meter["active_to"]):
        raise HTTPException(422, "Timestamp falls outside meter lifetime")
    if moment > datetime.now(UTC):
        raise HTTPException(422, "Timestamp is in the future")


def reading_response(row, reading_id, meter_id):
    data = dict(row)
    revision_id = data.pop("id")
    data.pop("reading_id")
    return dict(data, id=reading_id, revision_id=revision_id, meter_id=meter_id)


def write_revision(db, reading, values, *, author, reason, revision, voided=False):
    row = add(db, revisions, {
        **values, "reading_id": reading["id"], "author_id": author,
        "reason": reason, "revision": revision, "voided": voided,
    })
    return reading_response(row, reading["id"], reading["meter_id"])


def check_meter_change(db, candidate, old=None):
    replacement_id = candidate["replaces_meter_id"]
    if replacement_id:
        previous = get_row(db, select(meters).where(
            meters.c.id == replacement_id, meters.c.office_resource_id == candidate["office_resource_id"],
        ))
        if previous["active_to"] is None or previous["active_to"] > candidate["active_from"]:
            conflict("Close the previous meter before the replacement starts")
    if old is None:
        return
    successor_start = db.scalar(select(meters.c.active_from).where(meters.c.replaces_meter_id == old["id"]))
    if successor_start is not None and (
        candidate["active_to"] is None or candidate["active_to"] > successor_start
    ):
        conflict("Meter cannot overlap its replacement")
    for table, moment in [(revisions, revisions.c.observed_at), (meter_resets, meter_resets.c.reset_at)]:
        query = select(moment).select_from(table)
        if table is revisions:
            query = query.join(readings).where(readings.c.meter_id == old["id"])
        else:
            query = query.where(meter_resets.c.meter_id == old["id"])
        first = db.scalar(query.order_by(moment).limit(1))
        last = db.scalar(query.order_by(moment.desc()).limit(1))
        if first is not None and (first < candidate["active_from"] or (
            candidate["active_to"] is not None and last > candidate["active_to"]
        )):
            conflict("Meter lifetime must retain its reading and reset history")
