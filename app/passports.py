from datetime import date

from fastapi import APIRouter, HTTPException
from sqlalchemy import delete, select
from sqlalchemy.dialects.postgresql import insert

from app.auth import Db, User
from app.office_inputs import (
    ActivityResult, ActivityWrite, MonthlyActivity, PassportResult, PassportWrite, ThermalPassport,
    latest_input, save_input,
)
from app.pilot_analytics import recalculate_pilot
from app.pilot_data import pilot_bundle
from app.records import change, merged, office_row
from app.registry import patch_schema
from app.schemas import Id, Input, Office, OfficeResult
from app.tables import office_activity_revisions, offices, passport_completion_requests, thermal_passport_revisions, users

router = APIRouter(tags=["office energy inputs"])


def can_edit(user, office):
    return not office["archived"] and (user["role"] == "admin" or (
        user["role"] in {"operator", "office_manager"} and user["office_id"] == office["id"]
    ))


def writable_office(db, user, office_id):
    office = office_row(db, user, office_id, lock=True, active=True)
    if not can_edit(user, office):
        raise HTTPException(403, "Ввод доступен сотруднику и руководителю этого отделения или администратору.")
    return office


def ready_inputs(office_id):
    bundle = pilot_bundle()
    return bundle["offices"].get(office_id, {}) if bundle else {}


def metadata(row, user, office):
    return {"version": row["version"] if row else 0, "author": row["author"] if row else None,
            "updated_at": row["created_at"] if row else None, "can_edit": can_edit(user, office)}


def passport_result(db, row, user, office, sample):
    initial = sample.get("profile")
    if row:
        passport = ThermalPassport.model_validate(row["payload"])
    elif initial:
        passport = ThermalPassport(
            source=initial["source"], boundary="office", closed_envelope=initial["closed_envelope"],
            heated_volume_m3=initial["heated_volume_m3"], cooling=initial["cooling"],
            electric_heating=initial["electric_heating"],
            fragments=[{"kind": part["name"], **{key: part[key] for key in (
                "area_m2", "resistance_m2_c_w", "environment", "temperature_factor",
            )}} for part in initial["fragments"]],
        )
    else:
        passport = ThermalPassport()
    missing = passport.issues()
    can_request = user["role"] == "office_manager" and can_edit(user, office)
    operators = select(users.c.id, users.c.login).where(
        users.c.office_id == office["id"], users.c.role == "operator",
    )
    request_table = passport_completion_requests
    request_query = select(
        request_table.c.assignee_id, users.c.login.label("assignee"), request_table.c.requested_at,
    ).join(users, request_table.c.assignee_id == users.c.id).where(
        request_table.c.office_id == office["id"], users.c.office_id == office["id"], users.c.role == "operator",
    )
    if not can_request:
        request_query = request_query.where(request_table.c.assignee_id == user["id"])
    return PassportResult(**metadata(row, user, office), passport=passport, ready=not missing,
                          missing_fields=missing, recalculate_months=sorted(sample.get("months", {})),
                          can_request_completion=can_request,
                          available_operators=db.execute(operators.order_by(users.c.login)).mappings().all() if can_request else [],
                          completion_request=db.execute(request_query).mappings().one_or_none())


@router.get("/offices/{office_id}/thermal-passport")
def get_passport(office_id: Id, db: Db, user: User) -> PassportResult:
    office = office_row(db, user, office_id)
    row = latest_input(db, thermal_passport_revisions, office_id)
    return passport_result(db, row, user, office, ready_inputs(office_id))


@router.put("/offices/{office_id}/thermal-passport")
def put_passport(office_id: Id, body: PassportWrite, db: Db, user: User) -> PassportResult:
    office = writable_office(db, user, office_id)
    previous = latest_input(db, thermal_passport_revisions, office_id)
    row = save_input(db, thermal_passport_revisions, previous, office_id, user["id"],
                     body.base_version, body.passport.model_dump(mode="json"))
    if not body.passport.issues():
        db.execute(delete(passport_completion_requests).where(passport_completion_requests.c.office_id == office_id))
    return passport_result(db, row, user, office, ready_inputs(office_id))


class CompletionInput(Input):
    assignee_id: Id


@router.post("/offices/{office_id}/thermal-passport/completion-request")
def request_completion(office_id: Id, body: CompletionInput, db: Db, user: User) -> PassportResult:
    office = writable_office(db, user, office_id)
    if user["role"] != "office_manager":
        raise HTTPException(403, "Запрос может отправить руководитель отделения.")
    row = latest_input(db, thermal_passport_revisions, office_id)
    sample = ready_inputs(office_id)
    state = passport_result(db, row, user, office, sample)
    if state.ready:
        raise HTTPException(409, "Все обязательные поля уже заполнены.")
    if not any(operator.id == body.assignee_id for operator in state.available_operators):
        raise HTTPException(422, "Выберите сотрудника этого отделения.")
    if state.completion_request and state.completion_request.assignee_id == body.assignee_id:
        return state
    table = passport_completion_requests
    stmt = insert(table).values(office_id=office_id, assignee_id=body.assignee_id, requested_by=user["id"])
    db.execute(stmt.on_conflict_do_update(
        index_elements=[table.c.office_id],
        set_={"assignee_id": stmt.excluded.assignee_id, "requested_by": stmt.excluded.requested_by,
              "requested_at": stmt.excluded.requested_at},
    ))
    return passport_result(db, row, user, office, sample)


editable_details = {"area_m2", "heated_area_m2", "floors", "work_schedule", "timezone", "placement_type"}
OfficeDetailsPatch = patch_schema("OfficeDetailsPatch", Office, *(Office.model_fields.keys() - editable_details))


@router.patch("/offices/{office_id}/passport-details")
def update_details(office_id: Id, body: OfficeDetailsPatch, db: Db, user: User) -> OfficeResult:
    office = writable_office(db, user, office_id)
    updates = body.model_dump(exclude_unset=True)
    if "heated_area_m2" in updates and updates["heated_area_m2"] != office["heated_area_m2"]:
        updates["heated_area_source"] = "observed" if updates["heated_area_m2"] is not None else None
    values = merged(Office, office, updates)
    if (values.area_m2 is not None and values.heated_area_m2 is not None
            and values.heated_area_m2 > values.area_m2):
        raise HTTPException(422, "Отапливаемая площадь не может превышать общую.")
    return change(db, offices, office_id, updates) if updates else office


def month_start(month):
    if month.day != 1 or not 2 <= month.year <= 9998:
        raise HTTPException(422, "Укажите первый день месяца.")
    return month


@router.get("/offices/{office_id}/analytics-activity")
def get_activity(office_id: Id, month: date, db: Db, user: User) -> ActivityResult:
    office = office_row(db, user, office_id)
    month_start(month)
    row = latest_input(db, office_activity_revisions, office_id, month)
    initial = ready_inputs(office_id).get("months", {}).get(month.isoformat(), {})
    activity = row["payload"] if row else {key: initial.get(key) for key in MonthlyActivity.model_fields}
    return ActivityResult(**metadata(row, user, office), activity=activity, month=month)


@router.put("/offices/{office_id}/analytics-activity")
def put_activity(office_id: Id, month: date, body: ActivityWrite, db: Db, user: User) -> ActivityResult:
    office = writable_office(db, user, office_id)
    month_start(month)
    if not body.activity.fits_month(month):
        raise HTTPException(422, "Число рабочих дней и часов превышает возможности выбранного месяца.")
    previous = latest_input(db, office_activity_revisions, office_id, month)
    row = save_input(db, office_activity_revisions, previous, office_id, user["id"],
                     body.base_version, body.activity.model_dump(mode="json"), month)
    return ActivityResult(**metadata(row, user, office), activity=body.activity, month=month)


class RecalculateRequest(Input):
    month: date


class RecalculateResult(Input):
    imported: int
    unchanged: int


@router.post("/offices/{office_id}/analytics/recalculate")
def recalculate_office(office_id: Id, body: RecalculateRequest, db: Db, user: User) -> RecalculateResult:
    writable_office(db, user, office_id)
    month = month_start(body.month).isoformat()
    bundle = pilot_bundle()
    if not bundle or month not in bundle["offices"].get(office_id, {}).get("months", {}):
        raise HTTPException(409, "Для отделения и месяца отсутствуют подготовленные входы расчёта.")
    return RecalculateResult(**recalculate_pilot(db, bundle, [office_id], month))
