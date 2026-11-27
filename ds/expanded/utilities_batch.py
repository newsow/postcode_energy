import argparse
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
from hashlib import sha256
import json
from math import ceil
from pathlib import Path
from statistics import median
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from evaluate_peers import add_alerts, history_key, join, peer_reference, predict, reference_data
from prepare_handoff import ROOT, UNITS, number, offsets, payload, rows


def month_after(day):
    return (day.replace(day=28) + timedelta(days=4)).replace(day=1)


def month_bounds(source):
    zone = ZoneInfo(source["timezone"])
    bounds = [datetime.fromisoformat(source[key].replace("Z", "+00:00"))
              for key in ("period_start", "period_end_exclusive")]
    if any(bound.utcoffset() is None for bound in bounds):
        raise ValueError("Период export-ds должен содержать смещение времени")
    start, end = [bound.astimezone(zone) for bound in bounds]
    return start, end


def unavailable(source, period, reason, model_version, calculated_at):
    return {**{key: source[key] for key in ("office_id", "resource", "unit", "timezone")},
            **period, "data_status": "unavailable", "analysis_status": "insufficient_data",
            "status_reasons": [reason], "model_type": "basic", "model_version": model_version,
            "calculated_at": calculated_at}


def electricity_reference(source, month, activity, pool, threshold):
    unit = source["unit"]
    matches = pool.get(("electricity", month, unit, source["measurement_scope"]), [])
    if activity and (activity.get("area_m2") or 0) > 0:
        expected, count = peer_reference({**activity, "office_id": source["office_id"], "resource": "electricity"},
                                         "area", matches)
    else:
        expected, count = None, 0
    reference = number(expected) if expected is not None else None
    deviation = 100 * (Decimal(source["consumption"]) / reference - 1) if reference is not None and reference > 0 else None
    reason = None
    if reference is None:
        reason = "insufficient_peers"
    elif deviation is None:
        reason = "nonpositive_peer_reference"
    return {"unit": unit, "median_expected_consumption": str(reference) if reference is not None else None,
            "peer_count": count, "deviation_pct": number(deviation) if deviation is not None else None,
            "upper_deviation_threshold_pct": threshold if deviation is not None else None,
            "reason_code": reason}


def with_peer_status(current, month, earlier):
    previous = date.fromisoformat(month + "-01")
    window = [current]
    for _ in range(2):
        previous = (previous - timedelta(days=1)).replace(day=1)
        if comparison := earlier.get(previous.isoformat()[:7]):
            window.append(comparison)
    comparable = [item for item in window if item["deviation_pct"] is not None]
    hits = sum(item["deviation_pct"] > item["upper_deviation_threshold_pct"] for item in comparable)
    if current["deviation_pct"] is None:
        status = "unavailable"
    elif current["deviation_pct"] <= current["upper_deviation_threshold_pct"]:
        status = "within_peer_limit"
    else:
        status = "persistently_above_peers" if hits >= 2 else "above_peers"
    return {**current, "above_threshold_months_last_3": hits, "comparable_months_last_3": len(comparable),
            "status": status}


def water_indicators(actual, activity):
    visitors = activity.get("visitors") if activity else None
    if visitors is None:
        return None
    if type(visitors) is not int or visitors < 0:
        raise ValueError("Посещаемость должна быть неотрицательным целым числом")
    liters = number(1000 * Decimal(actual) / visitors, "0.0001") if visitors else None
    return {"visitors": visitors, "liters_per_visitor": str(liters) if liters is not None else None}


def water_activity(row):
    if row:
        days, visitors = row.get("workdays"), row.get("visitors")
        if type(days) is int and days >= 0 and type(visitors) is int and visitors >= 0 and (days or visitors):
            return days, visitors
    return None


def fit_water(history):
    samples = [(*water_activity(row), 1000 * row["consumption"]) for row in history if water_activity(row)]
    if len(samples) < 3:
        return None
    dd = sum(days ** 2 for days, _, _ in samples)
    vv = sum(visitors ** 2 for _, visitors, _ in samples)
    dv = sum(days * visitors for days, visitors, _ in samples)
    dy = sum(days * liters for days, _, liters in samples)
    vy = sum(visitors * liters for _, visitors, liters in samples)
    determinant = dd * vv - dv ** 2
    if determinant <= 1e-9 * dd * vv:
        return None
    a = (dy * vv - vy * dv) / determinant
    b = (vy * dd - dy * dv) / determinant
    if a >= 0 and b >= 0:
        return a, b
    # If the unrestricted solution is outside the nonnegative quadrant,
    # the minimum is on one of the two axes.
    if dy ** 2 / dd >= vy ** 2 / vv:
        return dy / dd, 0.0
    return 0.0, vy / vv


def water_expected(coefficients, activity):
    load = water_activity(activity)
    if coefficients is None or load is None:
        return None
    a, b = coefficients
    days, visitors = load
    expected = number((a * days + b * visitors) / 1000)
    return expected if expected > 0 else None


def water_model(study_rows):
    history = defaultdict(list)
    water = [row for row in study_rows if row["resource"] == "water" and row["consumption"] is not None]
    for row in water:
        if row["month"].startswith("2024"):
            history[row["office_id"]].append(row)
    coefficients = {office: fit_water(samples) for office, samples in history.items()}
    residuals = []
    for row in water:
        if row["split"] == "validation" and row["month"].startswith("2025"):
            expected = water_expected(coefficients.get(row["office_id"]), row)
            if expected is not None:
                residuals.append(Decimal(str(row["consumption"])) / expected - 1)
    residuals.sort()
    bounds = None
    if residuals:
        bounds = (min(Decimal(0), residuals[ceil(0.10 * len(residuals)) - 1]),
                  max(Decimal(0), residuals[ceil(0.90 * len(residuals)) - 1]))
    return coefficients, bounds


def run(export, activity_path, calculated_at):
    features = ROOT / "monthly_features.jsonl"
    observations = ROOT / "monthly_consumption.jsonl"
    study_rows = join(rows(features), rows(observations))
    history, pool = reference_data(study_rows)
    validation = predict(study_rows)
    peer_threshold = number(100 * Decimal(str(add_alerts(validation)["electricity", "area"])))
    own_bounds = {resource: offsets(validation, resource) for resource in UNITS}
    water_coefficients, water_bounds = water_model(study_rows)
    activity = {(row["office_id"], row["month"]): row for row in rows(activity_path)}
    fingerprint = sha256()
    for path in (features, observations, activity_path):
        fingerprint.update(path.read_text(encoding="utf-8-sig").encode())
    model_version = f"expanded-utilities-batch-v1-{fingerprint.hexdigest()[:12]}"
    candidates = defaultdict(list)
    skipped = []
    for source in rows(export):
        resource = source["resource"]
        if resource not in UNITS:
            continue
        if source["schema_version"] != "1" or source["unit"] != UNITS[resource]:
            raise ValueError(f"Данные {resource} должны соответствовать export-ds v1 и единице {UNITS[resource]}")
        start, end = month_bounds(source)
        if start.year != 2025:
            continue
        period = {"period_start": start.date().isoformat(), "period_end_exclusive": end.date().isoformat()}
        if start.time() != time.min or end.time() != time.min or start.day != 1 or end.date() != month_after(start.date()):
            skipped.append(unavailable(source, period, "no_exact_month", model_version, calculated_at))
            continue
        key = source["office_id"], resource, start.date().isoformat()[:7]
        candidates[key].append((source, period, (end.date() - start.date()).days))

    references = defaultdict(dict)
    completed = []
    for (office, resource, month), items in sorted(candidates.items()):
        source, period, days = items[0]
        reason = None
        if len(items) != 1:
            reason = "multiple_meter_intervals"
        elif source["measurement_scope"] != "office":
            reason = "measurement_scope_not_office"
        elif source["data_status"] != "complete" or source["consumption"] is None:
            reason = "incomplete_meter_data"
        if reason:
            skipped.append(unavailable(source, period, reason, model_version, calculated_at))
            continue
        context = activity.get((office, month))
        if resource == "electricity":
            references[office][month] = electricity_reference(source, month, context, pool, peer_threshold)
        historical = history.get(history_key({"office_id": office, "resource": resource, "month": month}), [])
        expected = None
        version = model_version
        if resource == "water" and water_bounds is not None:
            expected = water_expected(water_coefficients.get(office), context)
            if expected is not None:
                version = model_version.replace("batch-v1", "batch-water-activity-v1")
                bounds = water_bounds
        if expected is None:
            if len(historical) < (2 if resource == "electricity" else 3):
                skipped.append(unavailable(source, period, "insufficient_history", model_version, calculated_at))
                continue
            expected = number(median(historical) * days)
            bounds = own_bounds[resource]
        own = {"expected": expected, "alert": Decimal(source["consumption"]) > number(expected * (1 + bounds[1]))}
        result = payload(source, period, own, bounds, calculated_at, version)
        if resource == "water":
            result["usage_indicators"] = water_indicators(source["consumption"], context)
        completed.append((result, office, month))

    for result, office, month in completed:
        if result["resource"] == "electricity":
            group = references[office]
            comparison = with_peer_status(group[month], month, group)
            result["peer_comparison"] = comparison
            # The current interval's input_version does not cover the two earlier months.
            hits = comparison["above_threshold_months_last_3"]
            months = comparison["comparable_months_last_3"]
            result["model_version"] += f"-{hits}-{months}"
    return [result for result, _, _ in completed], skipped


def main():
    parser = argparse.ArgumentParser(description="Пакетная аналитика электричества и воды для пилота из 120 отделений")
    parser.add_argument("export", type=Path)
    parser.add_argument("--activity", type=Path, default=ROOT / "monthly_features.jsonl")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        completed, skipped = run(args.export, args.activity, datetime.now(timezone.utc).isoformat())
    except ZoneInfoNotFoundError:
        parser.error("Для локального календаря установи базу часовых поясов: python -m pip install tzdata")
    args.output.mkdir(parents=True, exist_ok=True)
    for name, records in (("analytics.jsonl", completed), ("unavailable.jsonl", skipped)):
        with (args.output / name).open("w", encoding="utf-8", newline="\n") as output:
            for record in records:
                output.write(json.dumps(record, ensure_ascii=False, default=str) + "\n")
    print(f"Analytics records: {len(completed)}; unavailable: {len(skipped)}.")


if __name__ == "__main__":
    main()
