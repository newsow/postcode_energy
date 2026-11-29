from datetime import date

from fastapi import APIRouter
from sqlalchemy import select

from app.auth import Admin, Db, User, office_scope
from app.records import add, change, conflict, connection_office, get_row, merged, office_row, service_office
from app.registry import Limit, Offset, patch_schema
from app.schemas import (
    Contract, ContractResult, Id, Named, NamedResult, OfficeResource, OfficeResourceResult, Resource,
    ResourceResult, Tariff, TariffResult,
)
from app.tables import (
    contracts, office_resources, office_types, regions, resources, tariffs,
    temperature_schedules, temperature_statements,
)

router = APIRouter(tags=["reference data"])


def register_dictionary(path, table, input_model, output_model):
    patch_model = patch_schema(f"{input_model.__name__}Patch", input_model, "unit")

    @router.get(path, response_model=list[output_model], name=f"list_{table.name}")
    def list_entries(db: Db, user: User, limit: Limit = 50, offset: Offset = 0):
        return db.execute(select(table).order_by(table.c.id).limit(limit).offset(offset)).mappings().all()

    @router.post(path, response_model=output_model, status_code=201, name=f"create_{table.name}")
    def create_entry(body: input_model, db: Db, user: Admin):
        return add(db, table, body.model_dump())

    @router.get(path + "/{record_id}", response_model=output_model, name=f"get_{table.name}")
    def get_entry(record_id: Id, db: Db, user: User):
        return get_row(db, select(table).where(table.c.id == record_id))

    @router.patch(path + "/{record_id}", response_model=output_model, name=f"patch_{table.name}")
    def patch_entry(record_id: Id, body: patch_model, db: Db, user: Admin):
        old = get_row(db, select(table).where(table.c.id == record_id).with_for_update())
        row = merged(input_model, old, body.model_dump(exclude_unset=True))
        return change(db, table, record_id, row.model_dump(exclude={"id"}))


register_dictionary("/regions", regions, Named, NamedResult)
register_dictionary("/office-types", office_types, Named, NamedResult)
register_dictionary("/resources", resources, Resource, ResourceResult)


def scoped_list(db, query, user, table, limit, offset):
    return db.execute(
        office_scope(query, user).order_by(table.c.id).limit(limit).offset(offset),
    ).mappings().all()


service_query = select(office_resources).select_from(connection_office)
contract_query = select(contracts).select_from(contracts.join(connection_office))
tariff_query = select(tariffs).select_from(tariffs.join(contracts.join(connection_office)))


@router.get("/office-resources")
def list_connections(db: Db, user: User, office_id: Id | None = None, limit: Limit = 50,
                     offset: Offset = 0) -> list[OfficeResourceResult]:
    query = service_query
    if office_id:
        office_row(db, user, office_id)
        query = query.where(office_resources.c.office_id == office_id)
    return scoped_list(db, query, user, office_resources, limit, offset)


@router.get("/office-resources/{record_id}")
def get_connection(record_id: Id, db: Db, user: User) -> OfficeResourceResult:
    return get_row(db, office_scope(service_query.where(office_resources.c.id == record_id), user))


@router.post("/office-resources", status_code=201)
def create_connection(body: OfficeResource, db: Db, user: Admin) -> OfficeResourceResult:
    office_row(db, user, body.office_id, active=True, lock=True)
    return add(db, office_resources, body.model_dump())


@router.get("/contracts")
def list_contracts(db: Db, user: User, office_resource_id: Id | None = None, limit: Limit = 50,
                   offset: Offset = 0) -> list[ContractResult]:
    query = contract_query
    if office_resource_id:
        service_office(db, user, office_resource_id)
        query = query.where(contracts.c.office_resource_id == office_resource_id)
    return scoped_list(db, query, user, contracts, limit, offset)


@router.get("/contracts/{record_id}")
def get_contract(record_id: Id, db: Db, user: User) -> ContractResult:
    return get_row(db, office_scope(contract_query.where(contracts.c.id == record_id), user))


@router.post("/contracts", status_code=201)
def create_contract(body: Contract, db: Db, user: Admin) -> ContractResult:
    service_office(db, user, body.office_resource_id, lock=True, active=True)
    return add(db, contracts, dict(body.model_dump(), author_id=user["id"]))


ContractPatch = patch_schema("ContractPatch", Contract, "office_resource_id", "payment_type",
                             "monthly_amount_rub", "valid_from")
TariffPatch = patch_schema("TariffPatch", Tariff, "contract_id", "rate_rub_per_unit", "valid_from")


def contained(start, end, parent):
    return start >= parent["valid_from"] and (
        parent["valid_to"] is None or (end is not None and end <= parent["valid_to"])
    )


@router.patch("/contracts/{record_id}")
def patch_contract(record_id: Id, body: ContractPatch, db: Db, user: Admin) -> ContractResult:
    contract = get_contract(record_id, db, user)
    service_office(db, user, contract["office_resource_id"], lock=True, active=True)
    contract = get_contract(record_id, db, user)
    values = merged(Contract, contract, body.model_dump(exclude_unset=True)).model_dump()
    for table in (tariffs, temperature_schedules):
        rows = db.execute(select(table).where(table.c.contract_id == record_id)).mappings()
        if any(not contained(row["valid_from"], row["valid_to"], values) for row in rows):
            conflict(f"Contract period must contain its {table.name.replace('_', ' ')}")
    end = values["valid_to"]
    if end is not None:
        statement_rows = db.scalars(select(temperature_statements.c.rows).where(
            temperature_statements.c.contract_id == record_id,
            temperature_statements.c.month >= end.replace(day=1),
        ))
        if any(date.fromisoformat(row["date"]) >= end for rows in statement_rows for row in rows):
            conflict("Contract period must contain its temperature statement dates")
    return change(db, contracts, record_id, {"valid_to": values["valid_to"]})


@router.get("/tariffs")
def list_tariffs(db: Db, user: User, contract_id: Id | None = None, limit: Limit = 50,
                 offset: Offset = 0) -> list[TariffResult]:
    query = tariff_query
    if contract_id:
        get_contract(contract_id, db, user)
        query = query.where(tariffs.c.contract_id == contract_id)
    return scoped_list(db, query, user, tariffs, limit, offset)


@router.get("/tariffs/{record_id}")
def get_tariff(record_id: Id, db: Db, user: User) -> TariffResult:
    return get_row(db, office_scope(tariff_query.where(tariffs.c.id == record_id), user))


def check_tariff_period(values, contract):
    if contract["payment_type"] != "metered" or not contained(values["valid_from"], values["valid_to"], contract):
        conflict("Tariff must be within a metered contract")


@router.post("/tariffs", status_code=201)
def create_tariff(body: Tariff, db: Db, user: Admin) -> TariffResult:
    contract = get_contract(body.contract_id, db, user)
    service_office(db, user, contract["office_resource_id"], lock=True, active=True)
    contract = get_contract(body.contract_id, db, user)
    values = body.model_dump()
    check_tariff_period(values, contract)
    return add(db, tariffs, dict(values, author_id=user["id"]))


@router.patch("/tariffs/{record_id}")
def patch_tariff(record_id: Id, body: TariffPatch, db: Db, user: Admin) -> TariffResult:
    tariff = get_tariff(record_id, db, user)
    contract = get_contract(tariff["contract_id"], db, user)
    service_office(db, user, contract["office_resource_id"], lock=True, active=True)
    contract = get_contract(tariff["contract_id"], db, user)
    values = merged(Tariff, get_tariff(record_id, db, user), body.model_dump(exclude_unset=True)).model_dump()
    check_tariff_period(values, contract)
    return change(db, tariffs, record_id, {"valid_to": values["valid_to"]})
