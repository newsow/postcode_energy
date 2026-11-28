import json
from decimal import Decimal
from pathlib import Path

from app.cli import seed_pilot
from app.pilot_analytics import recalculate_pilot
from app.pilot_data import pilot_bundle
from test_backend import PASSWORD, live, login, request


def test_pilot_calculation_and_snapshot(live, monkeypatch, tmp_path):
    client, engine = live
    source = Path("fixtures/analytics-pilot.json")
    fixture = tmp_path / source.name
    fixture.write_bytes(source.read_bytes())
    monkeypatch.setenv("POSTCODE_ANALYTICS_PILOT", str(fixture))
    bundle = pilot_bundle()
    with engine.begin() as db:
        seed_pilot(db, bundle, PASSWORD)
        seed_pilot(db, bundle, PASSWORD)
        assert recalculate_pilot(db, bundle) == {"imported": 198, "unchanged": 0}
        assert recalculate_pilot(db, bundle) == {"imported": 0, "unchanged": 198}

    login(client, "admin")
    feb = {"start": "2025-02-01", "end": "2025-03-01", "resource": "heat"}
    mar = feb | {"start": "2025-03-01", "end": "2025-04-01"}
    heat_path = "offices/pilot-183038/analytics"
    before = request(client, "GET", heat_path, params=feb)
    after = request(client, "GET", heat_path, params=mar)
    assert before["analysis_status"] == "review_required"
    assert after["analysis_status"] == "within_expected"
    assert before["thermal_details"]["source"] == "synthetic"
    assert before["thermal_details"]["fragments"]
    assert request(client, "GET", "offices/pilot-422540/analytics", params=feb)["status_reasons"] == [
        "measurement_scope_not_office"
    ]
    assert request(client, "GET", "offices/pilot-420021/analytics", params=feb)["status_reasons"] == ["no_exact_interval"]
    assert request(client, "GET", "offices/pilot-354208/analytics", params=feb)["analysis_status"] == "not_applicable"
    billing = request(client, "GET", "offices/pilot-354000/consumption", params=feb)
    assert billing["payment_type"] == "fixed" and billing["charge_rub"] == "60000.00"

    # Новый факт сначала помечает результат устаревшим и попадает в расчёт только после пересчёта.
    login(client, "pilot-operator")
    reading = request(client, "GET", "readings/pilot-183038-heat-m1-20250401")
    request(client, "PATCH", "readings/pilot-183038-heat-m1-20250401",
            json={"value": str(Decimal(reading["value"]) + 1), "reason": "Проверка пересчёта пилота"})
    assert request(client, "GET", heat_path, params=mar)["freshness_status"] == "stale"
    with engine.begin() as db:
        counts = recalculate_pilot(db, bundle, ["pilot-183038"], "2025-03-01")
        assert counts["imported"] == 1
    refreshed = request(client, "GET", heat_path, params=mar)
    assert refreshed["freshness_status"] == "current"
    assert Decimal(refreshed["actual_consumption"]) == Decimal(after["actual_consumption"]) + 1
    assert refreshed["expected_consumption"] == after["expected_consumption"]

    # Замена файла входов инвалидирует расчёт, даже когда показания не менялись.
    updated = json.loads(fixture.read_text(encoding="utf-8"))
    updated["offices"]["pilot-183038"]["profile"]["fragments"][0]["resistance_m2_c_w"] *= 2
    replacement = fixture.with_suffix(".tmp")
    replacement.write_text(json.dumps(updated), encoding="utf-8")
    replacement.replace(fixture)
    assert request(client, "GET", heat_path, params=feb)["freshness_status"] == "stale"
    with engine.begin() as db:
        recalculate_pilot(db, pilot_bundle(), ["pilot-183038"], "2025-02-01")
    renovated = request(client, "GET", heat_path, params=feb)
    assert renovated["freshness_status"] == "current"
    assert Decimal(renovated["expected_consumption"]) < Decimal(before["expected_consumption"])

    # Версии паспорта из формы берут приоритет над готовым файлом.
    passport_path = "offices/pilot-183038/thermal-passport"
    loaded = request(client, "GET", passport_path)
    assert loaded["ready"] and loaded["version"] == 0 and loaded["can_edit"]
    initial_passport = loaded["passport"]
    draft = initial_passport | {"heated_volume_m3": None, "cooling": None, "document_reference": "Паспорт, лист 3"}
    save = {"base_version": 0, "passport": draft}
    request(client, "PUT", "offices/pilot-184635/thermal-passport", status=404, json=save)
    request(client, "PUT", passport_path, status=422,
            json=save | {"passport": draft | {"heated_volume_m3": -1}})
    first = request(client, "PUT", passport_path, json=save)
    assert first["version"] == 1 and first["author"] == "pilot-operator" and first["updated_at"]
    assert not first["ready"] and "heated_volume_m3" in first["missing_fields"]
    assert first["passport"]["cooling"] is None
    assert request(client, "GET", passport_path) == first
    request(client, "PUT", passport_path, status=409, json=save)
    assert request(client, "GET", heat_path, params=feb)["freshness_status"] == "stale"
    recalc = "offices/pilot-183038/analytics/recalculate"
    request(client, "POST", recalc, status=409, json={"month": "2025-07-01"})
    request(client, "POST", recalc, json={"month": "2025-02-01"})
    incomplete = request(client, "GET", heat_path, params=feb)
    assert incomplete["status_reasons"] == ["thermal_profile_incomplete"]
    assert incomplete["actual_consumption"] == before["actual_consumption"]
    assert request(client, "GET", heat_path, params=feb | {"resource": "electricity"})["status_reasons"] == [
        "unknown_equipment_flags"
    ]
    added = initial_passport["fragments"][0] | {"area_m2": "18", "label": "Северная стена"}
    corrected = initial_passport | {"document_reference": "Паспорт, лист 3",
                                    "fragments": [*initial_passport["fragments"], added]}
    second = request(client, "PUT", passport_path, json={"base_version": 1, "passport": corrected})
    assert second["ready"] and second["version"] == 2
    assert request(client, "PUT", passport_path, json={"base_version": 2, "passport": corrected})["version"] == 2
    request(client, "POST", recalc, json={"month": "2025-02-01"})
    recalculated = request(client, "GET", heat_path, params=feb)
    assert recalculated["freshness_status"] == "current"
    assert Decimal(recalculated["thermal_details"]["k_envelope"]) > Decimal(renovated["thermal_details"]["k_envelope"])
    assert Decimal(recalculated["expected_consumption"]) > Decimal(renovated["expected_consumption"])
    assert recalculated["actual_consumption"] == renovated["actual_consumption"]
    assert any(fragment["label"] == "Северная стена" for fragment in recalculated["thermal_details"]["fragments"])
    assert request(client, "POST", recalc, json={"month": "2025-02-01"})["imported"] == 0

    # Неизвестная посещаемость сохраняется отдельно от нуля и влияет на водную модель.
    activity_path = "offices/pilot-183038/analytics-activity"
    period = {"month": "2025-02-01"}
    request(client, "GET", activity_path, status=422, params={"month": "2025-02-02"})
    load = request(client, "GET", activity_path, params=period)
    request(client, "PUT", activity_path, status=422, params=period,
            json={"base_version": 0, "activity": load["activity"] | {"working_days": 31}})
    recorded = request(client, "PUT", activity_path, params=period,
                       json={"base_version": 0, "activity": load["activity"] | {"visitors": None}})
    assert recorded["version"] == 1 and recorded["activity"]["visitors"] is None
    request(client, "POST", recalc, json={"month": "2025-02-01"})
    water = feb | {"resource": "water"}
    missing_visitors = request(client, "GET", heat_path, params=water)
    assert missing_visitors["status_reasons"] == ["activity_missing"]
    zero = request(client, "PUT", activity_path, params=period,
                   json={"base_version": 1, "activity": load["activity"] | {"visitors": 0}})
    assert zero["version"] == 2 and zero["activity"]["visitors"] == 0
    assert request(client, "GET", heat_path, params=water)["freshness_status"] == "stale"
    request(client, "POST", recalc, json={"month": "2025-02-01"})
    without_visitors = request(client, "GET", heat_path, params=water)
    assert without_visitors["expected_consumption"] is not None
    assert without_visitors["actual_consumption"] == missing_visitors["actual_consumption"]

    login(client, "pilot-manager")
    assert request(client, "GET", passport_path)["can_edit"]
    manager_save = request(client, "PUT", passport_path, json={"base_version": 2, "passport": draft})
    assert manager_save["author"] == "pilot-manager"
    completion = passport_path + "/completion-request"
    request(client, "POST", completion, status=422, json={"assignee_id": "pilot-engineer"})
    assignment = request(client, "POST", completion, json={"assignee_id": "pilot-operator"})
    assert assignment["completion_request"]["assignee"] == "pilot-operator"
    details = "offices/pilot-183038/passport-details"
    request(client, "PATCH", details, status=422, json={"timezone": "Moon/Base"})
    request(client, "PATCH", details, status=422, json={"area_m2": "1", "heated_area_m2": "2"})
    request(client, "PATCH", details, status=422, json={"address": "Изменение вне формы"})
    updated_office = request(client, "PATCH", details, json={
        "area_m2": "180", "heated_area_m2": "170", "floors": 2, "work_schedule": "Пн–пт 09:00–18:00",
        "placement_type": "embedded", "timezone": "Asia/Yekaterinburg",
    })
    assert updated_office["floors"] == 2 and updated_office["timezone"] == "Asia/Yekaterinburg"
    request(client, "POST", recalc, json={"month": "2025-02-01"})
    assert request(client, "GET", heat_path, params=feb)["status_reasons"] == ["no_exact_interval"]
    request(client, "PATCH", details, json={"timezone": "Europe/Moscow"})

    login(client, "pilot-operator")
    assert request(client, "GET", passport_path)["completion_request"]["assignee"] == "pilot-operator"
    request(client, "POST", completion, status=403, json={"assignee_id": "pilot-operator"})
    request(client, "PATCH", "offices/pilot-184635/passport-details", status=404, json={"floors": 3})
    assert request(client, "PATCH", details, json={"floors": 3})["floors"] == 3
    complete = request(client, "PUT", passport_path, json={"base_version": 3, "passport": corrected})
    assert complete["ready"] and complete["completion_request"] is None

    login(client, "pilot-regional")
    assert not request(client, "GET", passport_path)["can_edit"]
    request(client, "PATCH", details, status=403, json={"floors": 4})
