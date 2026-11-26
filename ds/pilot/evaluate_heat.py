import argparse
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta, timezone
from hashlib import sha256
import json
from math import ceil
from pathlib import Path
from statistics import median, fmean


ROOT = Path(__file__).parent
HELD_OUT = {"pilot-183038", "pilot-354200", "pilot-422370", "pilot-633520", "pilot-678030", "pilot-690106"}
BALANCE_TEMPERATURE_C = 18
VALIDATION_QUANTILE = 0.90
MODEL_VERSION = "pilot-heat-placement-v1"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def read_jsonl(path):
    with path.open(encoding="utf-8-sig") as source:
        return [json.loads(line) for line in source if line.strip()]


def month_after(day):
    return (day.replace(day=28) + timedelta(days=4)).replace(day=1)


def split_for(office_id, start):
    if office_id in HELD_OUT:
        return "new_offices"
    if start.year == 2024:
        return "train"
    return "validation" if start.month <= 6 else "later_months"


def index_monthly_export(export, offsets, resource, unit):
    exact = defaultdict(list)
    spanning = defaultdict(list)
    for row in read_jsonl(export):
        office_id = row["office_id"]
        if row["resource"] != resource or office_id not in offsets:
            continue
        if row["schema_version"] != "1" or row["unit"] != unit:
            raise ValueError(f"Ожидается export-ds v1: {office_id}, {resource}, {unit}")
        bounds = []
        for field in ("period_start", "period_end_exclusive"):
            moment = datetime.fromisoformat(row[field].replace("Z", "+00:00"))
            if moment.utcoffset() is None:
                raise ValueError(f"Ожидается время со смещением: {office_id} / {field}")
            bounds.append(moment.astimezone(offsets[office_id]))
        start, end = bounds
        if start.time() == end.time() == time.min and start.day == 1 and end.date() == month_after(start.date()):
            exact[office_id, start.date()].append(row)
        else:
            spanning[office_id].append((start.date(), end.date()))
    return exact, spanning


def interval_reason(rows, spanning, start, end):
    if not rows:
        return "crosses_month_boundary" if any(left < end and start < right for left, right in spanning) else "no_exact_interval"
    if len(rows) != 1:
        return "multiple_meter_intervals"
    if rows[0]["measurement_scope"] != "office":
        return "measurement_scope_not_office"
    if rows[0]["data_status"] != "complete" or rows[0]["consumption"] is None:
        return "incomplete_meter_data"
    return None


def monthly_intervals(export, balance_temperature_c=BALANCE_TEMPERATURE_C):
    offices = read_json(ROOT / "offices.json")
    weather = {row["weather_series_id"]: row["response"] for row in read_json(ROOT / "weather.json")}
    heat_services = {row["office_id"] for row in read_json(ROOT / "synthetic" / "registry.json")["office_resources"]
                     if row["resource_id"] == "heat"}
    offsets = {office["office_id"]: timezone(timedelta(seconds=weather[office["weather_series_id"]]["utc_offset_seconds"]))
               for office in offices}
    exact, spanning = index_monthly_export(export, offsets, "heat", "Gcal")

    months = [date(year, month, 1) for year in (2024, 2025) for month in range(1, 13)]
    for office in offices:
        office_id = office["office_id"]
        daily = weather[office["weather_series_id"]]["daily"]
        temperatures = dict(zip(daily["time"], daily["temperature_2m_mean"]))
        for start in months:
            end = month_after(start)
            rows = exact[office_id, start]
            item = {"office_id": office_id, "period_start": start.isoformat(),
                    "period_end_exclusive": end.isoformat(), "split": split_for(office_id, start)}
            if office_id not in heat_services:
                reason = "resource_absent"
            else:
                reason = interval_reason(rows, spanning[office_id], start, end)
                if reason is None:
                    reason = add_heat_features(item, rows[0], office, temperatures, start, end, balance_temperature_c)
            yield {**item, "exclusion_reason": reason}


def add_heat_features(item, interval, office, temperatures, start, end, balance_temperature_c):
    if interval["timezone"] != office["timezone"] or interval["weather_series_id"] != office["weather_series_id"]:
        return "weather_or_timezone_mismatch"
    if interval["heat_load_type"] != "heating":
        return "heating_not_separately_measured"
    features = interval["office_features"]
    area = features["heated_area_m2"]
    placement = features["placement_type"]
    if area is None or float(area) <= 0 or placement not in {"detached", "embedded"}:
        return "missing_building_features"
    values = [temperatures.get((start + timedelta(days=i)).isoformat()) for i in range((end - start).days)]
    if any(value is None for value in values):
        return "missing_weather"
    hdd = sum(max(0, balance_temperature_c - value) for value in values)
    item.update(heated_area_m2=float(area), placement_type=placement, hdd=hdd,
                actual_gcal=float(interval["consumption"]), actual_consumption=interval["consumption"],
                timezone=interval["timezone"], input_version=interval["input_version"])
    return "zero_hdd" if hdd <= 0 else None


def slope(rows):
    # Least squares constrained to pass through zero: x = heated area × HDD.
    x_and_y = [(row["heated_area_m2"] * row["hdd"], row["actual_gcal"]) for row in rows]
    return sum(x * y for x, y in x_and_y) / sum(x * x for x, _ in x_and_y)


def fit_models(rows):
    by_area = median(row["actual_gcal"] / row["heated_area_m2"] for row in rows)
    by_hdd = slope(rows)
    by_placement = {group: slope([row for row in rows if row["placement_type"] == group])
                    for group in ("detached", "embedded")}
    return {"area": by_area, "area_hdd": by_hdd, "linear_placement": by_placement}


def predict(model, coefficient, row):
    area = row["heated_area_m2"]
    if model == "area":
        return area * coefficient
    if model == "linear_placement":
        coefficient = coefficient[row["placement_type"]]
    return area * row["hdd"] * coefficient


def summarize(rows, model, events):
    residuals = [row["predictions"][model]["residual_gcal"] for row in rows]
    event_flags = [(row["office_id"], row["period_start"]) in events for row in rows]
    alerts = [row["predictions"][model]["review_required"] for row in rows]
    positives = sum(event_flags)
    hits = sum(event and alert for event, alert in zip(event_flags, alerts))
    false_alarms = sum(not event and alert for event, alert in zip(event_flags, alerts))
    return {"mae_gcal": fmean(map(abs, residuals)), "evaluated_intervals": len(rows),
            "events": positives, "detected_events": hits, "recall": hits / positives if positives else None,
            "false_alarms": false_alarms, "false_alarms_per_100_intervals": 100 * false_alarms / len(rows)}


def evaluate(rows):
    eligible = defaultdict(list)
    for row in rows:
        if row["exclusion_reason"] is None:
            eligible[row["split"]].append(row)
    coefficients = fit_models(eligible["train"])
    validation = eligible["validation"]
    thresholds = {}
    lower_offsets = {}
    for model, coefficient in coefficients.items():
        errors = sorted(row["actual_gcal"] - predict(model, coefficient, row) for row in validation)
        thresholds[model] = max(0, errors[ceil(VALIDATION_QUANTILE * len(errors)) - 1])
        lower_offsets[model] = min(0, errors[ceil(0.10 * len(errors)) - 1])
        for subset in eligible.values():
            for row in subset:
                expected = predict(model, coefficient, row)
                residual = row["actual_gcal"] - expected
                row.setdefault("predictions", {})[model] = {
                    "expected_gcal": expected, "residual_gcal": residual, "review_required": residual > thresholds[model],
                }

    # The labels only enter here, after predictors and anomaly thresholds have been frozen.
    events = {(row["office_id"], row["period_start"])
              for row in read_jsonl(ROOT / "synthetic" / "validation_truth.jsonl")
              if row["resource"] == "heat" and "overheating" in row["cases"]}
    metrics = {split: {model: summarize(eligible[split], model, events) for model in coefficients}
               for split in ("validation", "later_months", "new_offices")}
    selected = min(coefficients, key=lambda model: metrics["validation"][model]["mae_gcal"])
    example = []
    for row in eligible["new_offices"]:
        if row["office_id"] == "pilot-183038" and row["period_start"] in {"2025-02-01", "2025-03-01"}:
            example.append({"period_start": row["period_start"], "actual_gcal": row["actual_gcal"],
                            **row["predictions"][selected]})
    return {"balance_temperature_c": BALANCE_TEMPERATURE_C, "validation_quantile": VALIDATION_QUANTILE,
            "held_out_offices": sorted(HELD_OUT), "selected_by_validation_mae": selected,
            "rows_by_split": dict(Counter(row["split"] for row in rows)),
            "eligible_by_split": {key: len(value) for key, value in eligible.items()},
            "exclusion_counts": dict(Counter(row["exclusion_reason"] for row in rows if row["exclusion_reason"])),
            "fitted_coefficients": coefficients, "alert_thresholds_gcal": thresholds,
            "lower_residual_offsets_gcal": lower_offsets, "metrics": metrics,
            "pilot_183038": example}


def main():
    parser = argparse.ArgumentParser(description="Сравнение трёх моделей отопления на синтетическом пилоте")
    parser.add_argument("--export", type=Path, default=ROOT / "heat_intervals.jsonl")
    parser.add_argument("--output", type=Path, default=ROOT / "evaluation")
    args = parser.parse_args()
    rows = list(monthly_intervals(args.export))
    report = evaluate(rows)
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "metrics.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    selected = report["selected_by_validation_mae"]
    if selected != "linear_placement":
        parser.error("Выбранный подход изменился. Согласуйте новую версию модели перед её фиксацией.")
    model = {"model_type": "basic", "approach": selected,
             "balance_temperature_c": report["balance_temperature_c"],
             "coefficients": report["fitted_coefficients"][selected],
             "upper_offset_gcal": report["alert_thresholds_gcal"][selected],
             "lower_offset_gcal": report["lower_residual_offsets_gcal"][selected],
             "held_out_offices": report["held_out_offices"],
             "training_export_sha256": sha256(args.export.read_bytes()).hexdigest()}
    artifact_hash = sha256(json.dumps(model, sort_keys=True).encode()).hexdigest()
    model["model_version"] = f"{MODEL_VERSION}-{artifact_hash[:12]}"
    (args.output / "heat_model.json").write_text(json.dumps(model, indent=2) + "\n", encoding="utf-8")
    with (args.output / "monthly.jsonl").open("w", encoding="utf-8", newline="\n") as destination:
        for row in rows:
            destination.write(json.dumps(row, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main()
