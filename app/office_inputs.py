from calendar import monthrange
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import AwareDatetime, Field, StringConstraints
from sqlalchemy import insert, select

from app.records import conflict
from app.schemas import Input
from app.tables import users

FragmentKind = Literal["external_walls", "windows", "doors", "upper_boundary", "lower_boundary", "adjacent_walls"]
Environment = Literal["outdoor", "ground", "unheated_basement", "heated_adjacent", "other"]
Positive = Annotated[Decimal, Field(gt=0, max_digits=20, decimal_places=6)]
NonNegative = Annotated[Decimal, Field(ge=0, max_digits=20, decimal_places=6)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class PassportFragment(Input):
    kind: FragmentKind
    label: Label | None = None
    area_m2: Positive | None = None
    resistance_m2_c_w: Positive | None = None
    environment: Environment | None = None
    temperature_factor: NonNegative | None = None

    def factor(self):
        if self.temperature_factor is not None:
            return self.temperature_factor
        if self.environment == "outdoor":
            return Decimal(1)
        if self.environment == "heated_adjacent":
            return Decimal(0)
        return None


class ThermalPassport(Input):
    source: Literal["observed", "estimated", "synthetic"] = "observed"
    document_reference: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)] | None = None
    boundary: Literal["office", "building"] | None = None
    closed_envelope: bool = False
    heated_volume_m3: Positive | None = None
    fragments: list[PassportFragment] = Field(default_factory=list, max_length=100)
    cooling: bool | None = None
    electric_heating: bool | None = None

    def issues(self):
        missing = []
        if self.boundary != "office":
            missing.append("boundary")
        if not self.closed_envelope:
            missing.append("closed_envelope")
        if self.heated_volume_m3 is None:
            missing.append("heated_volume_m3")
        if not self.fragments:
            missing.append("fragments")
        else:
            kinds = {fragment.kind for fragment in self.fragments}
            missing.extend(kind for kind in ("upper_boundary", "lower_boundary") if kind not in kinds)
            if not kinds.intersection({"external_walls", "windows", "doors", "adjacent_walls"}):
                missing.append("vertical_boundary")
        for index, fragment in enumerate(self.fragments):
            for field in ("area_m2", "resistance_m2_c_w", "environment"):
                if getattr(fragment, field) is None:
                    missing.append(f"fragments.{index}.{field}")
            if fragment.factor() is None:
                missing.append(f"fragments.{index}.temperature_factor")
        return missing


class MonthlyActivity(Input):
    working_days: Annotated[int, Field(ge=0, le=31, strict=True)] | None = None
    open_hours: NonNegative | None = None
    staff_days: Annotated[int, Field(ge=0, strict=True)] | None = None
    visitors: Annotated[int, Field(ge=0, strict=True)] | None = None

    def fits_month(self, month):
        days = monthrange(month.year, month.month)[1]
        available_days = self.working_days if self.working_days is not None else days
        return available_days <= days and (self.open_hours is None or self.open_hours <= available_days * 24)


class VersionMetadata(Input):
    version: int
    author: str | None
    updated_at: AwareDatetime | None
    can_edit: bool


class PassportResult(VersionMetadata):
    passport: ThermalPassport
    ready: bool
    missing_fields: list[str]
    recalculate_months: list[date]
    available_operators: list["PassportOperator"]
    completion_request: "PassportCompletion | None"
    can_request_completion: bool


class PassportOperator(Input):
    id: str
    login: str


class PassportCompletion(Input):
    assignee_id: str
    assignee: str
    requested_at: AwareDatetime


class ActivityResult(VersionMetadata):
    month: date
    activity: MonthlyActivity


class PassportWrite(Input):
    base_version: int = Field(ge=0, strict=True)
    passport: ThermalPassport


class ActivityWrite(Input):
    base_version: int = Field(ge=0, strict=True)
    activity: MonthlyActivity


def latest_input(db, table, office_id, month=None):
    query = select(table, users.c.login.label("author")).join(users, table.c.author_id == users.c.id).where(
        table.c.office_id == office_id,
    )
    if month is not None:
        query = query.where(table.c.month == month)
    return db.execute(query.order_by(table.c.version.desc()).limit(1)).mappings().one_or_none()


def save_input(db, table, previous, office_id, author_id, base_version, payload, month=None):
    version = previous["version"] if previous else 0
    if version != base_version:
        conflict("Версия изменилась. Обновите форму перед сохранением.")
    if previous and previous["payload"] == payload:
        return previous
    values = {"office_id": office_id, "version": version + 1, "payload": payload, "author_id": author_id}
    if month is not None:
        values["month"] = month
    db.execute(insert(table).values(values))
    return latest_input(db, table, office_id, month)
