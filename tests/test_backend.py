import io
import json
import os
import sys
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, insert, select, text, update

from app import cli, db, main
from app.analytics import AnalyticsImport, import_result
from app.auth import hasher
from app.cli import export_intervals, seed_demo
from app.tables import analytics_results, contracts, offices, reports, tariffs, users

PASSWORD = "integration-test-password"
JAN = "2025-01-01T00:00:00+03:00"
FEB = "2025-02-01T00:00:00+03:00"


@pytest.fixture
def live(monkeypatch):
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set TEST_DATABASE_URL to a PostgreSQL database for integration tests")
    schema = "test_" + uuid4().hex
    control = create_engine(url)
    with control.begin() as connection:
        connection.execute(text(f"CREATE SCHEMA {schema}"))
    engine = create_engine(url, connect_args={"options": f"-csearch_path={schema},public -ctimezone=UTC"})
    monkeypatch.setattr(db, "engine", engine)
    monkeypatch.setattr(main, "engine", engine)
    try:
        config = Config("alembic.ini")
        config.attributes["version_table_schema"] = schema
        command.upgrade(config, "head")
        with engine.begin() as connection:
            seed_demo(connection)
            seed_demo(connection)
            password_hash = hasher.hash(PASSWORD)
            for role, office_id, region_id in [
                ("admin", None, None), ("operator", "demo-145", None), ("office_manager", "demo-145", None),
                ("engineer", "demo-145", None), ("regional_manager", None, "demo-region"),
            ]:
                connection.execute(insert(users).values(
                    id=role, login=role, role=role, office_id=office_id, region_id=region_id,
                    password_hash=password_hash,
                ))
        with TestClient(main.app) as client:
            yield client, engine
    finally:
        engine.dispose()
        with control.begin() as connection:
            connection.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        control.dispose()


def login(client, role):
    response = client.post("/api/v1/auth/login", json={"login": role, "password": PASSWORD})
    assert response.status_code == 200, response.text
    client.headers["Authorization"] = "Bearer " + response.json()["access_token"]


def request(client, method, path, status=200, **kwargs):
    response = client.request(method, f"/api/v1/{path}", **kwargs)
    assert response.status_code == status, response.text
    return response.json() if response.content else None


def report(client, office="demo-145", resource="heat", start="2025-01-01", end="2025-02-01"):
    return request(client, "GET", f"offices/{office}/consumption",
                   params={"resource": resource, "start": start, "end": end})


def test_openapi_and_authentication():
    with TestClient(main.app) as client:
        spec = client.get("/openapi.json").json()
        assert spec["paths"]["/api/v1/readings/{reading_id}"]["patch"]["security"]
        assert spec["paths"]["/api/v1/offices/{office_id}/consumption"]["get"]["security"]
        assert spec["paths"]["/api/v1/offices/{office_id}/analytics"]["get"]["security"]
        assert spec["paths"]["/api/v1/offices/{office_id}/heat-supply"]["get"]["security"]
        request(client, "GET", "offices", status=401)


def test_heat_supply_contract_and_monthly_statement(live):
    client, _ = live
    login(client, "admin")
    schedules = "contracts/demo-metered/temperature-schedules"
    statements = "contracts/demo-metered/temperature-statements"
    report_path = "offices/demo-145/heat-supply"
    january = {"month": "2025-01-01"}
    schedule = {
        "valid_from": "2025-01-01", "valid_to": "2025-02-01",
        "delivery_point_id": "inlet", "delivery_point_name": "Ввод в здание",
        "weather_source": "demo-weather", "tolerance_c": "3", "document_ref": "Приложение № 1",
        "points": [
            {"outdoor_temperature_c": "0", "expected_supply_temperature_c": "63"},
            {"outdoor_temperature_c": "-10", "expected_supply_temperature_c": "73"},
        ],
    }
    rows = [
        {"date": f"2025-01-{day:02d}", "outdoor_temperature_c": outdoor,
         "actual_supply_temperature_c": actual}
        for day, outdoor, actual in [
            (1, "-7", "64"), (2, "-7", "67"), (3, "0", "67"), (4, "-11", "65"),
            (5, None, "65"), (6, "-7", None),
        ]
    ]
    statement = dict(january, delivery_point_id="inlet", weather_source="demo-weather",
                     supply_source="demo-meter", document_ref="Ведомость за январь", rows=rows)
    request(client, "POST", statements, 422, json=dict(statement, rows=[rows[0], rows[0]]))
    request(client, "POST", statements, 409, json=dict(statement, month="2024-12-01", rows=[
        dict(rows[0], date="2024-12-31"),
    ]))
    request(client, "POST", statements, 201, json=dict(statement, delivery_point_id="other", rows=[
        dict(rows[0], date="2025-01-07"),
    ]))
    record = request(client, "POST", statements, 201, json=statement)
    assert request(client, "POST", statements, 201, json=dict(statement, rows=rows[::-1])) == record
    request(client, "POST", statements, 409, json=dict(statement, rows=rows[:-1]))
    initial = request(client, "GET", report_path, params=january)
    assert initial["days"][0]["reason_code"] == "missing_schedule"
    assert Decimal(initial["days"][0]["actual_supply_temperature_c"]) == 64
    request(client, "POST", schedules, 422, json=dict(schedule, points=[schedule["points"][0]] * 2))
    version = request(client, "POST", schedules, 201, json=schedule)
    assert request(client, "POST", schedules, 201, json=dict(
        schedule, points=schedule["points"][::-1], tolerance_c="3.0",
    )) == version
    request(client, "POST", schedules, 409, json=dict(schedule, tolerance_c="4"))
    request(client, "POST", schedules, 409, json=dict(schedule, valid_from="2025-01-31"))
    request(client, "PATCH", "contracts/demo-metered", 409, json={"valid_to": "2025-01-20"})

    login(client, "office_manager")
    report_data = request(client, "GET", report_path, params=january)
    assert report_data["timezone"] == "Europe/Moscow"
    assert report_data["checked_days"] == 3
    assert report_data["below_tolerance_days"] == report_data["above_tolerance_days"] == 1
    assert report_data["insufficient_data_days"] == 28
    document = request(client, "POST", "offices/demo-145/reports", json={"kind": "heat", **january})
    assert_pdf(client, document["id"])
    days = report_data["days"]
    assert len(days) == 31
    below = days[0]
    assert below["status"] == "below_tolerance"
    assert Decimal(below["expected_supply_temperature_c"]) == 70
    assert Decimal(below["deviation_c"]) == -6
    assert Decimal(below["outside_tolerance_by_c"]) == 3
    assert below["delivery_point_id"] == below["measurement_point_id"] == "inlet"
    assert below["schedule_id"] == version["id"]
    assert below["statement_id"] == record["id"]
    assert below["schedule_document_ref"] == "Приложение № 1"
    assert below["statement_document_ref"] == "Ведомость за январь"
    assert days[1]["status"] == "within_tolerance"
    assert days[2]["status"] == "above_tolerance"
    assert [day["reason_code"] for day in days[3:8]] == [
        "outdoor_temperature_outside_schedule", "missing_outdoor_temperature", "missing_supply_temperature",
        "delivery_point_mismatch", "missing_measurement",
    ]
    assert all(day["deviation_c"] is None for day in days[3:])
    request(client, "POST", schedules, 403, json=schedule)
    request(client, "POST", statements, 403, json=statement)
    request(client, "GET", "offices/demo-fixed/heat-supply", 404, params=january)
    request(client, "GET", report_path, 422, params={"month": "2025-01-02"})
    request(client, "GET", "heat-supply-overview", 403, params=january)

    login(client, "operator")
    assert request(client, "POST", schedules, 201, json=schedule) == version
    assert request(client, "POST", statements, 201, json=statement) == record
    request(client, "POST", "contracts/demo-fixed-contract/temperature-schedules", 404, json=schedule)
    request(client, "POST", "contracts/demo-fixed-contract/temperature-statements", 404, json=statement)
    assert [row["id"] for row in request(client, "GET", "office-directory")] == ["demo-145"]

    login(client, "regional_manager")
    overview = request(client, "GET", "heat-supply-overview", params=dict(january, region_id="outside"))
    assert overview["regions"] == [dict(id="demo-region", name="Демонстрационный регион", offices=2,
                                        flagged=1, incomplete=2, checked=1)]
    by_id = {office["id"]: office for office in overview["offices"]}
    assert by_id["demo-145"]["checked_days"] == 3
    assert by_id["demo-145"]["below_tolerance_days"] == by_id["demo-145"]["above_tolerance_days"] == 1
    assert by_id["demo-fixed"]["checked_days"] == 0 and by_id["demo-fixed"]["insufficient_data_days"] == 31


def test_heat_supply_uses_schedule_version_and_weather_source_for_each_day(live):
    client, _ = live
    login(client, "admin")
    base = "contracts/demo-metered"
    schedules = f"{base}/temperature-schedules"
    common = {
        "delivery_point_id": "inlet", "delivery_point_name": "Ввод в здание",
        "tolerance_c": "0", "points": [
            {"outdoor_temperature_c": "-10", "expected_supply_temperature_c": "73"},
            {"outdoor_temperature_c": "0", "expected_supply_temperature_c": "63"},
        ],
    }
    first = request(client, "POST", schedules, 201, json=dict(
        common, valid_from="2025-01-01", valid_to="2025-01-16", weather_source="station-a",
    ))
    second = request(client, "POST", schedules, 201, json=dict(
        common, valid_from="2025-01-16", valid_to="2025-02-01", weather_source="station-b",
    ))
    request(client, "POST", f"{base}/temperature-statements", 201, json={
        "month": "2025-01-01", "delivery_point_id": "inlet", "supply_source": "demo-meter",
        "weather_source": "station-a",
        "rows": [
            {"date": f"2025-01-{day}", "outdoor_temperature_c": "-7", "actual_supply_temperature_c": "70"}
            for day in (15, 16)
        ],
    })
    report_data = request(client, "GET", "offices/demo-145/heat-supply", params={"month": "2025-01-01"})
    day_before, day_after = report_data["days"][14:16]
    assert day_before["schedule_id"] == first["id"]
    assert day_before["status"] == "within_tolerance"
    assert day_after["schedule_id"] == second["id"]
    assert day_after["status"] == "insufficient_data"
    assert day_after["reason_code"] == "weather_source_mismatch"
    assert day_after["expected_supply_temperature_c"] is None


def test_demo_reports_and_export(live):
    client, engine = live
    assert client.get("/healthz").status_code == 200
    login(client, "admin")
    january = report(client)
    assert Decimal(january["consumption"]) == Decimal("26.8")
    assert Decimal(january["charge_rub"]) == 80400
    assert january["data_status"] == january["billing_status"] == "complete"
    assert january["intervals"][0]["reading_revision_ids"] == ["heat-145-jan-r1", "heat-145-feb-r1"]
    fixed = report(client, "demo-fixed")
    assert fixed["consumption"] is None
    assert Decimal(fixed["charge_rub"]) == 60000
    assert report(client, "demo-fixed", start="2025-01-02")["billing_status"] == "unavailable"
    assert report(client, resource="water")["data_status"] == "not_applicable"
    partial = report(client, start="2025-01-02")
    assert partial["consumption"] is None
    assert partial["intervals"][0]["contained_in_request"] is False

    stream = io.StringIO()
    with engine.connect() as connection:
        export_intervals(connection, stream, "demo-145")
    row = json.loads(stream.getvalue())
    assert Decimal(row["consumption"]) == Decimal(january["consumption"])
    assert row["period_start"] == january["intervals"][0]["period_start"]
    assert row["period_end_exclusive"] == january["intervals"][0]["period_end_exclusive"]
    assert row["unit"] == january["unit"]
    assert "charge_rub" not in row


def test_scopes_and_revisions(live):
    client, _ = live
    for role in ("office_manager", "engineer", "regional_manager"):
        login(client, role)
        assert len(request(client, "GET", "offices")) == (2 if role == "regional_manager" else 1)
        request(client, "POST", "readings", 403, json={"meter_id": "heat-145", "observed_at": JAN, "value": 100})
    login(client, "operator")
    request(client, "GET", "offices/demo-fixed", 404)
    request(client, "POST", "readings", 409, json={"meter_id": "heat-145", "observed_at": JAN, "value": 100})
    reading = request(client, "POST", "readings", 201, json={
        "meter_id": "heat-145", "observed_at": "2025-01-15T00:00:00+03:00", "quality": "missing",
    })
    assert reading["author_id"] == "operator"
    assert Decimal(report(client)["consumption"]) == Decimal("26.8")
    path = f"readings/{reading['id']}"
    corrected = request(client, "PATCH", path, json={
        "quality": "imputed", "source": "reconstruction", "value": "111", "reason": "Тестовое восстановление",
    })
    assert corrected["revision"] == 2
    assert Decimal(report(client)["consumption"]) == Decimal("26.8")
    request(client, "DELETE", path, 204, params={"reason": "Запись проверена"})
    history = request(client, "GET", path + "/history")
    assert [row["quality"] for row in history] == ["missing", "imputed", "imputed"]
    assert history[0]["value"] is None and history[-1]["voided"]


def test_tariff_change_and_reset(live):
    client, _ = live
    login(client, "admin")
    request(client, "POST", "tariffs", 409, json={
        "contract_id": "demo-metered", "valid_from": "2025-01-15", "rate_rub_per_unit": "4000",
    })
    request(client, "PATCH", "tariffs/demo-heat-rate", json={"valid_to": "2025-01-15"})
    request(client, "POST", "tariffs", 201, json={
        "contract_id": "demo-metered", "valid_from": "2025-01-15", "rate_rub_per_unit": "4000",
    })
    result = report(client)
    assert Decimal(result["consumption"]) == Decimal("26.8")
    assert result["charge_rub"] is None and "tariff_unresolved" in result["status_reasons"]
    request(client, "POST", "readings", 201, json={
        "meter_id": "heat-145", "observed_at": "2025-01-15T00:00:00+03:00", "value": "110",
    })
    assert Decimal(report(client)["charge_rub"]) == 97200
    request(client, "POST", "meters/heat-145/resets", 201, json={
        "reset_at": "2025-01-12T00:00:00+03:00", "reason": "Сброс для теста",
    })
    result = report(client)
    assert result["consumption"] is None and result["data_status"] == "partial"
    assert Decimal(result["known_consumption"]) == Decimal("16.8")
    assert "meter_reset" in result["status_reasons"]


def test_create_office_and_meter_replacement(live):
    client, _ = live
    login(client, "admin")
    office = request(client, "POST", "offices", 201, json={
        "region_id": "demo-region", "office_type_id": "demo-post-office", "name": "Новое отделение",
        "address": "Тест", "timezone": "Europe/Moscow",
    })
    office_path = f"offices/{office['id']}"
    assert request(client, "PATCH", office_path, json={"floors": 2})["floors"] == 2
    request(client, "DELETE", office_path, 204)
    assert request(client, "GET", office_path)["archived"] is True

    request(client, "DELETE", "meters/heat-145", 204, params={"closed_at": FEB})
    def create_meter(first, serial, *, replaces=None):
        return request(client, "POST", "meters", 201, json={
            "office_resource_id": "demo-145-heat", "serial_number": serial, "active_from": first,
            "replaces_meter_id": replaces, "measurement_scope": "office", "include_in_total": True,
        })["id"]

    next_meter = create_meter(FEB, "Replacement", replaces="heat-145")
    second_meter = create_meter(FEB, "Additive")
    building_meter = request(client, "POST", "meters", 201, json={
        "office_resource_id": "demo-145-heat", "serial_number": "Whole building", "active_from": FEB,
        "measurement_scope": "building", "include_in_total": False,
    })["id"]
    march = "2025-03-01T00:00:00+03:00"
    for meter_id, closing_value in [(next_meter, "0"), (second_meter, "2"), (building_meter, "50")]:
        for moment, value in [(FEB, "0"), (march, closing_value)]:
            request(client, "POST", "readings", 201, json={
                "meter_id": meter_id, "observed_at": moment, "value": value,
            })
    result = report(client, start="2025-02-01", end="2025-03-01")
    assert result["data_status"] == "complete"
    assert Decimal(result["consumption"]) == 2
    assert Decimal(result["charge_rub"]) == 6000
    assert sorted(Decimal(row["consumption"]) for row in result["intervals"]) == [0, 2, 50]
    whole_building = next(row for row in result["intervals"] if row["meter_id"] == building_meter)
    assert whole_building["charge_rub"] is None


def test_seed_demo_updates_existing_synthetic_area(live):
    _, engine = live
    with engine.begin() as connection:
        area_query = select(offices.c.heated_area_m2).where(offices.c.id == "demo-145")
        assert connection.scalar(area_query) == 250
        connection.execute(update(offices).where(offices.c.id == "demo-145").values(heated_area_m2=145))
        seed_demo(connection)
        assert connection.scalar(area_query) == 250
        connection.execute(update(offices).where(offices.c.id == "demo-145").values(
            heated_area_m2=145, heated_area_source="observed",
        ))
        seed_demo(connection)
        assert connection.scalar(area_query) == 145


def test_ds_result_round_trip(live, tmp_path, monkeypatch, capsys):
    client, engine = live
    login(client, "office_manager")
    params = {"resource": "heat", "start": "2025-01-01", "end": "2025-02-01"}
    path = "offices/demo-145/analytics"
    request(client, "GET", path, 404, params=params)
    request(client, "GET", "offices/demo-fixed/analytics", 404, params=params)

    exported = io.StringIO()
    with engine.connect() as connection:
        export_intervals(connection, exported, "demo-145")
    source = json.loads(exported.getvalue())
    assert Decimal(source["office_features"]["heated_area_m2"]) == 250

    # Test result in the format DS will hand off, with provenance from the real export.
    payload = {key: source[key] for key in ("office_id", "resource", "unit", "timezone", "input_version")}
    payload.update(
        period_start=params["start"], period_end_exclusive=params["end"], model_type="basic",
        model_version="test-1", calculated_at="2026-11-26T08:00:00Z",
        actual_consumption=source["consumption"], expected_consumption="20.0", expected_consumption_lower="16.5",
        expected_consumption_upper="23.5", deviation_consumption="6.8", deviation_pct="34.0",
        analysis_status="review_required",
        hypotheses=[{
            "type": "overheating", "status": "pending", "description": "Возможный перегрев",
            "evidence": ["Расход выше ожидаемого диапазона", "В отделении измерено 24 °C"],
            "recommended_action": "Проверить настройки отопления",
        }],
    )
    with engine.begin() as connection:
        wrong_version = AnalyticsImport.model_validate(payload | {"input_version": "0" * 64})
        with pytest.raises(ValueError, match="match a current exported"):
            import_result(connection, wrong_version)

    result_file = tmp_path / "result.json"
    result_file.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["cli", "import-ds", str(result_file)])
    cli.main()
    cli.main()
    assert capsys.readouterr().out.splitlines() == ["imported", "already imported"]

    with engine.begin() as connection:
        assert connection.scalar(select(func.count()).select_from(analytics_results)) == 1
        conflicting = AnalyticsImport.model_validate(payload | {"analysis_status": "normal"})
        with pytest.raises(ValueError, match="different result already exists"):
            import_result(connection, conflicting)

    card = request(client, "GET", path, params=params)
    assert card["actual_consumption"] == source["consumption"]
    assert card["expected_consumption"] == "20.0"
    assert card["expected_consumption_lower"] == "16.5"
    assert card["expected_consumption_upper"] == "23.5"
    assert card["deviation_consumption"] == "6.8"
    assert card["analysis_status"] == "review_required" and card["freshness_status"] == "current"
    assert card["hypotheses"][0]["recommended_action"] == "Проверить настройки отопления"
    assert card["potential_payment_savings_rub"] == "20400.00" and "charge_rub" not in card
    assert Decimal(report(client)["charge_rub"]) == 80400
    report_path = "offices/demo-145/reports"
    report_body = {"kind": "energy", "month": params["start"], "resource": "heat"}
    original = request(client, "POST", report_path, json=report_body)
    assert_pdf(client, original["id"])

    period = {"resource": "heat", "start": "2025-01-01", "end": "2025-02-01"}
    with engine.begin() as connection:
        password_hash = connection.scalar(select(users.c.password_hash).where(users.c.id == "regional_manager"))
        connection.execute(insert(users).values(id="network", login="network", role="network_manager",
                                                 password_hash=password_hash))
    login(client, "network")
    assert request(client, "GET", "analysis-periods") == [period]
    initial_network = request(client, "GET", "monitoring", params=params)
    assert initial_network["regions"][0]["potential"] == "20400.00"
    assert request(client, "GET", "monitoring", params=params) == initial_network
    login(client, "regional_manager")
    assert request(client, "GET", "analysis-periods") == [period]
    assert request(client, "GET", "analysis-periods", params={"office_id": "demo-145"}) == [period]
    assert request(client, "GET", "analysis-periods", params={"office_id": "demo-fixed"}) == []

    def totals():
        return request(client, "GET", "monitoring", params=params)["regions"][0]

    row = totals()
    assert (row["potential"], row["potential_offices"], Decimal(row["positive_deviation"])) == ("20400.00", 1, Decimal("6.8"))
    with engine.begin() as connection:
        connection.execute(tariffs.update().where(tariffs.c.id == "demo-heat-rate")
                           .values(valid_to=text("DATE '2025-01-20'")))
    row = totals()
    assert row["potential"] is None and row["potential_offices"] == 0 and Decimal(row["positive_deviation"]) == Decimal("6.8")
    with engine.begin() as connection:
        connection.execute(contracts.update().where(contracts.c.id == "demo-metered")
                           .values(payment_type="fixed", monthly_amount_rub="60000"))
    row = totals()
    assert (row["potential"], row["potential_offices"]) == ("0.00", 1)

    login(client, "operator")
    request(client, "PATCH", "readings/heat-145-feb", json={"value": "127", "reason": "Уточнение показания"})
    stale = request(client, "GET", path, params=params)
    assert stale["freshness_status"] == "stale"
    assert stale["potential_payment_savings_rub"] is None
    assert stale["actual_consumption"] == card["actual_consumption"]
    assert Decimal(report(client)["consumption"]) == 27
    login(client, "office_manager")
    corrected = request(client, "POST", report_path, json=report_body)
    with engine.connect() as connection:
        snapshot_query = select(reports.c.payload)
        before = connection.scalar(snapshot_query.where(reports.c.id == original["id"]))["data"]
        after = connection.scalar(snapshot_query.where(reports.c.id == corrected["id"]))["data"]
        assert before["analytics"]["potential_payment_savings_rub"] == "20400.00"
        assert before["analytics"]["hypotheses"] == card["hypotheses"]
        assert after["analytics"] is None and Decimal(after["consumption"]) == 27
    login(client, "regional_manager")
    updated = request(client, "GET", "monitoring", params=params)
    assert updated["offices"] == []
    assert updated["regions"][0]["potential"] is None
    login(client, "network")
    network_updated = request(client, "GET", "monitoring", params=params)
    assert network_updated == updated


def test_processed_period_with_insufficient_data(live):
    client, engine = live
    login(client, "admin")
    march = "2025-03-01T00:00:00+03:00"
    request(client, "POST", "readings", 201, json={
        "meter_id": "heat-145", "observed_at": march, "value": "146.8",
    })
    request(client, "POST", "meters", 201, json={
        "id": "building-heat", "office_resource_id": "demo-fixed-heat",
        "serial_number": "BUILDING", "measurement_scope": "building", "heat_load_type": "heating",
        "active_from": JAN,
    })
    for observed_at, value in [(JAN, "100"), (FEB, "130")]:
        request(client, "POST", "readings", 201, json={
            "meter_id": "building-heat", "observed_at": observed_at, "value": value,
        })

    settings = {"resource": "heat", "start": "2025-01-01", "end": "2025-02-01"}
    february = settings | {"start": "2025-02-01", "end": "2025-03-01"}
    building_path = "offices/demo-fixed/analytics"
    request(client, "GET", building_path, 404, params=settings)

    def exported(connection, office_id):
        stream = io.StringIO()
        export_intervals(connection, stream, office_id)
        return [json.loads(line) for line in stream.getvalue().splitlines()]

    def result_for(source, period, **fields):
        values = {key: source[key] for key in ("office_id", "resource", "unit", "timezone", "input_version")}
        values.update(period_start=period["start"], period_end_exclusive=period["end"],
                      model_type="basic", model_version="regression-test", calculated_at="2026-11-26T08:00:00Z")
        return AnalyticsImport.model_validate(values | fields)

    with engine.begin() as connection:
        for source, period, deviation in zip(exported(connection, "demo-145"), [settings, february], ["6.8", "0"]):
            result = result_for(
                source, period, actual_consumption=source["consumption"], expected_consumption="20.0",
                expected_consumption_lower="16.5", expected_consumption_upper="23.5",
                deviation_consumption=deviation, analysis_status="review_required" if deviation != "0" else "within_expected",
            )
            assert import_result(connection, result)
            assert not import_result(connection, result)
        building = result_for(
            exported(connection, "demo-fixed")[0], settings, analysis_status="insufficient_data",
            status_reasons=["measurement_scope_not_office"],
        )
        assert import_result(connection, building)
        assert not import_result(connection, building)
        assert connection.scalar(select(func.count()).select_from(analytics_results)) == 3

    path = "offices/demo-145/analytics"
    assert request(client, "GET", path, params=settings)["deviation_consumption"] == "6.8"
    assert request(client, "GET", path, params=february)["analysis_status"] == "within_expected"
    card = request(client, "GET", building_path, params=settings)
    assert card["analysis_status"] == "insufficient_data" and card["freshness_status"] == "current"
    assert card["status_reasons"] == ["measurement_scope_not_office"]
    for field in (
        "actual_consumption", "expected_consumption", "expected_consumption_lower", "expected_consumption_upper",
        "deviation_consumption", "deviation_pct", "potential_payment_savings_rub",
    ):
        assert card[field] is None

    request(client, "POST", "meters/building-heat/resets", 201, json={
        "reset_at": "2025-01-18T00:00:00+03:00", "reason": "Сброс для теста",
    })
    assert request(client, "GET", building_path, params=settings)["freshness_status"] == "stale"
    without_export = AnalyticsImport.model_validate(building.model_dump() | {"input_version": None})
    with engine.begin() as connection:
        assert exported(connection, "demo-fixed") == []
        assert import_result(connection, without_export)
        assert not import_result(connection, without_export)
    card = request(client, "GET", building_path, params=settings)
    assert card["freshness_status"] == "current"
    assert card["input_version"] != building.input_version

    request(client, "PATCH", "meters/building-heat", json={"measurement_scope": "office"})
    assert request(client, "GET", building_path, params=settings)["freshness_status"] == "stale"
    with engine.begin() as connection:
        with pytest.raises(ValueError, match="active non-office meter"):
            import_result(connection, without_export)
    request(client, "GET", building_path, 404, params=february)


def test_insufficient_data_requires_a_reason_and_null_comparison_fields():
    payload = {
        "office_id": "demo-145", "resource": "heat", "timezone": "Europe/Moscow", "unit": "Gcal",
        "period_start": "2025-01-01", "period_end_exclusive": "2025-02-01",
        "analysis_status": "insufficient_data", "model_type": "basic", "model_version": "regression-test",
        "calculated_at": "2026-11-26T08:00:00Z",
    }
    with pytest.raises(ValueError, match="status_reasons"):
        AnalyticsImport.model_validate(payload)
    payload["status_reasons"] = ["measurement_scope_not_office"]
    with pytest.raises(ValueError, match="must be null"):
        AnalyticsImport.model_validate(payload | {"expected_consumption": "20"})
    with pytest.raises(ValueError, match="must be null"):
        AnalyticsImport.model_validate(payload | {"actual_consumption": "26.8"})


def analytics_unavailable(reason, *, resource="heat", unit="Gcal"):
    return AnalyticsImport.model_validate({
        "office_id": "demo-145", "resource": resource, "timezone": "Europe/Moscow", "unit": unit,
        "period_start": "2025-01-01", "period_end_exclusive": "2025-02-01",
        "analysis_status": "insufficient_data", "status_reasons": [reason],
        "model_type": "basic", "model_version": "pilot-test", "calculated_at": "2026-11-26T08:00:00Z",
    })


@pytest.mark.parametrize("reason", ["no_exact_interval", "incomplete_weather"])
def test_replay_of_versionless_result_does_not_refresh_card(live, reason):
    client, engine = live
    login(client, "admin")
    request(client, "DELETE", "readings/heat-145-feb", 204, params={"reason": "Скрыть конечное показание"})
    path = "offices/demo-145/analytics"
    params = {"resource": "heat", "start": "2025-01-01", "end": "2025-02-01"}
    result = analytics_unavailable(reason)
    with engine.begin() as connection:
        assert import_result(connection, result)
        assert not import_result(connection, result)
    card = request(client, "GET", path, params=params)
    assert card["freshness_status"] == "current"

    request(client, "POST", "readings", 201, json={
        "meter_id": "heat-145", "observed_at": FEB, "value": "126.8",
    })
    assert Decimal(report(client)["consumption"]) == Decimal("26.8")
    assert request(client, "GET", path, params=params)["freshness_status"] == "stale"
    with engine.begin() as connection:
        if reason == "no_exact_interval":
            with pytest.raises(ValueError, match="an exact office interval is now available"):
                import_result(connection, result)
        else:
            assert not import_result(connection, result)
        assert connection.scalar(select(func.count()).select_from(analytics_results)) == 1

    stale = request(client, "GET", path, params=params)
    assert stale["freshness_status"] == "stale"
    assert stale["input_version"] == card["input_version"]
    assert stale["status_reasons"] == [reason]


def test_resource_absence_uses_registry_without_importing_results(live, tmp_path, monkeypatch, capsys):
    client, engine = live
    login(client, "admin")
    path = "offices/demo-145/analytics"
    params = {"resource": "water", "start": "2025-01-01", "end": "2025-02-01"}
    absent = request(client, "GET", path, params=params)
    assert absent["analysis_status"] == absent["data_status"] == "not_applicable"
    assert absent["status_reasons"] == ["resource_absent"]
    assert absent["unit"] == "m3" and absent["timezone"] == "Europe/Moscow"
    for field in ("actual_consumption", "expected_consumption", "input_version", "calculated_at", "freshness_status"):
        assert absent[field] is None
    request(client, "GET", path, 404, params=params | {"resource": "unknown"})
    request(client, "GET", path, 404, params=params | {"resource": "heat"})

    result = analytics_unavailable("resource_absent", resource="water", unit="m3")
    result_file = tmp_path / "resource-absent.json"
    result_file.write_text(result.model_dump_json(), encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["cli", "import-ds", str(result_file)])
    cli.main()
    cli.main()
    assert capsys.readouterr().out.splitlines() == ["resource absent; no result stored"] * 2
    with engine.begin() as connection:
        assert connection.scalar(select(func.count()).select_from(analytics_results)) == 0

    request(client, "POST", "office-resources", 201, json={"office_id": "demo-145", "resource_id": "water"})
    request(client, "GET", path, 404, params=params)
    with engine.begin() as connection:
        with pytest.raises(ValueError, match="does not apply to a connected resource"):
            import_result(connection, result)


HANDOFF_DIR = Path(__file__).resolve().parents[1] / "ds" / "expanded" / "handoff"
FULL_PEER_FIELDS = {
    "upper_deviation_threshold_pct": "54.83",
    "above_threshold_months_last_3": 2,
    "comparable_months_last_3": 3,
    "reason_code": None,
}


def electricity_handoff():
    return json.loads((HANDOFF_DIR / "electricity-2025-06.json").read_text(encoding="utf-8"))


def seed_utility_handoff(engine):
    fixture = (HANDOFF_DIR / "seed.sql").read_text(encoding="utf-8")
    seed = fixture.split("BEGIN;", 1)[1].rsplit("COMMIT;", 1)[0]
    with engine.begin() as connection:
        connection.connection.driver_connection.execute(seed, prepare=False)


def test_electricity_peer_comparison_round_trip(live):
    client, engine = live
    login(client, "admin")
    seed_utility_handoff(engine)

    legacy = electricity_handoff()
    peers = legacy["peer_comparison"] | FULL_PEER_FIELDS
    unavailable = peers | {
        "peer_count": 2, "median_expected_consumption": None, "deviation_pct": None,
        "upper_deviation_threshold_pct": None, "above_threshold_months_last_3": 0,
        "comparable_months_last_3": 1, "status": "unavailable", "reason_code": "insufficient_peers",
    }
    zero_reference = unavailable | {
        "peer_count": 8, "median_expected_consumption": "0.000000", "reason_code": "nonpositive_peer_reference",
    }
    path = "offices/pilot-184635/analytics"
    query = {"resource": "electricity", "start": "2025-06-01", "end": "2025-07-01"}

    variants = [legacy["peer_comparison"], peers, unavailable, zero_reference, None]
    for day, variant in enumerate(variants, start=26):
        # The original June file is imported verbatim. Revisions use independent model versions.
        payload = legacy if day == 26 else legacy | {
            "peer_comparison": variant, "model_version": f"peer-contract-test-{day}",
            "calculated_at": f"2026-11-{day}T16:00:00Z",
        }
        result = AnalyticsImport.model_validate(payload)
        with engine.begin() as connection:
            assert import_result(connection, result)
            assert not import_result(connection, result)
        card = request(client, "GET", path, params=query)
        assert card["analysis_status"] == "within_expected"
        assert card["expected_consumption"] == "3354.119100"
        assert card["deviation_pct"] == "0.59"
        assert card["peer_comparison"] == variant

    with engine.begin() as connection:
        assert connection.scalar(select(func.count()).select_from(analytics_results)) == len(variants)


@pytest.mark.parametrize(
    ("changes", "error"),
    [
        ({"unit": "m3"}, "Peer unit must match"),
        ({"peer_count": -1}, "peer_count"),
        ({"peer_count": "8"}, "peer_count"),
        ({"deviation_pct": 65.87}, "deviation_pct"),
        ({"comparable_months_last_3": 4}, "comparable_months_last_3"),
        ({"comparable_months_last_3": 1}, "cannot outnumber comparable"),
        ({"above_threshold_months_last_3": 1}, "at least two exceedance months"),
        ({"reason_code": "insufficient_peers"}, "An available peer comparison"),
        ({"status": "unavailable"}, "requires a reason_code"),
        ({"status": "unsupported"}, "status"),
        ({"deviation_pct": "10"}, "Peer status does not match"),
        ({"status": "within_peer_limit"}, "Peer status does not match"),
        ({"status": "above_peers", "deviation_pct": "54.83", "above_threshold_months_last_3": 1},
         "Peer status does not match"),
    ],
)
def test_electricity_peer_contract_rejects_invalid_values(changes, error):
    payload = electricity_handoff()
    payload["peer_comparison"].update(FULL_PEER_FIELDS | changes)
    with pytest.raises(ValueError, match=error):
        AnalyticsImport.model_validate(payload)


def test_electricity_peer_contract_preserves_unavailable_own_history_rule():
    payload = electricity_handoff()
    payload["peer_comparison"].update(FULL_PEER_FIELDS)
    payload.update(
        analysis_status="insufficient_data", status_reasons=["incomplete_history"],
        expected_consumption=None, expected_consumption_lower=None, expected_consumption_upper=None,
        deviation_consumption=None, deviation_pct=None,
    )
    with pytest.raises(ValueError, match="Unavailable comparison fields must be null"):
        AnalyticsImport.model_validate(payload)


def test_peer_deviation_equal_to_threshold_is_within_limit():
    payload = electricity_handoff()
    peers = payload["peer_comparison"] | FULL_PEER_FIELDS | {
        "status": "within_peer_limit", "deviation_pct": "54.83",
    }
    result = AnalyticsImport.model_validate(payload | {"peer_comparison": peers})
    assert result.model_dump(mode="json")["peer_comparison"] == peers


def test_water_usage_indicators_acceptance_files(live, monkeypatch, capsys):
    client, engine = live
    login(client, "admin")
    seed_utility_handoff(engine)

    def import_file(name):
        monkeypatch.setattr(sys, "argv", ["cli", "import-ds", str(HANDOFF_DIR / name)])
        cli.main()
        return capsys.readouterr().out.strip()

    path = "offices/pilot-184635/analytics"
    june = {"resource": "water", "start": "2025-06-01", "end": "2025-07-01"}
    july = {"resource": "water", "start": "2025-07-01", "end": "2025-08-01"}

    assert import_file("water-2025-06.json") == "imported"
    before = request(client, "GET", path, params=june)
    assert before["usage_indicators"] is None

    assert import_file("water-2025-06.draft.json") == "imported"
    assert import_file("water-2025-06.draft.json") == "already imported"
    assert import_file("water-2025-06.json") == "already imported"
    assert request(client, "GET", path, params=june) == before | {
        "usage_indicators": {"visitors": 3026, "liters_per_visitor": "5.5258"},
    }

    assert import_file("water-2025-07.draft.json") == "imported"
    assert import_file("water-2025-07.draft.json") == "already imported"
    card = request(client, "GET", path, params=july)
    assert card["analysis_status"] == "review_required"
    assert card["usage_indicators"] == {"visitors": 4155, "liters_per_visitor": "5.3236"}

    payload = json.loads((HANDOFF_DIR / "water-2025-06.draft.json").read_text(encoding="utf-8"))
    result = AnalyticsImport.model_validate(payload | {
        "usage_indicators": {"visitors": 3027, "liters_per_visitor": "5.5240"},
    })
    with engine.begin() as connection:
        with pytest.raises(ValueError, match="A different result already exists"):
            import_result(connection, result)
        assert connection.scalar(select(func.count()).select_from(analytics_results)) == 2


def test_usage_indicators_require_water_and_visitors_for_a_ratio():
    payload = electricity_handoff() | {"usage_indicators": {"visitors": 8, "liters_per_visitor": "2.3"}}
    with pytest.raises(ValueError, match="only available for water"):
        AnalyticsImport.model_validate(payload)
    payload = json.loads((HANDOFF_DIR / "water-2025-06.draft.json").read_text(encoding="utf-8"))
    with pytest.raises(ValueError, match="must be null when there are no visitors"):
        AnalyticsImport.model_validate(payload | {"usage_indicators": {"visitors": 0, "liters_per_visitor": "2.3"}})
    result = AnalyticsImport.model_validate(payload | {"usage_indicators": {"visitors": 0, "liters_per_visitor": None}})
    assert result.usage_indicators.liters_per_visitor is None


def test_workspaces_access_and_assignments(live):
    client, _ = live
    login(client, "admin")
    field = request(client, "POST", "office-fields", 201, json={"name": "Помещение для осмотра", "kind": "text"})
    request(client, "PUT", "offices/demo-145/field-values", json={field["id"]: "Подвал"})
    account = request(client, "POST", "accounts", 201, json={
        "login": "manager-network", "password": PASSWORD, "role": "network_manager",
    })
    assert "password_hash" not in account
    regional_engineer = request(client, "POST", "accounts", 201, json={
        "login": "regional-engineer", "password": PASSWORD, "role": "engineer", "region_id": "demo-region",
    })
    request(client, "POST", "accounts", 422, json={
        "login": "wrong-scope", "password": PASSWORD, "role": "engineer", "office_id": "demo-145",
    })
    query = {"resource": "heat", "start": "2025-01-01", "end": "2025-02-01"}
    request(client, "GET", "monitoring", 403, params=query)
    login(client, "manager-network")
    request(client, "GET", "accounts", 403)
    assert request(client, "GET", "offices/demo-145/field-values") == {field["id"]: "Подвал"}
    assert request(client, "GET", "monitoring", params=query)["regions"][0]["charge"] == "140400.00"
    task = {
        "office_id": "demo-145", "assignee_id": regional_engineer["id"], "kind": "meter_check", "title": "Сверить расход",
        "reason": "Проверить исходные данные", "instructions": "Сверить заводской номер и снять показание",
        "due_at": "2025-02-03T08:15:00",
    }
    engineers = request(client, "GET", "offices/demo-145/available-engineers")
    assert regional_engineer["id"] in {person["id"] for person in engineers}
    request(client, "POST", "work-tasks", 404, json={**task, "assignee_id": account["id"]})
    assert "operator" in {row["id"] for row in request(client, "GET", "offices/demo-145/available-operators")}
    request(client, "POST", "work-tasks", 404, json={**task, "office_id": "demo-fixed", "assignee_id": "operator"})
    request(client, "POST", "work-tasks", 404, json={**task, "kind": "maintenance", "assignee_id": "operator"})
    operator_task = request(client, "POST", "work-tasks", 201, json={**task, "assignee_id": "operator"})
    network_task = request(client, "POST", "work-tasks", 201, json=task)
    assert network_task["id"] in {item["id"] for item in request(client, "GET", "work-tasks")}
    request(client, "PATCH", f"work-tasks/{network_task['id']}", 403, json={"result": "Закрыть работу"})
    login(client, "operator")
    request(client, "POST", "work-tasks", 403, json=task)
    assert {item["id"] for item in request(client, "GET", "work-tasks")} == {operator_task["id"]}
    request(client, "PATCH", f"work-tasks/{network_task['id']}", 404, json={"result": "Чужая работа"})
    assert request(client, "PATCH", f"work-tasks/{operator_task['id']}", json={"result": "Показания сверены"})["status"] == "completed"
    login(client, "office_manager")
    request(client, "POST", "work-tasks", 404, json={**task, "office_id": "demo-fixed"})
    assigned = request(client, "POST", "work-tasks", 201, json=task)
    assert assigned["due_at"] == "2025-02-03T05:15:00Z"
    login(client, "engineer")
    assert request(client, "GET", "work-tasks") == []
    request(client, "PATCH", f"work-tasks/{assigned['id']}", 404, json={"result": "Чужая работа"})
    login(client, "regional-engineer")
    assert request(client, "GET", "offices") == []
    assert request(client, "GET", "work-tasks")[0]["instructions"] == task["instructions"]
    finished = request(client, "PATCH", f"work-tasks/{assigned['id']}", json={"result": "Номер совпадает"})
    assert finished["status"] == "completed"
    request(client, "PATCH", f"work-tasks/{assigned['id']}", 409, json={"result": "Повтор"})


def assert_pdf(client, report_id):
    response = client.get(f"/api/v1/reports/{report_id}/pdf")
    assert response.status_code == 200, response.text[:200] if not response.is_success else ""
    assert response.headers["content-type"] == "application/pdf"
    assert response.content.startswith(b"%PDF-")
    assert response.content.rstrip().endswith(b"%%EOF")
    pages = request(client, "GET", f"reports/{report_id}/preview")
    assert pages and all(page.startswith("<svg ") for page in pages)


def test_energy_report_preserves_source_data_and_scope(live):
    client, engine = live
    login(client, "regional_manager")
    path = "offices/demo-fixed/reports"
    body = {"kind": "energy", "month": "2025-01-01", "resource": "heat"}
    request(client, "POST", path, 422, json={**body, "month": "2025-01-02"})
    entry = request(client, "POST", path, json=body)
    assert request(client, "POST", path, json=body)["id"] == entry["id"]
    source = report(client, office="demo-fixed")
    with engine.begin() as connection:
        snapshot = connection.scalar(select(reports.c.payload).where(reports.c.id == entry["id"]))
        assert snapshot["data"]["payment_type"] == "fixed"
        assert snapshot["data"]["charge_rub"] == source["charge_rub"]
        assert snapshot["data"]["consumption"] == source["consumption"]
        assert snapshot["data"]["analytics"] is None
        connection.execute(update(offices).where(offices.c.id == "demo-fixed").values(name="Новое название"))
    revised = request(client, "POST", path, json=body)
    assert revised["id"] != entry["id"]
    assert revised["office_name"] == "Новое название"
    assert request(client, "GET", "reports?kind=energy&limit=1&offset=1") == [entry]
    assert request(client, "GET", "reports", params={"q": "Новое название"}) == [revised]
    assert request(client, "GET", "reports", params={"q": "%_"}) == []
    assert request(client, "GET", "reports?kind=work") == []
    assert_pdf(client, entry["id"])
    login(client, "office_manager")
    assert request(client, "GET", "reports") == []
    request(client, "GET", f"reports/{entry['id']}/pdf", 404)
    request(client, "GET", f"reports/{entry['id']}/preview", 404)
    request(client, "POST", path, 404, json=body)
    login(client, "engineer")
    request(client, "POST", "offices/demo-145/reports", 403, json=body)
    assert request(client, "GET", "reports") == []


def test_work_report_is_saved_with_task_and_documented_amounts(live):
    client, engine = live
    login(client, "office_manager")
    task = request(client, "POST", "work-tasks", 201, json={
        "office_id": "demo-145", "assignee_id": "operator", "kind": "meter_check", "title": "Сверить счётчик",
        "reason": "Проверка расхода", "instructions": "Снять показания", "due_at": "2025-02-03T08:15:00",
    })
    path = f"work-tasks/{task['id']}"
    details = {"outcome": "Сверено", "comment": "Показания совпали", "expense_rub": "0",
               "confirmed_savings_rub": "125.50"}
    body = {"result": "Показания совпали", "details": details}
    login(client, "operator")
    request(client, "PATCH", path, 422, json=body)
    assert request(client, "GET", "work-tasks")[0]["status"] == "scheduled"
    assert request(client, "GET", "reports") == []
    details["document"] = "Акт № 4 от 03.02.2025"
    doc_id = request(client, "PATCH", path, json=body)["report_id"]
    assert request(client, "GET", "reports?kind=work")[0]["id"] == doc_id
    with engine.connect() as connection:
        data = connection.scalar(select(reports.c.payload).where(reports.c.id == doc_id))["data"]
        assert data["task_id"] == task["id"]
        assert data["details"] == {**details, "next_action": None}
    assert_pdf(client, doc_id)
    request(client, "PATCH", path, 409, json=body)
    login(client, "engineer")
    request(client, "GET", f"reports/{doc_id}/pdf", 404)
    login(client, "office_manager")
    assert_pdf(client, doc_id)


def test_employee_contacts_and_office_passport(live):
    client, _ = live
    login(client, "admin")
    profile = {"full_name": "Иванова Анна Петровна", "email": "operator@example.org",
               "job_title": "Специалист", "phone": "+7 (495) 000-00-01"}
    path = "accounts/operator/profile"
    assert request(client, "PATCH", path, json=profile)["phone"] == profile["phone"]
    request(client, "PATCH", path, 422, json={"phone": "позвонить позже"})
    request(client, "PATCH", path, 422, json={"email": "без-адреса"})
    request(client, "PATCH", path, 422, json={"role": "admin"})
    updated = request(client, "PATCH", path, json={"phone": None})
    assert updated["phone"] is None and updated["email"] == profile["email"]
    assert request(client, "PATCH", "accounts/admin/profile", json={"job_title": "Администратор"})["id"] == "admin"
    regional_engineer = request(client, "POST", "accounts", 201, json={
        "login": "eng-contact", "password": PASSWORD, "role": "engineer", "region_id": "demo-region",
        "full_name": "Соколов Павел",
    })
    login(client, "office_manager")
    staff = request(client, "GET", "offices/demo-145/employees")
    staff_ids = {row["id"] for row in staff}
    assert {"operator", "engineer", "office_manager"} <= staff_ids
    assert regional_engineer["id"] not in staff_ids
    operator = next(row for row in staff if row["id"] == "operator")
    assert operator["email"] == profile["email"] and "password_hash" not in operator
    assert regional_engineer["full_name"] in [row["full_name"] for row in request(client, "GET", "offices/demo-145/available-engineers")]
    request(client, "GET", "offices/demo-fixed/employees", 404)
    request(client, "PATCH", path, 403, json={"email": None})
    login(client, "operator")
    request(client, "GET", "offices/demo-145/employees", 403)


def test_manager_orders_follow_scope_and_allow_direct_assignment(live):
    client, engine = live
    login(client, "admin")
    def manager(login_name, role, **scope):
        return request(client, "POST", "accounts", 201, json={
            "login": login_name, "password": PASSWORD, "role": role, **scope,
        })["id"]
    manager("network-chief", "network_manager")
    manager("manager-fixed", "office_manager", office_id="demo-fixed")
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO regions (id, name) VALUES ('elsewhere', 'Другой регион')"))
    foreign = manager("manager-other-region", "regional_manager", region_id="elsewhere")
    login(client, "network-chief")
    targets = request(client, "GET", "management-recipients?region_id=demo-region")
    assert {r["role"] for r in targets} == {"regional_manager", "office_manager"}
    instruction = {"title": "Сверить январские начисления", "instruction": "Проверить ведомость за январь.",
                   "due_on": "2026-12-03", "assignee_id": "regional_manager"}
    create = lambda body: request(client, "POST", "management-orders", 201, json=body)
    head = create(instruction)["id"]
    direct = create({**instruction, "assignee_id": "office_manager"})["id"]
    other = create({**instruction, "assignee_id": foreign})["id"]
    request(client, "POST", "management-orders", 404, json={**instruction, "assignee_id": "engineer"})
    login(client, "regional_manager")
    assert {r["id"] for r in request(client, "GET", "management-orders")} == {head, direct}
    assert request(client, "GET", "management-recipients?region_id=elsewhere") == []
    request(client, "GET", f"management-orders/{other}", 404)
    request(client, "POST", "management-orders", 404, json={**instruction, "assignee_id": foreign})
    child = create({**instruction, "assignee_id": "office_manager", "parent_id": head})["id"]
    request(client, "POST", "management-orders", 403,
            json={**instruction, "assignee_id": "office_manager", "parent_id": direct})
    assert request(client, "GET", f"management-orders?parent_id={head}")[0]["id"] == child
    assert request(client, "PATCH", f"management-orders/{child}", json={"action": "remind"})["reminded_at"]
    request(client, "PATCH", f"management-orders/{child}", 403, json={"action": "complete", "reply": "Готово"})
    login(client, "manager-fixed")
    request(client, "GET", f"management-orders/{child}", 404)
    login(client, "office_manager")
    assert {r["id"] for r in request(client, "GET", "management-orders?box=incoming")} == {direct, child}
    request(client, "GET", f"management-orders/{head}", 404)
    request(client, "POST", "management-orders", 403, json=instruction)
    request(client, "PATCH", f"management-orders/{child}", 403, json={"action": "remind"})
    assert request(client, "PATCH", f"management-orders/{child}", json={"action": "start"})["status"] == "in_progress"
    request(client, "PATCH", f"management-orders/{child}", 422, json={"action": "complete"})
    final = request(client, "PATCH", f"management-orders/{child}", json={"action": "complete", "reply": "Сверка готова"})
    assert final["completed_at"] and not final["can_reply"]
    request(client, "PATCH", f"management-orders/{child}", 409, json={"action": "start"})
    login(client, "regional_manager")
    assert request(client, "GET", f"management-orders/{child}")["reply"] == "Сверка готова"
    request(client, "PATCH", f"management-orders/{head}", json={"action": "complete", "reply": "Проверено регионом"})
    login(client, "network-chief")
    assert request(client, "GET", f"management-orders/{head}")["reply"] == "Проверено регионом"
    login(client, "operator")
    request(client, "GET", "management-orders", 403)
    request(client, "GET", "management-recipients?region_id=demo-region", 403)


def test_order_requires_scoped_evidence_and_receives_work_act(live):
    client, engine = live
    with engine.begin() as conn:
        conn.execute(text("INSERT INTO regions (id, name) VALUES ('other-region', 'Другой регион')"))
        conn.execute(update(offices).where(offices.c.id == "demo-fixed").values(region_id="other-region"))
    login(client, "admin")
    request(client, "POST", "accounts", 201, json={"login": "chief", "password": PASSWORD, "role": "network_manager"})
    login(client, "chief")
    instruction = {"title": "Проверка учёта", "instruction": "Осмотреть прибор и дать ответ", "due_on": "2026-12-10",
                   "assignee_id": "regional_manager", "requires_document": True}
    order = request(client, "POST", "management-orders", 201, json=instruction)
    path = "management-orders/" + order["id"]
    task = {"office_id": "demo-145", "assignee_id": "engineer", "kind": "inspection", "title": "Осмотр прибора",
            "instructions": "Сверить маркировку", "reason": "Проверка учёта", "due_at": "2026-12-05T10:00",
            "order_id": order["id"]}
    report = {"kind": "energy", "month": "2025-01-01", "resource": "heat"}
    foreign = request(client, "POST", "offices/demo-fixed/reports", json=report)["id"]
    request(client, "POST", "work-tasks", 403, json=task)
    login(client, "regional_manager")
    reply = {"action": "complete", "reply": "Прибор и ведомость проверены"}
    request(client, "PATCH", path, 422, json=reply)
    energy = request(client, "POST", "offices/demo-145/reports", json=report)["id"]
    request(client, "PATCH", path, 422, json={**reply, "report_ids": [energy, foreign]})
    assert request(client, "GET", path + "/documents") == []
    assert request(client, "GET", path)["status"] == "assigned"
    assert request(client, "GET", "reports?office_id=demo-fixed") == []
    linked = request(client, "POST", "work-tasks", 201, json=task)
    assert linked["order_id"] == order["id"]
    assert request(client, "GET", "work-tasks?order_id=" + order["id"])[0]["id"] == linked["id"]
    login(client, "operator")
    assert request(client, "GET", "work-tasks?order_id=" + order["id"]) == []
    login(client, "engineer")
    request(client, "GET", path + "/documents", 403)
    act = request(client, "PATCH", "work-tasks/" + linked["id"], json={"result": "Осмотр завершён"})["report_id"]
    assert [r["id"] for r in request(client, "GET", "reports?work_task_id=" + linked["id"])] == [act]
    login(client, "regional_manager")
    assert [r["id"] for r in request(client, "GET", path + "/documents")] == [act]
    assert request(client, "GET", path)["status"] == "assigned"
    assert request(client, "PATCH", path, json={**reply, "report_ids": [energy, act, energy]})["status"] == "completed"
    request(client, "POST", "work-tasks", 403, json=task)
    login(client, "chief")
    assert {r["id"] for r in request(client, "GET", path + "/documents")} == {act, energy}
    assert request(client, "GET", path)["reply"] == reply["reply"]


@pytest.mark.parametrize("required", [True, False])
def test_manager_can_reply_with_only_a_document(live, required):
    client, _ = live
    login(client, "regional_manager")
    order = request(client, "POST", "management-orders", 201, json={
        "title": "Сверка", "instruction": "Проверить начисления", "assignee_id": "office_manager",
        "due_on": "2026-12-10", "requires_document": required,
    })
    path = "management-orders/" + order["id"]
    login(client, "office_manager")
    request(client, "PATCH", path, 422, json={"action": "complete"})
    assert request(client, "GET", path)["status"] == "assigned"
    report = request(client, "POST", "offices/demo-145/reports", json={"kind": "energy", "month": "2025-01-01", "resource": "heat"})
    completed = request(client, "PATCH", path, json={"action": "complete", "report_ids": [report["id"]]})
    assert completed["status"] == "completed" and completed["reply"]
    login(client, "regional_manager")
    assert [r["id"] for r in request(client, "GET", path + "/documents")] == [report["id"]]
