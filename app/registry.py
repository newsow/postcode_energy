from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import create_model
from sqlalchemy import select

from app.auth import Admin, Db, User, allow_reading_write, office_scope
from app.records import (
    add, change, check_meter_change, check_observed_at, conflict, get_row, merged, meter_row,
    meter_office, office_row, reading_response, readings_query, service_office, write_revision,
)
from app.schemas import (
    AwareDatetime, Id, Input, Meter, MeterResult, Name, Office, OfficeResult, Reading, ReadingPatch,
    ReadingResult, ReadingValues, Reason, Reset, ResetResult,
)
from app.tables import meter_resets, meters, office_resources, offices, readings, revisions

router = APIRouter(tags=["registry"])
Limit = Annotated[int, Query(ge=1, le=200)]
Offset = Annotated[int, Query(ge=0)]


def patch_schema(name, model, *excluded):
    fields = {
        key: (field.rebuild_annotation() | None, None)
        for key, field in model.model_fields.items() if key not in {"id", *excluded}
    }
    return create_model(name, __base__=Input, **fields)


OfficePatch = patch_schema("OfficePatch", Office)
MeterPatch = patch_schema("MeterPatch", Meter, "office_resource_id", "replaces_meter_id")


class OfficeDirectoryEntry(Input):
    id: Id
    region_id: Id
    office_type_id: Id
    name: Name
    address: str
    postal_code: str | None
    latitude: Decimal | None
    longitude: Decimal | None


@router.get("/office-directory")
def office_directory(db: Db, user: User, region_id: Id | None = None) -> list[OfficeDirectoryEntry]:
    fields = [offices.c[name] for name in OfficeDirectoryEntry.model_fields]
    query = office_scope(select(*fields).where(~offices.c.archived), user)
    if region_id is not None:
        query = query.where(offices.c.region_id == region_id)
    return db.execute(query.order_by(offices.c.id)).mappings().all()


@router.get("/offices")
def list_offices(db: Db, user: User, region_id: Id | None = None, office_type_id: Id | None = None,
                 include_archived: bool = False, limit: Limit = 50, offset: Offset = 0) -> list[OfficeResult]:
    query = office_scope(select(offices), user)
    if not include_archived:
        query = query.where(~offices.c.archived)
    if region_id:
        query = query.where(offices.c.region_id == region_id)
    if office_type_id:
        query = query.where(offices.c.office_type_id == office_type_id)
    return db.execute(query.order_by(offices.c.id).limit(limit).offset(offset)).mappings().all()


@router.post("/offices", status_code=201)
def create_office(body: Office, db: Db, user: Admin) -> OfficeResult:
    return add(db, offices, body.model_dump())


@router.get("/offices/{office_id}")
def get_office(office_id: Id, db: Db, user: User) -> OfficeResult:
    return office_row(db, user, office_id)


@router.patch("/offices/{office_id}")
def patch_office(office_id: Id, body: OfficePatch, db: Db, user: Admin) -> OfficeResult:
    office = office_row(db, user, office_id, lock=True, active=True)
    values = merged(Office, office, body.model_dump(exclude_unset=True)).model_dump(exclude={"id"})
    if values["timezone"] != office["timezone"] and db.scalar(
        select(office_resources.c.id).where(office_resources.c.office_id == office_id).limit(1)
    ):
        conflict("Timezone is fixed once a resource is connected")
    return change(db, offices, office_id, values)


@router.delete("/offices/{office_id}", status_code=204)
def archive_office(office_id: Id, db: Db, user: Admin) -> Response:
    office_row(db, user, office_id, lock=True)
    change(db, offices, office_id, {"archived": True})
    return Response(status_code=204)


@router.get("/meters")
def list_meters(db: Db, user: User, office_id: Id | None = None, limit: Limit = 50,
                offset: Offset = 0) -> list[MeterResult]:
    query = office_scope(select(meters).select_from(meter_office), user)
    if office_id:
        office_row(db, user, office_id)
        query = query.where(offices.c.id == office_id)
    return db.execute(query.order_by(meters.c.id).limit(limit).offset(offset)).mappings().all()


@router.post("/meters", status_code=201)
def create_meter(body: Meter, db: Db, user: Admin) -> MeterResult:
    service_office(db, user, body.office_resource_id, lock=True, active=True)
    values = body.model_dump()
    check_meter_change(db, values)
    return add(db, meters, values)


@router.get("/meters/{meter_id}")
def get_meter(meter_id: Id, db: Db, user: User) -> MeterResult:
    return meter_row(db, user, meter_id)


@router.patch("/meters/{meter_id}")
def patch_meter(meter_id: Id, body: MeterPatch, db: Db, user: Admin) -> MeterResult:
    meter = meter_row(db, user, meter_id, lock=True)
    values = merged(Meter, meter, body.model_dump(exclude_unset=True)).model_dump(exclude={"id"})
    check_meter_change(db, values, meter)
    return change(db, meters, meter_id, values)


@router.delete("/meters/{meter_id}", status_code=204)
def close_meter(meter_id: Id, db: Db, user: Admin, closed_at: AwareDatetime | None = None) -> Response:
    meter = meter_row(db, user, meter_id, lock=True)
    if meter["active_to"] is not None:
        if closed_at is not None and closed_at != meter["active_to"]:
            conflict("Meter is already closed")
        return Response(status_code=204)
    values = merged(Meter, meter, {"active_to": closed_at or datetime.now(UTC)}).model_dump(exclude={"id"})
    check_meter_change(db, values, meter)
    change(db, meters, meter_id, {"active_to": values["active_to"]})
    return Response(status_code=204)


@router.post("/meters/{meter_id}/resets", status_code=201)
def create_reset(meter_id: Id, body: Reset, db: Db, user: Admin) -> ResetResult:
    meter = meter_row(db, user, meter_id, lock=True)
    check_observed_at(meter, body.reset_at)
    return add(db, meter_resets, dict(body.model_dump(), meter_id=meter_id, author_id=user["id"]))


@router.get("/meters/{meter_id}/resets")
def list_resets(meter_id: Id, db: Db, user: User, limit: Limit = 50, offset: Offset = 0) -> list[ResetResult]:
    meter_row(db, user, meter_id)
    query = select(meter_resets).where(meter_resets.c.meter_id == meter_id)
    return db.execute(query.order_by(meter_resets.c.reset_at).limit(limit).offset(offset)).mappings().all()


@router.get("/readings")
def list_readings(db: Db, user: User, meter_id: Id | None = None, start: AwareDatetime | None = None,
                  end: AwareDatetime | None = None, limit: Limit = 50, offset: Offset = 0) -> list[ReadingResult]:
    if start is not None and end is not None and end <= start:
        raise HTTPException(422, "end must follow start")
    query = office_scope(readings_query(), user).where(~readings.c.voided)
    if meter_id:
        meter_row(db, user, meter_id)
        query = query.where(readings.c.meter_id == meter_id)
    if start is not None:
        query = query.where(readings.c.observed_at >= start)
    if end is not None:
        query = query.where(readings.c.observed_at < end)
    return db.execute(query.order_by(readings.c.observed_at, readings.c.id).limit(limit).offset(offset)).mappings().all()


@router.post("/readings", status_code=201)
def create_reading(body: Reading, db: Db, user: User) -> ReadingResult:
    allow_reading_write(user)
    meter = meter_row(db, user, body.meter_id, lock=True)
    check_observed_at(meter, body.observed_at)
    reading = add(db, readings, {
        "id": body.id, "meter_id": body.meter_id, "observed_at": body.observed_at, "voided": False,
    })
    values = body.model_dump(exclude={"id", "meter_id"})
    return write_revision(db, reading, values, author=user["id"], reason=None, revision=1)


@router.get("/readings/{reading_id}")
def get_reading(reading_id: Id, db: Db, user: User) -> ReadingResult:
    return get_row(db, office_scope(readings_query().where(readings.c.id == reading_id), user))


@router.get("/readings/{reading_id}/history")
def reading_history(reading_id: Id, db: Db, user: User, limit: Limit = 50,
                    offset: Offset = 0) -> list[ReadingResult]:
    reading = get_reading(reading_id, db, user)
    query = select(revisions).where(revisions.c.reading_id == reading_id)
    rows = db.execute(query.order_by(revisions.c.revision).limit(limit).offset(offset)).mappings()
    return [reading_response(row, reading_id, reading["meter_id"]) for row in rows]


def lock_reading(db, user, reading_id):
    allow_reading_write(user)
    reading = get_reading(reading_id, db, user)
    meter = meter_row(db, user, reading["meter_id"], lock=True)
    return get_reading(reading_id, db, user), meter


@router.patch("/readings/{reading_id}")
def patch_reading(reading_id: Id, body: ReadingPatch, db: Db, user: User) -> ReadingResult:
    reading, meter = lock_reading(db, user, reading_id)
    if reading["voided"]:
        conflict("Reading is voided")
    values = merged(ReadingValues, reading, body.model_dump(exclude_unset=True, exclude={"reason"})).model_dump()
    check_observed_at(meter, values["observed_at"])
    if reading["quality"] == "observed" and values["quality"] == "imputed":
        conflict("A reconstruction cannot supersede an observed reading")
    change(db, readings, reading_id, {"observed_at": values["observed_at"]})
    return write_revision(db, reading, values, author=user["id"], reason=body.reason,
                          revision=reading["revision"] + 1)


@router.delete("/readings/{reading_id}", status_code=204)
def void_reading(reading_id: Id, reason: Reason, db: Db, user: User) -> Response:
    reading, _ = lock_reading(db, user, reading_id)
    if not reading["voided"]:
        change(db, readings, reading_id, {"voided": True})
        values = {key: reading[key] for key in ReadingValues.model_fields}
        write_revision(db, reading, values, author=user["id"], reason=reason,
                       revision=reading["revision"] + 1, voided=True)
    return Response(status_code=204)
