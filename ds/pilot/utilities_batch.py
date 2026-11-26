import argparse
from collections import Counter, defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from hashlib import sha256
import json
from math import ceil
from pathlib import Path
from statistics import median

from evaluate_heat import ROOT, index_monthly_export, interval_reason, month_after, read_json
from heat_batch import analytics_result, number


RESOURCES = {
    "electricity": ("kWh", 2, "электричества", "кВт·ч", "Проверить показание, режим работы и включённое оборудование"),
    "water": ("m3", 3, "воды", "м³", "Подтвердить показание и проверить сантехнику"),
}
VALIDATION_END = date(2025, 7, 1)


def monthly_rows(export, resource, unit, offsets, offices):
    exact, spanning = index_monthly_export(export, offsets, resource, unit)
    for office in offices:
        for year in (2024, 2025):
            for month in range(1, 13):
                start = date(year, month, 1)
                end = month_after(start)
                intervals = exact[office, start]
                reason = interval_reason(intervals, spanning[office], start, end)
                item = {"office_id": office, "period_start": start.isoformat(), "period_end_exclusive": end.isoformat(),
                        "days": (end - start).days, "resource": resource, "unit": unit, "reason": reason}
                if reason is None:
                    row = intervals[0]
                    if row["timezone"] != offices[office]:
                        item["reason"] = "timezone_mismatch"
                    else:
                        item.update(actual_consumption=row["consumption"], timezone=row["timezone"],
                                    input_version=row["input_version"], daily=Decimal(row["consumption"]) / item["days"])
                yield item


def history_key(row):
    season = (int(row["period_start"][5:7]) % 12) // 3 if row["resource"] == "electricity" else 0
    return row["office_id"], season


def fit_baseline(rows, resource, minimum):
    history = defaultdict(list)
    for row in rows:
        if row["period_start"] < "2025-01-01" and row["reason"] is None:
            history[history_key(row)].append(row["daily"])
    baselines = {key: median(values) for key, values in history.items() if len(values) >= minimum}
    validation = [row["daily"] - baselines[history_key(row)] for row in rows
                  if "2025-01-01" <= row["period_start"] < VALIDATION_END.isoformat()
                  and row["reason"] is None and history_key(row) in baselines]
    if not validation:
        raise ValueError(f"Недостаточно пригодных интервалов для калибровки: {resource}")
    validation.sort()
    lower = min(Decimal(0), validation[ceil(len(validation) * 0.10) - 1])
    upper = max(Decimal(0), validation[ceil(len(validation) * 0.90) - 1])
    model = {"resource": resource, "model_type": "basic", "min_history_intervals": minimum,
             "history_before": "2025-01-01", "validation_before": VALIDATION_END.isoformat(),
             "validation_count": len(validation), "daily_lower_offset": str(lower), "daily_upper_offset": str(upper),
             "daily_medians": {f"{office}:{season}": str(rate) for (office, season), rate in sorted(baselines.items())}}
    fingerprint = sha256(json.dumps(model, sort_keys=True).encode()).hexdigest()[:12]
    model["model_version"] = f"pilot-{resource}-median-v1-{fingerprint}"
    return baselines, model


def analyze(rows, resource, baselines, model, calculated_at):
    unit, _, name, unit_label, action = RESOURCES[resource]
    results, unavailable = [], []
    for row in rows:
        if row["period_start"] < VALIDATION_END.isoformat():
            continue
        key = history_key(row)
        reason = row["reason"] or ("insufficient_history" if key not in baselines else None)
        if reason is not None:
            unavailable.append({**{field: row[field] for field in ("office_id", "period_start", "period_end_exclusive")},
                                "resource": resource, "unit": unit, "analysis_status": "insufficient_data",
                                "status_reasons": [reason]})
            continue
        rate = baselines[key]
        days = row["days"]
        expected = number(rate * days)
        lower = number(max(Decimal(0), rate + Decimal(model["daily_lower_offset"])) * days)
        upper = number((rate + Decimal(model["daily_upper_offset"])) * days)
        result = analytics_result(row, model, expected, lower, upper, calculated_at, resource, unit)
        if "above_expected_range" in result["status_reasons"]:
            result["hypotheses"].append({
                "type": f"{resource}_usage_review", "status": "pending", "description": f"Повышенный расход {name}",
                "evidence": [f"Расход за период составил {Decimal(result['actual_consumption']):.2f} {unit_label} "
                             f"при верхней границе {upper:.2f} {unit_label}."],
                "recommended_action": action,
            })
        if "below_expected_range" in result["status_reasons"] and Decimal(result["actual_consumption"]) == 0:
            result["hypotheses"].append({
                "type": "zero_usage_review", "status": "pending", "description": f"Нулевой расход {name}",
                "evidence": [f"Месячное потребление равно нулю при нижней границе {lower:.2f} {unit_label}."],
                "recommended_action": "Подтвердить показание и проверить, работало ли отделение в этом периоде",
            })
        results.append(result)
    return results, unavailable


def main():
    parser = argparse.ArgumentParser(description="Базовая месячная аналитика электричества и воды для пилота")
    parser.add_argument("export", type=Path, help="JSONL из export-ds по пилотным отделениям за 2024–2025 годы")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    office_rows = read_json(ROOT / "offices.json")
    weather = {row["weather_series_id"]: row["response"] for row in read_json(ROOT / "weather.json")}
    offsets = {row["office_id"]: timezone(timedelta(seconds=weather[row["weather_series_id"]]["utc_offset_seconds"]))
               for row in office_rows}
    offices = {row["office_id"]: row["timezone"] for row in office_rows}
    calculated_at = datetime.now(timezone.utc).isoformat()
    output, unavailable, models, metrics = [], [], {}, {}
    for resource, (unit, minimum, *_rest) in RESOURCES.items():
        rows = list(monthly_rows(args.export, resource, unit, offsets, offices))
        baselines, model = fit_baseline(rows, resource, minimum)
        results, missing = analyze(rows, resource, baselines, model, calculated_at)
        output.extend(results)
        unavailable.extend(missing)
        models[resource] = model
        errors = [abs(Decimal(row["deviation_consumption"])) for row in results]
        metrics[resource] = {"unit": unit, "result_count": len(results), "unavailable_count": len(missing),
                             "mae": str(number(sum(errors) / len(errors))) if errors else None,
                             "statuses": dict(Counter(row["analysis_status"] for row in results))}
    args.output.mkdir(parents=True, exist_ok=True)
    for filename, rows in (("analytics.jsonl", output), ("unavailable.jsonl", unavailable)):
        (args.output / filename).write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in rows),
                                            encoding="utf-8", newline="\n")
    for filename, value in (("models.json", models), ("metrics.json", metrics)):
        (args.output / filename).write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n",
                                            encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
