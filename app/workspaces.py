"""Administration and work assignments for the authenticated workspaces."""

from datetime import UTC, datetime
from zoneinfo import ZoneInfo
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import AwareDatetime, Field, StringConstraints, field_validator
from sqlalchemy import and_, delete, select
from sqlalchemy.dialects.postgresql import insert

from app.management_orders import find as find_order
from app.reports import WorkDetails, store_work
from app.auth import Admin, Db, User, hasher, office_scope
from app.records import add, change, get_row, office_row
from app.registry import Limit, Offset
from app.schemas import Id, Input, Name, Named, Reason, Role
from app.tables import maintenance_tasks, office_field_values, office_fields, offices, order_reports, sessions, users

router = APIRouter(tags=["workspaces"])


class Access(Input):
    role: Role
    office_id: Id | None = None
    region_id: Id | None = None


class EmployeeProfile(Input):
    full_name: Name | None = None
    job_title: Name | None = None
    email: Annotated[str, StringConstraints(strip_whitespace=True, max_length=254,
                                           pattern=r"^[^\s@]+@[^\s@]+\.[^\s@]+$")] | None = None
    phone: Annotated[str, StringConstraints(strip_whitespace=True, max_length=32,
                                           pattern=r"^\+?[0-9(][0-9() -]*$")] | None = None

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, phone):
        if phone is not None and not 3 <= sum(c.isdigit() for c in phone) <= 15:
            raise ValueError("Expected 3 to 15 digits in the telephone number")
        return phone


class AccountNew(Access, EmployeeProfile):
    login: Name = Field(max_length=80)
    password: str = Field(min_length=12, max_length=256)


class Employee(EmployeeProfile):
    id: Id
    login: str
    role: Role


class Account(Access, Employee):
    pass


class Assignee(Input):
    id: Id
    login: str
    full_name: str | None


profile_columns = tuple(users.c[key] for key in EmployeeProfile.model_fields)
employee_columns = (users.c.id, users.c.login, users.c.role, *profile_columns)
account_columns = (*employee_columns, users.c.office_id, users.c.region_id)


@router.get("/accounts")
def accounts(db: Db, user: Admin, limit: Limit = 50, offset: Offset = 0) -> list[Account]:
    return db.execute(select(*account_columns).order_by(users.c.login).limit(limit).offset(offset)).mappings().all()


def access_values(body):
    values = body.model_dump(include={"role", "office_id", "region_id"})
    if body.role in {"operator", "office_manager"}:
        valid = body.office_id and not body.region_id
    elif body.role in {"regional_manager", "engineer"}:
        valid = body.region_id and not body.office_id
    else:
        valid = not body.office_id and not body.region_id
    if not valid:
        raise HTTPException(422, "Select the scope required by this role")
    return values


@router.post("/accounts", status_code=201)
def create_account(body: AccountNew, db: Db, user: Admin) -> Account:
    row = add(db, users, {**access_values(body), **body.model_dump(include=set(EmployeeProfile.model_fields)),
                          "login": body.login, "password_hash": hasher.hash(body.password)})
    return {column.name: row[column.name] for column in account_columns}


@router.patch("/accounts/{account_id}")
def edit_access(account_id: Id, body: Access, db: Db, user: Admin) -> Account:
    if account_id == user["id"]:
        raise HTTPException(403, "You cannot change your own access")
    row = change(db, users, account_id, access_values(body))
    db.execute(delete(sessions).where(sessions.c.user_id == account_id))
    return {column.name: row[column.name] for column in account_columns}


@router.patch("/accounts/{account_id}/profile")
def edit_profile(account_id: Id, body: EmployeeProfile, db: Db, user: Admin) -> Account:
    values = body.model_dump(exclude_unset=True)
    if values:
        row = change(db, users, account_id, values)
        return {column.name: row[column.name] for column in account_columns}
    return get_row(db, select(*account_columns).where(users.c.id == account_id))


@router.get("/offices/{office_id}/employees")
def office_employees(office_id: Id, db: Db, user: User, limit: Limit = 50, offset: Offset = 0) -> list[Employee]:
    if user["role"] not in {"admin", "network_manager", "regional_manager", "office_manager"}:
        raise HTTPException(403, "Manager or administrator required")
    office_row(db, user, office_id)
    query = select(*employee_columns).where(users.c.office_id == office_id).order_by(
        users.c.full_name.nulls_last(), users.c.login,
    )
    return db.execute(query.limit(limit).offset(offset)).mappings().all()


class OfficeField(Named):
    kind: Literal["text", "number", "date"]


class OfficeFieldResult(OfficeField):
    id: Id


@router.get("/office-fields")
def field_definitions(db: Db, user: User, limit: Limit = 50, offset: Offset = 0) -> list[OfficeFieldResult]:
    return db.execute(select(office_fields).order_by(office_fields.c.name).limit(limit).offset(offset)).mappings().all()


@router.post("/office-fields", status_code=201)
def create_field(body: OfficeField, db: Db, user: Admin) -> OfficeFieldResult:
    return add(db, office_fields, body.model_dump())


@router.get("/offices/{office_id}/field-values")
def get_field_values(office_id: Id, db: Db, user: User) -> dict[str, str | int | float]:
    office_row(db, user, office_id)
    return db.scalar(select(office_field_values.c["values"]).where(office_field_values.c.office_id == office_id)) or {}


@router.put("/offices/{office_id}/field-values")
def set_field_values(office_id: Id, body: dict[Id, str | int | float], db: Db, user: Admin) -> dict[str, str | int | float]:
    office_row(db, user, office_id, lock=True, active=True)
    definitions = dict(db.execute(select(office_fields.c.id, office_fields.c.kind)).all())
    for key, value in body.items():
        kind = definitions.get(key)
        if kind == "number" and isinstance(value, (float, int)):
            continue
        if kind == "text" and isinstance(value, str) and 0 < len(value) <= 2000:
            continue
        if kind == "date" and isinstance(value, str):
            try:
                if datetime.strptime(value, "%Y-%m-%d").date().isoformat() == value:
                    continue
            except ValueError:
                pass
        raise HTTPException(422, "Invalid office field value")
    statement = insert(office_field_values).values(office_id=office_id, values=body)
    db.execute(statement.on_conflict_do_update(index_elements=[office_field_values.c.office_id], set_={"values": body}))
    return body


class TaskInput(Input):
    order_id: Id | None = None
    office_id: Id
    assignee_id: Id
    kind: Literal["inspection", "meter_check", "maintenance"]
    title: Name
    reason: Reason
    instructions: Reason
    due_at: datetime


class TaskResult(Input):
    result: Reason
    details: WorkDetails | None = None


class WorkTask(TaskInput):
    id: Id
    due_at: AwareDatetime
    status: str
    result: str | None
    office_name: str
    address: str
    timezone: str
    assignee: str
    assignee_name: str | None


class CompletedTask(WorkTask):
    report_id: Id


def manager_only(user):
    if user["role"] not in {"office_manager", "regional_manager", "network_manager"}:
        raise HTTPException(403, "Task assignment requires a manager")


def engineers_query(office):
    return select(users.c.id, users.c.login, users.c.full_name).where(
        users.c.role == "engineer",
        (users.c.region_id == office["region_id"]) | (users.c.office_id == office["id"]),
    )


@router.get("/offices/{office_id}/available-engineers")
def available_engineers(office_id: Id, db: Db, user: User) -> list[Assignee]:
    """Engineers available to a network, regional or office manager for this office."""
    manager_only(user)
    office = office_row(db, user, office_id)
    return db.execute(engineers_query(office).order_by(users.c.login)).mappings().all()


def operators_query(office):
    return select(users.c.id, users.c.login, users.c.full_name).where(users.c.role == "operator", users.c.office_id == office["id"])


@router.get("/offices/{office_id}/available-operators")
def available_operators(office_id: Id, db: Db, user: User) -> list[Assignee]:
    manager_only(user)
    office = office_row(db, user, office_id)
    return db.execute(operators_query(office).order_by(users.c.login)).mappings().all()


task_query = select(
    maintenance_tasks.c.id, maintenance_tasks.c.office_id, maintenance_tasks.c.assignee_id, maintenance_tasks.c.order_id,
    maintenance_tasks.c.kind, maintenance_tasks.c.title, maintenance_tasks.c.reason,
    maintenance_tasks.c.instructions, maintenance_tasks.c.due_at, maintenance_tasks.c.status,
    maintenance_tasks.c.result, offices.c.name.label("office_name"), offices.c.address, offices.c.timezone,
    users.c.login.label("assignee"), users.c.full_name.label("assignee_name"),
).select_from(maintenance_tasks.join(offices).join(users, maintenance_tasks.c.assignee_id == users.c.id)
).where(and_(maintenance_tasks.c.title.is_not(None), maintenance_tasks.c.reason.is_not(None),
            maintenance_tasks.c.instructions.is_not(None)))


@router.get("/work-tasks")
def list_tasks(db: Db, user: User, order_id: Id | None = None, limit: Limit = 50, offset: Offset = 0) -> list[WorkTask]:
    """List work in the manager's scope or work assigned to the current user."""
    if user["role"] in {"engineer", "operator"}:
        query = task_query.where(maintenance_tasks.c.assignee_id == user["id"])
        if user["role"] == "operator":
            query = query.where(maintenance_tasks.c.office_id == user["office_id"])
    else:
        manager_only(user)
        query = office_scope(task_query, user)
    if order_id:
        query = query.where(maintenance_tasks.c.order_id == order_id)
    return db.execute(query.order_by(maintenance_tasks.c.due_at, maintenance_tasks.c.id)
                      .limit(limit).offset(offset)).mappings().all()


@router.post("/work-tasks", status_code=201)
def create_task(body: TaskInput, db: Db, user: User) -> WorkTask:
    """Assign an engineer or a meter check to an operator of the same office."""
    manager_only(user)
    office = office_row(db, user, body.office_id, active=True)
    if body.order_id:
        order = find_order(db, user, body.order_id, lock=True)
        if not order["can_reply"]:
            raise HTTPException(403, "Only the assigned manager can assign linked work")
        if order["region_id"] != office["region_id"] or (order["office_id"] and order["office_id"] != office["id"]):
            raise HTTPException(422, "Office outside order scope")
    engineer = db.execute(engineers_query(office).where(users.c.id == body.assignee_id).with_for_update()).first()
    if engineer is None:
        if body.kind != "meter_check":
            raise HTTPException(404, "Not found")
        get_row(db, operators_query(office).where(users.c.id == body.assignee_id).with_for_update())
    due_at = body.due_at
    if due_at.tzinfo is None:
        zone = ZoneInfo(office["timezone"])
        due_at = due_at.replace(tzinfo=zone)
        if due_at.astimezone(UTC).astimezone(zone).replace(tzinfo=None) != body.due_at:
            raise HTTPException(422, "Time does not exist in the office timezone")
    row = add(db, maintenance_tasks, dict(body.model_dump(exclude={"due_at"}), due_at=due_at, status="scheduled"))
    return get_row(db, task_query.where(maintenance_tasks.c.id == row["id"]))


@router.patch("/work-tasks/{task_id}")
def finish_task(task_id: Id, body: TaskResult, db: Db, user: User) -> CompletedTask:
    if user["role"] not in {"engineer", "operator"}:
        raise HTTPException(403, "Only the assignee can complete work")
    query = task_query.where(maintenance_tasks.c.id == task_id, maintenance_tasks.c.assignee_id == user["id"])
    if user["role"] == "operator":
        query = query.where(maintenance_tasks.c.office_id == user["office_id"])
    task = get_row(db, query.with_for_update(of=maintenance_tasks))
    if task["status"] == "completed":
        raise HTTPException(409, "This work has already been completed")
    change(db, maintenance_tasks, task_id, {"result": body.result, "status": "completed"})
    document = store_work(db, task, user, body.result, body.details)
    if task["order_id"]:
        db.execute(insert(order_reports).values(order_id=task["order_id"], report_id=document["id"])
                   .on_conflict_do_nothing())
    return get_row(db, task_query.where(maintenance_tasks.c.id == task_id)) | {"report_id": document["id"]}
