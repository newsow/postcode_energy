"""Manager-to-manager instructions within the existing network and regional scopes."""
from datetime import UTC, date, datetime
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert

from app.auth import Db, User
from app.records import add, change, get_row
from app.registry import Limit, Offset
from app.reports import ReportInfo, info_query, scoped as scoped_reports
from app.schemas import Id, Input, Name, Reason
from app.tables import management_orders as orders, offices, order_reports, regions, reports, users

router = APIRouter(tags=["management orders"])
Status = Literal["assigned", "in_progress", "completed"]


class Recipient(Input):
    id: Id
    name: str
    role: Literal["office_manager", "regional_manager"]
    office_name: str | None
    postal_code: str | None
    region_id: Id


class OrderNew(Input):
    assignee_id: Id
    title: Name
    instruction: Reason
    due_on: date
    parent_id: Id | None = None
    requires_document: bool = False


class OrderAction(Input):
    action: Literal["start", "complete", "remind"]
    reply: Reason | None = None
    report_ids: list[Id] = Field(default_factory=list, max_length=50)

    @model_validator(mode="after")
    def check_reply(self):
        if self.action != "complete" and self.reply is not None:
            raise ValueError("Provide a reply when completing the order")
        if self.report_ids and self.action != "complete":
            raise ValueError("Attach reports when completing the order")
        return self


class Order(OrderNew):
    id: Id
    issuer_id: Id
    issuer_name: str
    assignee_name: str
    region_id: Id
    region_name: str
    office_id: Id | None
    office_name: str | None
    status: Status
    reply: str | None
    created_at: datetime
    completed_at: datetime | None
    reminded_at: datetime | None
    can_reply: bool
    can_remind: bool
    can_delegate: bool


def recipients(user):
    role = user["role"]
    if role not in {"network_manager", "regional_manager"}:
        raise HTTPException(403, "Network or regional manager required")
    region = func.coalesce(users.c.region_id, offices.c.region_id)
    query = select(
        users.c.id, func.coalesce(users.c.full_name, users.c.login).label("name"), users.c.role,
        region.label("region_id"), users.c.office_id, offices.c.name.label("office_name"), offices.c.postal_code,
    ).select_from(users.outerjoin(offices, users.c.office_id == offices.c.id)).where(
        users.c.role.in_(("regional_manager", "office_manager")), offices.c.archived.is_not(True),
    )
    if role == "regional_manager":
        query = query.where(users.c.role == "office_manager", offices.c.region_id == user["region_id"])
    return query


@router.get("/management-recipients")
def list_recipients(region_id: Id, db: Db, user: User, limit: Limit = 50, offset: Offset = 0) -> list[Recipient]:
    allowed = recipients(user).subquery()
    return db.execute(select(*(allowed.c[name] for name in Recipient.model_fields))
                      .where(allowed.c.region_id == region_id).order_by(allowed.c.name, allowed.c.id)
                      .limit(limit).offset(offset)).mappings().all()


issuer = users.alias("issuer")
assignee = users.alias("assignee")
order_query = select(
    orders, func.coalesce(issuer.c.full_name, issuer.c.login).label("issuer_name"),
    func.coalesce(assignee.c.full_name, assignee.c.login).label("assignee_name"),
    regions.c.name.label("region_name"), offices.c.name.label("office_name"),
).select_from(orders.join(issuer, orders.c.issuer_id == issuer.c.id)
              .join(assignee, orders.c.assignee_id == assignee.c.id)
              .join(regions, orders.c.region_id == regions.c.id)
              .outerjoin(offices, orders.c.office_id == offices.c.id))


def scoped(user):
    if user["role"] == "network_manager":
        return order_query
    if user["role"] == "regional_manager":
        return order_query.where(orders.c.region_id == user["region_id"])
    if user["role"] == "office_manager":
        return order_query.where(orders.c.office_id == user["office_id"])
    raise HTTPException(403, "Manager required")


def describe(row, user):
    open_order = row["status"] != "completed"
    recipient_role = "office_manager" if row["office_id"] else "regional_manager"
    mine = row["assignee_id"] == user["id"] and user["role"] == recipient_role
    superior = user["role"] == "network_manager" or (user["role"] == "regional_manager" and bool(row["office_id"]))
    return {**row, "can_reply": open_order and mine, "can_remind": open_order and superior,
            "can_delegate": open_order and mine and recipient_role == "regional_manager"}


def find(db, user, order_id, lock=False):
    query = scoped(user).where(orders.c.id == order_id)
    return describe(get_row(db, query.with_for_update(of=orders) if lock else query), user)


@router.get("/management-orders")
def list_orders(db: Db, user: User, box: Literal["scope", "incoming", "outgoing"] = "scope",
                status: Status | None = None, parent_id: Id | None = None,
                limit: Limit = 50, offset: Offset = 0) -> list[Order]:
    query = scoped(user)
    if box == "incoming":
        query = query.where(orders.c.assignee_id == user["id"])
    elif box == "outgoing":
        query = query.where(orders.c.issuer_id == user["id"])
    if status:
        query = query.where(orders.c.status == status)
    if parent_id:
        query = query.where(orders.c.parent_id == parent_id)
    rows = db.execute(query.order_by(orders.c.status == "completed", orders.c.due_on, orders.c.id)
                      .limit(limit).offset(offset)).mappings()
    return [describe(row, user) for row in rows]


@router.get("/management-orders/{order_id}")
def get_order(order_id: Id, db: Db, user: User) -> Order:
    return find(db, user, order_id)


def documents_query(order, user):
    query = scoped_reports(info_query(), user).where(offices.c.region_id == order["region_id"])
    if order["office_id"]:
        query = query.where(offices.c.id == order["office_id"])
    return query


@router.get("/management-orders/{order_id}/documents")
def documents(order_id: Id, db: Db, user: User, limit: Limit = 50, offset: Offset = 0) -> list[ReportInfo]:
    order = find(db, user, order_id)
    query = documents_query(order, user).join(order_reports, order_reports.c.report_id == reports.c.id)
    return db.execute(query.where(order_reports.c.order_id == order_id)
                      .order_by(reports.c.created_at.desc(), reports.c.id).limit(limit).offset(offset)).mappings().all()


@router.post("/management-orders", status_code=201)
def create_order(body: OrderNew, db: Db, user: User) -> Order:
    target = get_row(db, recipients(user).where(users.c.id == body.assignee_id).with_for_update(of=users))
    if body.parent_id:
        parent = find(db, user, body.parent_id, lock=True)
        if not parent["can_delegate"] or parent["region_id"] != target["region_id"]:
            raise HTTPException(403, "Cannot delegate this order")
    row = add(db, orders, {**body.model_dump(), "issuer_id": user["id"],
                           "region_id": target["region_id"], "office_id": target["office_id"]})
    return find(db, user, row["id"])


@router.patch("/management-orders/{order_id}")
def act(order_id: Id, body: OrderAction, db: Db, user: User) -> Order:
    order = find(db, user, order_id, lock=True)
    if order["status"] == "completed":
        raise HTTPException(409, "Order already completed")
    if body.action == "remind":
        if not order["can_remind"]:
            raise HTTPException(403, "Supervisor required")
        values = {"reminded_at": datetime.now(UTC)}
    else:
        if not order["can_reply"]:
            raise HTTPException(403, "Only the assigned manager can respond")
        values = {"status": "in_progress"} if body.action == "start" else {
            "status": "completed", "reply": body.reply, "completed_at": datetime.now(UTC),
        }
    if body.action == "complete":
        ids = set(body.report_ids)
        if ids:
            candidates = documents_query(order, user).with_only_columns(reports.c.id).where(reports.c.id.in_(ids))
            if set(db.scalars(candidates)) != ids:
                raise HTTPException(422, "Report outside order scope")
            db.execute(insert(order_reports).values([{"order_id": order_id, "report_id": key} for key in ids])
                       .on_conflict_do_nothing())
        if (order["requires_document"] or not body.reply) and not db.scalar(
            documents_query(order, user).join(order_reports, order_reports.c.report_id == reports.c.id)
            .where(order_reports.c.order_id == order_id).with_only_columns(reports.c.id).limit(1)
        ):
            raise HTTPException(422, "Order requires a document" if order["requires_document"] else "Reply or document required")
        if not body.reply:
            values["reply"] = "Результат приведён в приложенных документах."
    change(db, orders, order_id, values)
    return find(db, user, order_id)
