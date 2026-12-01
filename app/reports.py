"""Scoped archive and PDF rendering from versioned snapshots."""
from calendar import monthrange
from datetime import date, datetime, timedelta
from hashlib import sha256
import json
from pathlib import Path
from typing import Annotated, Literal
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, model_validator
from sqlalchemy import func, or_, select
from sqlalchemy.dialects.postgresql import insert
import typst

from app import accounting, analytics, heat_supply
from app.auth import Db, Snapshot, SnapshotUser, User, office_scope
from app.records import get_row, office_row
from app.registry import Limit, Offset
from app.schemas import Id, Input, Name, Quantity, Reason
from app.tables import offices, reports, users

router = APIRouter(tags=["reports"])
TEMPLATES = Path(__file__).parent / "templates"
Kind = Literal["work", "energy", "heat"]
RESOURCES = {"heat": "Тепло", "electricity": "Электроэнергия", "water": "Вода"}


class WorkDetails(Input):
    outcome: Name
    comment: Reason
    next_action: Reason | None = None
    expense_rub: Quantity | None = None
    confirmed_savings_rub: Quantity | None = None
    document: Reason | None = None

    @model_validator(mode="after")
    def require_document(self):
        if (self.expense_rub is not None or self.confirmed_savings_rub is not None) and not self.document:
            raise ValueError("A document reference is required for monetary amounts")
        return self


class MonthlyReport(Input):
    kind: Literal["energy", "heat"]
    month: date
    resource: Literal["heat", "electricity", "water"] = "heat"

    @model_validator(mode="after")
    def check_period(self):
        if self.month.day != 1 or not 2 <= self.month.year <= 9997:
            raise ValueError("Expected the first day of a calendar month")
        if self.kind == "heat" and self.resource != "heat":
            raise ValueError("Heat supply requires heat")
        return self


class ReportInfo(BaseModel):
    id: Id
    kind: Kind
    title: str
    office_id: Id
    office_name: str
    author: str
    created_at: datetime


def store(db, office, user, kind, title, data):
    author = db.scalar(select(func.coalesce(users.c.full_name, users.c.login)).where(users.c.id == user["id"]))
    payload = {"version": 1, "office": office["name"], "address": office["address"], "author": author,
               "timezone": office["timezone"], "postal_code": office["postal_code"], "data": data}
    key = json.dumps([office["id"], user["id"], kind, title, payload], ensure_ascii=False, sort_keys=True)
    fingerprint = sha256(key.encode()).hexdigest()
    statement = insert(reports).values(
        id=uuid4().hex, office_id=office["id"], author_id=user["id"], kind=kind,
        title=title, fingerprint=fingerprint, payload=payload,
    )
    db.execute(statement.on_conflict_do_nothing(index_elements=["fingerprint"]))
    return get_row(db, info_query().where(reports.c.fingerprint == fingerprint))


def store_work(db, task, user, result, details):
    office = get_row(db, select(offices).where(offices.c.id == task["office_id"]))
    data = {"task_id": task["id"], "title": task["title"], "assignee": task["assignee_name"] or task["assignee"],
            "scheduled": task["due_at"].astimezone(ZoneInfo(task["timezone"])).strftime("%d.%m.%Y %H:%M"),
            "reason": task["reason"], "instructions": task["instructions"], "result": result,
            "details": details.model_dump(mode="json") if details else None}
    return store(db, office, user, "work", "Акт работ · " + task["title"], data)


@router.post("/offices/{office_id}/reports", response_model=ReportInfo)
def create_monthly(office_id: Id, body: MonthlyReport, db: Snapshot, user: SnapshotUser):
    if user["role"] not in {"network_manager", "regional_manager", "office_manager"}:
        raise HTTPException(403, "Manager required")
    office = office_row(db, user, office_id)
    start = body.month
    if body.kind == "heat":
        data = heat_supply.heat_supply_report(office_id, start, db, user).model_dump(mode="json")
        title = "Сверка поставки тепла"
    else:
        end = start + timedelta(days=monthrange(start.year, start.month)[1])
        bill = accounting.report(office_id, body.resource, start, end, db, user)
        try:
            model = analytics.get_analytics(office_id, body.resource, start, end, db, user)
        except HTTPException as error:
            if error.status_code != 404:
                raise
            model = None
        forecast = None
        if model and model.freshness_status == "current":
            forecast = model.model_dump(mode="json", include={
                "expected_consumption", "potential_payment_savings_rub", "hypotheses", "model_version",
            })
        data = {
            "month": start.isoformat(), "resource": RESOURCES[body.resource],
            "unit": {"Gcal": "Гкал", "kWh": "кВт·ч", "m3": "м³"}.get(bill.unit, bill.unit),
            **bill.model_dump(mode="json", include={
                "consumption", "known_consumption", "charge_rub", "known_charge_rub",
                "payment_type", "billing_status", "data_status",
            }),
            "analytics": forecast,
        }
        title = "Расход и начисления · " + RESOURCES[body.resource]
    return store(db, office, user, body.kind, f"{title} · {start:%m.%Y}", data)


def info_query():
    return select(reports.c.id, reports.c.kind, reports.c.title, reports.c.office_id,
                  reports.c.payload["office"].astext.label("office_name"),
                  reports.c.payload["author"].astext.label("author"), reports.c.created_at).select_from(reports.join(offices))


def scoped(query, user):
    if user["role"] in {"engineer", "operator"}:
        query = query.where(reports.c.author_id == user["id"], reports.c.kind == "work")
        if user["role"] == "engineer":
            return query
    return office_scope(query, user)


@router.get("/reports", response_model=list[ReportInfo])
def archive(db: Db, user: User, kind: Kind | None = None, q: Annotated[str, Query(max_length=200)] = "",
            office_id: Id | None = None, region_id: Id | None = None, work_task_id: Id | None = None,
            limit: Limit = 20, offset: Offset = 0):
    query = scoped(info_query(), user)
    if office_id:
        query = query.where(offices.c.id == office_id)
    if region_id:
        query = query.where(offices.c.region_id == region_id)
    if work_task_id:
        query = query.where(reports.c.kind == "work", reports.c.payload["data"]["task_id"].astext == work_task_id)
    if kind:
        query = query.where(reports.c.kind == kind)
    if term := q.strip():
        query = query.where(or_(
            reports.c.title.icontains(term, autoescape=True),
            reports.c.payload["office"].astext.icontains(term, autoescape=True),
            reports.c.payload["postal_code"].astext.contains(term, autoescape=True),
        ))
    return db.execute(query.order_by(reports.c.created_at.desc(), reports.c.id).limit(limit).offset(offset)).mappings().all()


def render_report(report_id, db, user, output):
    row = get_row(db, scoped(select(reports).select_from(reports.join(offices)), user).where(reports.c.id == report_id))
    payload = row["payload"]
    created = row["created_at"].astimezone(ZoneInfo(payload["timezone"])).strftime("%d.%m.%Y %H:%M")
    document = {**payload, "created": created, "number": row["id"], "title": row["title"]}
    template = TEMPLATES / f"v{payload['version']}" / (row["kind"] + ".typ")
    return typst.compile(
        str(template), root=str(template.parent), format=output, ignore_system_fonts=True,
        sys_inputs={"report": json.dumps(document, ensure_ascii=False)},
    )


@router.get("/reports/{report_id}/preview")
def preview(report_id: Id, db: Db, user: User, response: Response) -> list[str]:
    rendered = render_report(report_id, db, user, "svg")
    pages = [rendered] if isinstance(rendered, bytes) else rendered
    response.headers["Cache-Control"] = "private, no-store"
    return [page.decode() for page in pages]


@router.get("/reports/{report_id}/pdf", response_class=Response,
            responses={200: {"content": {"application/pdf": {}}}})
def pdf(report_id: Id, db: Db, user: User):
    return Response(render_report(report_id, db, user, "pdf"), media_type="application/pdf", headers={
        "Content-Disposition": f'inline; filename="report-{report_id}.pdf"',
        "Cache-Control": "private, no-store",
    })
