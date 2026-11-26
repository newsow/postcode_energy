import argparse
from collections import defaultdict
from datetime import datetime, timezone
from decimal import Decimal, ROUND_HALF_UP
import json
from pathlib import Path

from evaluate_heat import ROOT, monthly_intervals, predict, read_json, read_jsonl


def number(value):
    return Decimal(str(value)).quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)


def analytics_result(row, model, expected, lower, upper, calculated_at, resource, unit):
    actual = Decimal(row["actual_consumption"])
    deviation = actual - expected
    reasons = []
    if actual > upper:
        reasons.append("above_expected_range")
    if actual < lower:
        reasons.append("below_expected_range")
    return {
        **{key: row[key] for key in ("office_id", "period_start", "period_end_exclusive", "timezone", "input_version")},
        "resource": resource,
        "unit": unit,
        "actual_consumption": str(actual),
        "expected_consumption": str(expected),
        "expected_consumption_lower": str(lower),
        "expected_consumption_upper": str(upper),
        "deviation_consumption": str(deviation),
        "deviation_pct": str(round(100 * deviation / expected, 2)) if expected else None,
        "scenario_avoidable_consumption": None,
        "potential_payment_savings_rub": None,
        "data_completeness": 1,
        "data_status": "complete",
        "analysis_status": "review_required" if reasons else "within_expected",
        "status_reasons": reasons,
        "peer_comparison": None,
        "model_type": model["model_type"],
        "model_version": model["model_version"],
        "calculated_at": calculated_at,
        "hypotheses": [],
    }


def analyze(row, model, measurements, calculated_at):
    expected = number(predict(model["approach"], model["coefficients"], row))
    lower = max(Decimal(0), expected + number(model["lower_offset_gcal"]))
    upper = expected + number(model["upper_offset_gcal"])
    result = analytics_result(row, model, expected, lower, upper, calculated_at, "heat", "Gcal")
    if "above_expected_range" in result["status_reasons"]:
        actual = Decimal(row["actual_consumption"])
        hot_samples = [sample for sample in measurements if sample["temperature_c"] > sample["target_temperature_c"]]
        evidence = [f"За период израсходовано {actual:.2f} Гкал при верхней границе {upper:.2f} Гкал."]
        if hot_samples:
            sample = max(hot_samples, key=lambda value: value["observed_at"])
            evidence.append(f"Демонстрационный замер внутри помещения {sample['temperature_c']:g} °C "
                            f"при сценарной цели {sample['target_temperature_c']:g} °C.")
        result["hypotheses"].append({
            "type": "overheating" if hot_samples else "excess_heat_use",
            "status": "pending",
            "description": "Возможный перегрев" if hot_samples else "Повышенное потребление тепла",
            "evidence": evidence,
            "recommended_action": "Проверить настройки отопления" if hot_samples else "Проверить показание и измерить температуру внутри",
        })
    return result


def main():
    parser = argparse.ArgumentParser(description="Пакетный расчёт отопления для пилотных отделений")
    parser.add_argument("export", type=Path, help="JSONL из export-ds")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    model = read_json(ROOT / "evaluation" / "heat_model.json")
    measurements = defaultdict(list)
    for sample in read_jsonl(ROOT / "synthetic" / "indoor_measurements.jsonl"):
        month_start = datetime.fromisoformat(sample["observed_at"]).date().replace(day=1).isoformat()
        measurements[sample["office_id"], month_start].append(sample)

    args.output.mkdir(parents=True, exist_ok=True)
    calculated_at = datetime.now(timezone.utc).isoformat()
    result_count = unavailable_count = 0
    with (
        (args.output / "analytics.jsonl").open("w", encoding="utf-8", newline="\n") as results,
        (args.output / "unavailable.jsonl").open("w", encoding="utf-8", newline="\n") as unavailable,
    ):
        for row in monthly_intervals(args.export, model["balance_temperature_c"]):
            if row["exclusion_reason"]:
                report = {key: row[key] for key in ("office_id", "period_start", "period_end_exclusive")}
                report.update(resource="heat", analysis_status="insufficient_data", status_reasons=[row["exclusion_reason"]])
                unavailable.write(json.dumps(report, ensure_ascii=False) + "\n")
                unavailable_count += 1
            else:
                result = analyze(row, model, measurements[row["office_id"], row["period_start"]], calculated_at)
                results.write(json.dumps(result, ensure_ascii=False) + "\n")
                result_count += 1
    print(f"Расчётов: {result_count}. Недостаточно данных: {unavailable_count}.")


if __name__ == "__main__":
    main()
