import argparse
from datetime import date, timedelta
from decimal import Decimal
import json
from pathlib import Path
import sys


def calculate(example):
    first, last = example["cumulative_readings"]
    if example["meter_events"] or not 0 <= first["value"] <= last["value"]:
        raise ValueError("Нужны валидные накопительные показания одного прибора без сброса и замены")
    return calculate_interval({
        **example,
        "period_start": first["date"],
        "period_end_exclusive": last["date"],
        "actual_consumption": last["value"] - first["value"],
        "data_completeness": 1.0,
        "data_status": "complete",
    })


def calculate_interval(example):
    if example["unit"] != "Gcal":
        raise ValueError("В примере поддерживаются показания в Гкал")
    start = date.fromisoformat(example["period_start"])
    end = date.fromisoformat(example["period_end_exclusive"])
    if start >= end:
        raise ValueError("Конец интервала должен быть позже начала")
    actual = example["actual_consumption"]
    if actual is not None and actual < 0:
        raise ValueError("Расход за интервал должен быть неотрицательным")
    data_completeness = example["data_completeness"]
    if not 0 <= data_completeness <= 1:
        raise ValueError("Полнота данных должна быть долей от 0 до 1")

    baseline = example["baseline"]
    area = example["heated_area_m2"]
    intensity = baseline["gcal_per_m2_degree_day"]
    band = baseline["relative_review_band"]
    if area <= 0 or intensity <= 0 or not 0 <= band < 1:
        raise ValueError("Нужны положительные площадь и коэффициент, доля диапазона должна быть меньше 1")

    weather = example["daily_outdoor_temp_c"]
    days = [(start + timedelta(days=offset)).isoformat() for offset in range((end - start).days)]
    missing_days = sum(weather.get(day) is None for day in days)
    hdd = None
    if not missing_days:
        hdd = sum(max(0, baseline["balance_temp_c"] - weather[day]) for day in days)

    office_meter = example["measurement_scope"] == "office"
    heating_only = example["heat_load_type"] == "heating_only"
    reasons = []
    if actual is None:
        reasons.append("missing_consumption")
    if example["data_status"] != "complete" or data_completeness < 1:
        reasons.append("incomplete_meter_data")
    if not office_meter:
        reasons.append("measurement_scope_not_office")
    if not heating_only:
        reasons.append("heating_not_separately_measured")
    if missing_days:
        reasons.append("incomplete_weather")
    elif hdd == 0:
        reasons.append("zero_hdd")

    expected = lower = upper = deviation = deviation_pct = None
    status = "insufficient_data"
    hypotheses = []
    if not reasons:
        expected = area * hdd * intensity
        lower, upper = expected * (1 - band), expected * (1 + band)
        deviation = actual - expected
        deviation_pct = 100 * deviation / expected
        status = "within_expected" if lower <= actual <= upper else "review_required"
        indoor = example.get("occupied_indoor_temp_c")
        target = example.get("target_indoor_temp_c")
        if actual > upper and indoor is not None and target is not None and indoor > target:
            hypotheses.append({
                "type": "overheating",
                "status": "pending",
                "description": "Возможное избыточное отопление",
                "evidence": [
                    "Расход выше демонстрационного диапазона ожидания",
                    f"В рабочие часы зафиксировано {indoor} °C при сценарной цели {target} °C",
                ],
                "recommended_action": "Назначить инженеру проверку настроек регулирования",
            })

    return {
        "calculation": {
            "meter_id": example["meter_id"],
            "meter_consumption_gcal": actual,
            "hdd": hdd,
            "missing_weather_days": missing_days,
            "weather_source": example["weather_source"],
        },
        "analytics": {
            "office_id": example["office_id"],
            "resource": "heat",
            "period_start": start.isoformat(),
            "period_end_exclusive": end.isoformat(),
            "timezone": example["timezone"],
            "unit": example["unit"],
            "actual_consumption": actual if office_meter and heating_only else None,
            "expected_consumption": expected,
            "expected_consumption_lower": lower,
            "expected_consumption_upper": upper,
            "deviation_pct": deviation_pct,
            "deviation_consumption": deviation,
            "scenario_avoidable_consumption": None,
            "potential_payment_savings_rub": None,
            "payment_type": example["payment_type"],
            "data_completeness": data_completeness,
            "data_status": example["data_status"],
            "analysis_status": status,
            "status_reasons": reasons,
            "peer_comparison": None,
            "model_type": "basic",
            "model_version": "demo-hdd-untrained-v1",
            "input_version": example["input_version"],
            "calculated_at": example["calculated_at"],
            "freshness_status": "current",
            "hypotheses": hypotheses,
        },
    }


def main():
    parser = argparse.ArgumentParser(description="Воспроизводимый пример расчёта отопления")
    default_input = Path(__file__).with_name("examples") / "demo_145.json"
    parser.add_argument("input", nargs="?", type=Path)
    parser.add_argument("--interval", action="store_true", help="Прочитать готовый интервал вместо показаний")
    args = parser.parse_args()
    if args.interval and args.input is None:
        parser.error("Для --interval укажи путь к JSON с готовым интервалом")
    with (args.input or default_input).open(encoding="utf-8") as source:
        try:
            example = json.load(source, parse_float=Decimal)
            result = calculate_interval(example) if args.interval else calculate(example)
        except (KeyError, ValueError) as error:
            parser.error(str(error))
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(result, default=lambda value: float(round(value, 2)), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
