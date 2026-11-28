import argparse
import json
import os
import sys
from contextlib import contextmanager
from datetime import datetime
from getpass import getpass
from pathlib import Path
from secrets import token_urlsafe
from typing import get_args
from uuid import uuid4
from zoneinfo import ZoneInfo

from pydantic import ValidationError
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError

from app.analytics import AnalyticsImport, import_result
from app.analytics_input import input_rows
from app.auth import hasher
from app.db import snapshot, transaction
from app.pilot_analytics import recalculate_pilot
from app.pilot_data import pilot_bundle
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
                           timezone="Europe/Moscow", placement_type="detached", heated_area_source="synthetic")
    for office_id, name in [("demo-145", "Демо с оплатой по счётчику"), ("demo-fixed", "Демо с фиксированной оплатой")]:
        office = Office(
            id=office_id, name=name, address="Демонстрационный адрес",
            heated_area_m2="250" if office_id == "demo-145" else "145", **office_defaults,
        )
        insert_if_missing(db, offices, office.model_dump())
        connection = OfficeResource(id=f"{office_id}-heat", office_id=office_id, resource_id="heat")
        insert_if_missing(db, office_resources, connection.model_dump())
    db.execute(update(offices).where(
        offices.c.id == "demo-145", offices.c.heated_area_m2 == 145,
        offices.c.heated_area_source == "synthetic",
    ).values(heated_area_m2=250))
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
    if office_id is not None and db.scalar(select(offices.c.id).where(offices.c.id == office_id)) is None:
        raise ValueError("Unknown office")
    for row in input_rows(db, office_id=office_id):
        print(json.dumps(row, ensure_ascii=False), file=stream)


def seed_pilot(db, bundle, password):
    if not bundle:
        raise ValueError("Укажите POSTCODE_ANALYTICS_PILOT")
    if not 12 <= len(password) <= 256:
        raise ValueError("Укажите POSTCODE_PILOT_PASSWORD длиной от 12 до 256 знаков")
    registry = {"heat": ("Тепло", "Gcal", "3000"), "electricity": ("Электричество", "kWh", "8"),
                "water": ("Вода", "m3", "65")}
    for resource, (name, unit, _) in registry.items():
        insert_if_missing(db, resources, dict(id=resource, name=name, unit=unit))
    for region_id, name in bundle["regions"].items():
        insert_if_missing(db, regions, dict(id=region_id, name=name))
    insert_if_missing(db, office_types, dict(id="analytics-pilot-office", name="Демо-отделение"))
    for office_id, item in bundle["offices"].items():
        profile = item["profile"]
        office = Office(id=office_id, office_type_id="analytics-pilot-office", weather_series_id=item["weather_id"],
                        area_m2=str(profile["area_m2"]), heated_area_m2=str(profile["area_m2"]),
                        heated_area_source="synthetic", placement_type=profile["placement"],
                        **{key: item[key] for key in ("region_id", "name", "address", "postal_code",
                                                     "timezone", "latitude", "longitude")})
        insert_if_missing(db, offices, office.model_dump())
    accounts = (
        ("pilot-seed", "admin", None, None),
        ("pilot-network", "network_manager", None, None),
        ("pilot-regional", "regional_manager", None, "murmansk-pilot"),
        ("pilot-manager", "office_manager", "pilot-183038", None),
        ("pilot-engineer", "engineer", "pilot-183038", None),
        ("pilot-operator", "operator", "pilot-183038", None),
    )
    for login, role, office_id, region_id in accounts:
        if db.scalar(select(users.c.id).where(users.c.id == login)) is None:
            credential = token_urlsafe(32) if login == "pilot-seed" else password
            insert_if_missing(db, users, dict(id=login, login=login, role=role, office_id=office_id,
                                              region_id=region_id, password_hash=hasher.hash(credential)))
    for office_id, item in bundle["offices"].items():
        start = datetime.fromisoformat(bundle["start"]).replace(tzinfo=ZoneInfo(item["timezone"]))
        for resource, fields in item["profile"]["resources"].items():
            if not fields["applicable"]:
                continue
            service = f"{office_id}-{resource}"
            connection = OfficeResource(id=service, office_id=office_id, resource_id=resource)
            insert_if_missing(db, office_resources, connection.model_dump())
            meter = Meter(id=f"{service}-m1", office_resource_id=service, serial_number=service, active_from=start,
                          measurement_scope=fields["measurement_scope"], heat_load_type=fields["heat_load_type"] or "unknown",
                          include_in_total=fields["measurement_scope"] == "office")
            insert_if_missing(db, meters, meter.model_dump())
            fixed = fields["payment_type"] == "fixed"
            contract = Contract(id=f"{service}-contract", office_resource_id=service, payment_type=fields["payment_type"],
                                valid_from=start.date(), monthly_amount_rub="60000" if fixed else None)
            insert_if_missing(db, contracts, dict(contract.model_dump(), author_id="pilot-seed"))
            if not fixed:
                tariff = Tariff(id=f"{service}-rate", contract_id=contract.id, valid_from=start.date(),
                                rate_rub_per_unit=registry[resource][2])
                insert_if_missing(db, tariffs, dict(tariff.model_dump(), author_id="pilot-seed"))
    for row in bundle["readings"]:
        observed = datetime.fromisoformat(row["local_date"]).replace(tzinfo=ZoneInfo(row["timezone"]))
        reading = Reading(id=f"{row['meter_id']}-{observed:%Y%m%d}", meter_id=row["meter_id"],
                          observed_at=observed, value=row["value"], quality=row["quality"], source="synthetic")
        inserted = db.scalar(insert(readings).values(
            id=reading.id, meter_id=reading.meter_id, observed_at=observed, voided=False,
        ).on_conflict_do_nothing(index_elements=[readings.c.id]).returning(readings.c.id))
        if inserted:
            insert_if_missing(db, revisions, dict(
                reading.model_dump(exclude={"id", "meter_id"}), id=f"{reading.id}-r1", reading_id=reading.id,
                revision=1, voided=False, author_id="pilot-seed",
            ))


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
    commands.add_parser("seed-analytics-pilot")
    recalculate = commands.add_parser("recalculate-pilot")
    recalculate.add_argument("--office-id", action="append", default=[])
    recalculate.add_argument("--month", help="Начало локального месяца YYYY-MM-01")
    export = commands.add_parser("export-ds")
    export.add_argument("--office-id")
    import_ds = commands.add_parser("import-ds")
    import_ds.add_argument("path", help="Path to a result JSON file, or - for stdin")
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
        elif args.command == "seed-analytics-pilot":
            with write_connection() as db:
                seed_pilot(db, pilot_bundle(), os.environ.get("POSTCODE_PILOT_PASSWORD", ""))
        elif args.command == "recalculate-pilot":
            with write_connection() as db:
                counts = recalculate_pilot(db, pilot_bundle(), args.office_id, args.month)
            print(json.dumps(counts))
        elif args.command == "export-ds":
            with read_connection() as db:
                export_intervals(db, sys.stdout, args.office_id)
        else:
            payload = sys.stdin.read() if args.path == "-" else Path(args.path).read_text(encoding="utf-8")
            result = AnalyticsImport.model_validate_json(payload)
            with write_connection() as db:
                created = import_result(db, result)
            print({True: "imported", False: "already imported", None: "resource absent; no result stored"}[created])
    except ValidationError as error:
        parser.error(str(error))
    except (OSError, ValueError) as error:
        parser.error(str(error))
    except IntegrityError:
        parser.error("Conflicting record or invalid office, region, or role scope")


if __name__ == "__main__":
    main()
