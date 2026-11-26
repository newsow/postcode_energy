import argparse
import json
import sys
from contextlib import contextmanager
from datetime import datetime
from getpass import getpass
from hashlib import sha256
from secrets import token_urlsafe
from typing import get_args
from uuid import uuid4

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError

from app.accounting import measured_intervals
from app.auth import hasher
from app.db import snapshot, transaction
from app.schemas import Contract, Meter, Office, OfficeResource, Reading, Role, Tariff
from app.tables import (
    contracts, meters, office_resources, office_types, offices, readings, regions,
    resources, revisions, tariffs, users,
)


def insert_if_missing(db, table, values):
    db.execute(insert(table).values(**values).on_conflict_do_nothing(index_elements=[table.c.id]))


def seed_demo(db):
    for resource_id, name, unit in [
        ("heat", "Тепло", "Gcal"), ("electricity", "Электричество", "kWh"), ("water", "Вода", "m3"),
    ]:
        insert_if_missing(db, resources, {"id": resource_id, "name": name, "unit": unit})
    insert_if_missing(db, regions, {"id": "demo-region", "name": "Демонстрационный регион"})
    insert_if_missing(db, office_types, {"id": "demo-post-office", "name": "Почтовое отделение"})
    office_defaults = dict(region_id="demo-region", office_type_id="demo-post-office",
                           timezone="Europe/Moscow", placement_type="detached", heated_area_m2="145",
                           heated_area_source="synthetic")
    for office_id, name in [("demo-145", "Демо с оплатой по счётчику"), ("demo-fixed", "Демо с фиксированной оплатой")]:
        office = Office(id=office_id, name=name, address="Демонстрационный адрес", **office_defaults)
        insert_if_missing(db, offices, office.model_dump())
        connection = OfficeResource(id=f"{office_id}-heat", office_id=office_id, resource_id="heat")
        insert_if_missing(db, office_resources, connection.model_dump())
    author = "demo-seed"
    if db.scalar(select(users.c.id).where(users.c.id == author)) is None:
        insert_if_missing(db, users, dict(id=author, login="demo-seed", role="operator", office_id="demo-145",
                                          password_hash=hasher.hash(token_urlsafe(32))))
    start = datetime.fromisoformat("2025-01-01T00:00:00+03:00")
    end = datetime.fromisoformat("2025-02-01T00:00:00+03:00")
    meter = Meter(id="heat-145", office_resource_id="demo-145-heat", serial_number="DEMO-145", active_from=start,
                  measurement_scope="office", heat_load_type="heating", include_in_total=True)
    insert_if_missing(db, meters, meter.model_dump())
    for record_id, moment, value in [("heat-145-jan", start, "100.0"), ("heat-145-feb", end, "126.8")]:
        reading = Reading(id=record_id, meter_id=meter.id, observed_at=moment, value=value, source="synthetic")
        inserted = db.scalar(insert(readings).values(
            id=reading.id, meter_id=reading.meter_id, observed_at=reading.observed_at, voided=False,
        ).on_conflict_do_nothing(index_elements=[readings.c.id]).returning(readings.c.id))
        if inserted:
            insert_if_missing(db, revisions, dict(
                reading.model_dump(exclude={"id", "meter_id"}), id=f"{record_id}-r1", reading_id=record_id,
                revision=1, voided=False, author_id=author,
            ))
    metered = Contract(id="demo-metered", office_resource_id="demo-145-heat", payment_type="metered",
                       valid_from=start.date())
    fixed = Contract(id="demo-fixed-contract", office_resource_id="demo-fixed-heat", payment_type="fixed",
                     valid_from=start.date(), monthly_amount_rub="60000")
    for contract in (metered, fixed):
        insert_if_missing(db, contracts, dict(contract.model_dump(), author_id=author))
    tariff = Tariff(id="demo-heat-rate", contract_id=metered.id, valid_from=start.date(), rate_rub_per_unit="3000")
    insert_if_missing(db, tariffs, dict(tariff.model_dump(), author_id=author))


def export_intervals(db, stream, office_id=None):
    query = select(
        offices, office_resources.c.id.label("service_id"), resources.c.id.label("resource"), resources.c.unit,
    ).select_from(office_resources.join(offices).join(resources))
    if office_id is not None:
        if db.scalar(select(offices.c.id).where(offices.c.id == office_id)) is None:
            raise ValueError("Unknown office")
        query = query.where(offices.c.id == office_id)
    for office in db.execute(query.order_by(offices.c.id, resources.c.id)).mappings():
        _, intervals = measured_intervals(db, office["service_id"])
        for interval in intervals:
            if interval.consumption is None:
                continue
            row = interval.model_dump(mode="json", exclude={
                "charge_rub", "contained_in_request", "status_reasons", "include_in_total",
            })
            row.update(
                schema_version="1", office_id=office["id"], resource=office["resource"], unit=office["unit"],
                timezone=office["timezone"], data_status="complete", provenance="measured",
                weather_series_id=office["weather_series_id"],
                office_features={key: str(office[key]) if office[key] is not None else None for key in (
                    "heated_area_m2", "heated_area_source", "placement_type", "latitude", "longitude",
                )},
            )
            payload = json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
            row["input_version"] = sha256(payload.encode()).hexdigest()
            print(json.dumps(row, ensure_ascii=False), file=stream)


write_connection = contextmanager(transaction)
read_connection = contextmanager(snapshot)


def main():
    parser = argparse.ArgumentParser(description="Postcode Energy database utilities")
    commands = parser.add_subparsers(dest="command", required=True)
    user = commands.add_parser("create-user")
    user.add_argument("login")
    user.add_argument("--role", choices=get_args(Role), default="admin")
    user.add_argument("--office-id")
    user.add_argument("--region-id")
    commands.add_parser("seed-demo")
    export = commands.add_parser("export-ds")
    export.add_argument("--office-id")
    args = parser.parse_args()
    try:
        if args.command == "create-user":
            if not 1 <= len(args.login.strip()) <= 80:
                parser.error("Login must have 1–80 characters")
            password = getpass("Password: ")
            if not 12 <= len(password) <= 256:
                parser.error("Password must have 12–256 characters")
            if password != getpass("Confirm password: "):
                parser.error("Passwords differ")
            with write_connection() as db:
                db.execute(insert(users).values(
                    id=uuid4().hex, login=args.login.strip(), role=args.role, password_hash=hasher.hash(password),
                    office_id=args.office_id, region_id=args.region_id,
                ))
        elif args.command == "seed-demo":
            with write_connection() as db:
                seed_demo(db)
        else:
            with read_connection() as db:
                export_intervals(db, sys.stdout, args.office_id)
    except (IntegrityError, ValueError):
        parser.error("Conflicting record or invalid office, region, or role scope")


if __name__ == "__main__":
    main()
