from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, field_validator, model_validator

Id = Annotated[str, StringConstraints(pattern=r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Quantity = Annotated[Decimal, Field(ge=0, max_digits=20, decimal_places=6)]
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1000)]
Role = Literal["admin", "network_manager", "operator", "office_manager", "engineer", "regional_manager"]
DataStatus = Literal["complete", "partial", "unavailable", "not_applicable"]
Source = Literal["manual", "synthetic", "file", "device", "reconstruction"]
Quality = Literal["observed", "missing", "imputed", "rejected"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid")


class NewRecord(Input):
    id: Id | None = None


class Named(NewRecord):
    name: Name


class NamedResult(Named):
    id: Id


class Resource(Named):
    unit: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=32)]


class ResourceResult(Resource):
    id: Id


class Office(NewRecord):
    region_id: Id
    office_type_id: Id
    name: Name
    address: str = Field(min_length=1, max_length=500)
    postal_code: str | None = Field(default=None, min_length=1, max_length=32)
    timezone: str = Field(max_length=80)
    latitude: Decimal | None = Field(default=None, ge=-90, le=90, decimal_places=6)
    longitude: Decimal | None = Field(default=None, ge=-180, le=180, decimal_places=6)
    area_m2: Quantity | None = None
    floors: int | None = Field(default=None, ge=1)
    work_schedule: str | None = Field(default=None, max_length=2000)
    heated_area_m2: Quantity | None = None
    heated_area_source: Literal["observed", "estimated", "synthetic"] | None = None
    placement_type: str | None = Field(default=None, max_length=80)
    weather_series_id: str | None = Field(default=None, max_length=120)

    @field_validator("timezone")
    @classmethod
    def known_timezone(cls, value: str) -> str:
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as error:
            raise ValueError("Unknown IANA timezone") from error
        return value

    @model_validator(mode="after")
    def check_coordinates_and_area_source(self):
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must be provided together")
        if (self.heated_area_m2 is None) != (self.heated_area_source is None):
            raise ValueError("heated_area_m2 and heated_area_source must be provided together")
        return self


class OfficeResult(Office):
    id: Id
    archived: bool


class OfficeResource(NewRecord):
    office_id: Id
    resource_id: Id


class OfficeResourceResult(OfficeResource):
    id: Id


class Meter(NewRecord):
    office_resource_id: Id
    serial_number: str = Field(min_length=1, max_length=100)
    active_from: AwareDatetime
    active_to: AwareDatetime | None = None
    replaces_meter_id: Id | None = None
    measurement_scope: Literal["office", "building", "shared_area", "unknown"] = "unknown"
    heat_load_type: Literal["heating", "heating_and_dhw", "unknown"] = "unknown"
    include_in_total: bool = False

    @model_validator(mode="after")
    def check_meter(self):
        if self.active_to is not None and self.active_to <= self.active_from:
            raise ValueError("active_to must follow active_from")
        if self.include_in_total and self.measurement_scope != "office":
            raise ValueError("Only an office meter can be included in the office total")
        return self


class MeterResult(Meter):
    id: Id


class Reset(Input):
    reset_at: AwareDatetime
    reason: Reason


class ResetResult(Reset):
    id: Id
    meter_id: Id
    author_id: Id


class ReadingValues(Input):
    observed_at: AwareDatetime
    value: Quantity | None = None
    source: Source = "manual"
    quality: Quality = "observed"

    @model_validator(mode="after")
    def check_value(self):
        if (self.quality == "missing") != (self.value is None):
            raise ValueError("Only a missing reading has a null value")
        return self


class Reading(ReadingValues, NewRecord):
    meter_id: Id


class ReadingResult(ReadingValues):
    id: Id
    meter_id: Id
    revision_id: Id
    revision: int
    reason: str | None
    voided: bool
    author_id: Id
    created_at: datetime


class ReadingPatch(Input):
    observed_at: AwareDatetime | None = None
    value: Quantity | None = None
    source: Source | None = None
    quality: Quality | None = None
    reason: Reason


class BillingPeriod(NewRecord):
    valid_from: date
    valid_to: date | None = None

    @model_validator(mode="after")
    def check_period(self):
        if self.valid_to is not None and self.valid_to <= self.valid_from:
            raise ValueError("valid_to must follow valid_from")
        return self


class Contract(BillingPeriod):
    office_resource_id: Id
    payment_type: Literal["metered", "fixed"]
    monthly_amount_rub: Quantity | None = None

    @model_validator(mode="after")
    def check_payment_type(self):
        if self.payment_type == "fixed":
            if self.monthly_amount_rub is None or self.valid_from.day != 1 or (
                self.valid_to and self.valid_to.day != 1
            ):
                raise ValueError("Fixed contracts require an amount and calendar month boundaries")
        elif self.monthly_amount_rub is not None:
            raise ValueError("Metered contracts must have a null monthly amount")
        return self


class ContractResult(Contract):
    id: Id
    author_id: Id


class Tariff(BillingPeriod):
    contract_id: Id
    rate_rub_per_unit: Quantity


class TariffResult(Tariff):
    id: Id
    author_id: Id


class Login(Input):
    login: str = Field(min_length=1, max_length=80)
    password: str = Field(min_length=1, max_length=256)


class Token(BaseModel):
    access_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_at: datetime
    role: Role
    office_id: Id | None
    region_id: Id | None


class Interval(BaseModel):
    meter_id: Id
    period_start: datetime
    period_end_exclusive: datetime
    consumption: Decimal | None
    reading_revision_ids: list[Id]
    reading_sources: list[Source]
    measurement_scope: str
    heat_load_type: str
    include_in_total: bool
    contained_in_request: bool
    charge_rub: Decimal | None
    status_reasons: list[str]


class Consumption(BaseModel):
    office_id: Id = Field(examples=["demo-145"])
    resource: Id = Field(examples=["heat"])
    unit: str = Field(examples=["Gcal"])
    timezone: str = Field(examples=["Europe/Moscow"])
    period_start: date = Field(examples=["2025-01-01"])
    period_end_exclusive: date = Field(examples=["2025-02-01"])
    consumption: Decimal | None = Field(examples=["26.800000"])
    known_consumption: Decimal | None
    data_status: DataStatus
    charge_rub: Decimal | None = Field(examples=["80400.00"])
    known_charge_rub: Decimal | None
    billing_status: DataStatus
    payment_type: Literal["metered", "fixed", "mixed"] | None
    status_reasons: list[str]
    intervals: list[Interval]
