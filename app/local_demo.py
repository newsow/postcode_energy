"""Install the checked-in sample data on a fresh local database."""
import json
from pathlib import Path

from sqlalchemy import select, update

from app.analytics import AnalyticsImport, import_result
from app.analytics_input import fingerprint, input_rows
from app.auth import hasher
from app.cli import insert_if_missing, write_connection
from app.heat_supply import ScheduleImport, StatementImport, import_schedule, import_statement
from app.tables import offices, regions, users

ROOT = Path(__file__).resolve().parents[1]
HEAT = ROOT / "ds/card-handoff"
UTILITIES = ROOT / "ds/expanded/handoff"
EXAMPLES = ROOT / "frontend/public/examples"
DEMO_PASSWORD = "energobalans-demo"
MURMANSK = "utilities-handoff-region"
TATARSTAN = "card-handoff-region"


def load_registry(db):
    for package in (HEAT, UTILITIES):
        sql = (package / "seed.sql").read_text(encoding="utf-8")
        # These fixtures also run independently through psql. The local loader owns
        # its transaction, so execute only the data statements here.
        statements = [line for line in sql.splitlines() if line.strip() not in {"BEGIN;", "COMMIT;"}]
        with db.connection.driver_connection.cursor() as cursor:
            cursor.execute("\n".join(statements))
    db.execute(update(regions).where(regions.c.id == MURMANSK).values(name="Мурманская область"))
    db.execute(update(regions).where(regions.c.id == TATARSTAN).values(name="Республика Татарстан"))
    registry = json.loads((UTILITIES.parent / "offices.json").read_text(encoding="utf-8"))
    by_id = {row["office_id"]: row for row in registry}
    locations = {"pilot-183038": MURMANSK, "pilot-184635": MURMANSK, "pilot-422540": TATARSTAN}
    for office_id, region_id in locations.items():
        data = by_id[office_id]
        location = {key: data[key] for key in ("postal_code", "name", "address", "latitude", "longitude")}
        db.execute(update(offices).where(offices.c.id == office_id).values(region_id=region_id, **location))


def load_calculations(db, admin):
    # The handoff used the same readings and weather series before coordinates
    # were populated. Match that input before associating the current version.
    versions = {}
    for row in input_rows(db):
        version = row.pop("input_version")
        features = row["office_features"] | {"latitude": None, "longitude": None}
        versions[fingerprint(row | {"office_features": features})] = version
    for file in (
        HEAT / "analytics-2025-02.json", HEAT / "analytics-2025-03.json",
        UTILITIES / "electricity-2025-06.json", UTILITIES / "water-2025-06.draft.json",
        UTILITIES / "water-2025-07.draft.json",
    ):
        result = AnalyticsImport.model_validate_json(file.read_bytes())
        import_result(db, result.model_copy(update={"input_version": versions[result.input_version]}))
    unavailable = json.loads((HEAT / "unavailable-2025-01.json").read_text(encoding="utf-8"))
    import_result(db, AnalyticsImport.model_validate(unavailable | {
        "data_status": "unavailable", "model_type": "basic", "model_version": "pilot-heat-handoff",
        "calculated_at": "2026-11-26T12:00:00Z",
    }))
    contract = "pilot-183038-heat-contract"
    schedule = ScheduleImport.model_validate_json((EXAMPLES / "temperature-schedules.json").read_bytes())
    statement = StatementImport.model_validate_json((EXAMPLES / "temperature-statements.json").read_bytes())
    import_schedule(contract, schedule, db, admin)
    import_statement(contract, statement, db, admin)


def main():
    with write_connection() as db:
        if db.scalar(select(users.c.id).limit(1)) or db.scalar(select(offices.c.id).limit(1)):
            return
        admin = {"id": "demo-admin", "login": "demo-admin", "role": "admin"}
        insert_if_missing(db, users, admin | {"password_hash": hasher.hash(DEMO_PASSWORD), "full_name": "Демо-администратор"})
        load_registry(db)
        load_calculations(db, admin)
        for login, name, role, region_id, office_id in (
            ("demo-network", "Руководитель сети", "network_manager", None, None),
            ("demo-region", "Руководитель региона", "regional_manager", MURMANSK, None),
            ("demo-office", "Руководитель отделения", "office_manager", None, "pilot-183038"),
            ("demo-engineer", "Инженер региона", "engineer", MURMANSK, None),
            ("demo-operator", "Сотрудник отделения", "operator", None, "pilot-184635"),
        ):
            insert_if_missing(db, users, {
                "id": login, "login": login, "full_name": name, "role": role,
                "region_id": region_id, "office_id": office_id, "password_hash": hasher.hash(DEMO_PASSWORD),
            })
    print("Local demo initialized")


if __name__ == "__main__":
    main()
