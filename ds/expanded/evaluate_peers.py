import argparse
from collections import defaultdict, deque
import json
from math import ceil, log
from pathlib import Path
from random import Random
from statistics import fmean, median

from simulate import build, load_inputs


ROOT = Path(__file__).parent
MIN_PEERS = 5
MAX_PEERS = 8
DISTANCE_LIMIT = 2.0
MODELS = {
    "electricity": ("own_history", "area", "area_hours", "area_hours_weather"),
    "water": ("own_history", "workdays", "workdays_visitors", "workdays_visitors_staff"),
}


def read(name):
    with (ROOT / name).open(encoding="utf-8") as source:
        return [json.loads(line) for line in source if line.strip()]


def relative(a, b):
    return abs(log(a / b))


def distance(resource, model, a, b):
    if resource == "electricity":
        score = relative(a["area_m2"], b["area_m2"])
        if model != "area":
            score += relative(a["open_hours"], b["open_hours"])
        if model == "area_hours_weather":
            score += 0.65 * (a["cooling"] != b["cooling"]) + 0.85 * (a["electric_heat"] != b["electric_heat"])
            score += abs(a["cdd22"] - b["cdd22"]) / 100
            if a["electric_heat"] or b["electric_heat"]:
                score += abs(a["hdd18"] - b["hdd18"]) / 1000
        return score
    score = relative(a["workdays"], b["workdays"])
    if model != "workdays":
        score += relative(a["visitors"] / a["workdays"], b["visitors"] / b["workdays"])
    if model == "workdays_visitors_staff":
        score += relative(a["staff_days"] / a["workdays"], b["staff_days"] / b["workdays"])
    return score


def history_key(row):
    month = int(row["month"][5:])
    season = (month % 12) // 3 if row["resource"] == "electricity" else 0
    return row["office_id"], row["resource"], season


def reference_data(rows):
    own_history = defaultdict(list)
    pool = defaultdict(list)
    for row in rows:
        if row["consumption"] is None:
            continue
        if row["month"].startswith("2024"):
            own_history[history_key(row)].append(row["consumption"] / row["days"])
        elif row["split"] == "reference":
            pool[row["resource"], row["month"], row["unit"], row["measurement_scope"]].append(row)
    return own_history, pool


def peer_reference(row, model, candidates):
    resource = row["resource"]
    denominator = "area_m2" if resource == "electricity" else "workdays"
    ranked = sorted((distance(resource, model, row, peer), peer["office_id"], peer)
                    for peer in candidates if peer["office_id"] != row["office_id"])
    peers = [peer for score, _, peer in ranked[:MAX_PEERS] if score <= DISTANCE_LIMIT]
    if len(peers) < MIN_PEERS:
        return None, len(peers)
    return median(peer["consumption"] / peer[denominator] for peer in peers) * row[denominator], len(peers)


def predict(rows):
    own_history, pool = reference_data(rows)
    predictions = []
    for row in rows:
        if row["split"] == "reference" or not row["month"].startswith("2025"):
            continue
        resource = row["resource"]
        previous = own_history[history_key(row)]
        minimum = 2 if resource == "electricity" else 3
        for model in MODELS[resource]:
            expected, peer_count = None, None
            if row["consumption"] is not None:
                if model == "own_history":
                    if len(previous) >= minimum:
                        expected = median(previous) * row["days"]
                else:
                    candidates = pool[resource, row["month"], row["unit"], row["measurement_scope"]]
                    expected, peer_count = peer_reference(row, model, candidates)
            residual = row["consumption"] / expected - 1 if expected else None
            predictions.append({"office_id": row["office_id"], "resource": resource, "month": row["month"],
                                "split": row["split"], "model": model, "peer_count": peer_count,
                                "actual": row["consumption"], "expected": expected, "relative_deviation": residual})
    return predictions


def add_alerts(predictions):
    calibration = defaultdict(list)
    for row in predictions:
        if row["split"] == "validation" and row["relative_deviation"] is not None:
            calibration[row["resource"], row["model"]].append(row["relative_deviation"])
    thresholds = {key: max(0, sorted(values)[ceil(0.90 * len(values)) - 1]) for key, values in calibration.items()}
    recent = defaultdict(lambda: deque(maxlen=3))
    for row in predictions:
        threshold = thresholds[row["resource"], row["model"]]
        deviation = row["relative_deviation"]
        hit = None if deviation is None else deviation > threshold
        last_months = recent[row["office_id"], row["resource"], row["model"]]
        last_months.append(hit)
        row["alert"] = hit
        row["persistent_alert"] = None if hit is None else hit and sum(value is True for value in last_months) >= 2
    return thresholds


def evaluate(predictions, truth_rows):
    thresholds = add_alerts(predictions)
    scenarios = {(row["office_id"], row["resource"]): row for row in truth_rows}
    metrics = {}
    for resource, models in MODELS.items():
        metrics[resource] = {}
        for model in models:
            test = [row for row in predictions if row["split"] == "test" and row["resource"] == resource and row["model"] == model]
            scored, clean, spikes, shifted = [], [], [], []
            chronic, detected_chronic = set(), set()
            for row in test:
                truth = scenarios[row["office_id"], resource]
                scenario = truth["scenario"]
                active = truth["start_month"] is not None and truth["start_month"] <= row["month"] <= truth["end_month"]
                if scenario == "chronic_excess":
                    chronic.add(row["office_id"])
                    if row["persistent_alert"]:
                        detected_chronic.add(row["office_id"])
                if scenario == "spike" and active:
                    spikes.append(row)
                if scenario == "activity_change" and active:
                    shifted.append(row)
                if row["relative_deviation"] is not None:
                    scored.append(row)
                    if not active or scenario not in {"chronic_excess", "spike"}:
                        clean.append(row)
            metrics[resource][model] = {
                "intervals": len(test), "available": len(scored),
                "median_peer_count": median(row["peer_count"] for row in scored) if model != "own_history" and scored else None,
                "mae": round(fmean(abs(row["actual"] - row["expected"]) for row in scored), 4),
                "alert_threshold_pct": round(100 * thresholds[resource, model], 2),
                "chronic_offices_detected": len(detected_chronic), "chronic_offices": len(chronic),
                "spikes_detected": sum(row["alert"] is True for row in spikes), "spike_months": len(spikes),
                "false_alerts_per_100_comparable_months": round(100 * sum(row["alert"] for row in clean) / len(clean), 2),
                "activity_change_months_alerted": sum(row["alert"] is True for row in shifted),
                "activity_change_months_available": sum(row["alert"] is not None for row in shifted),
                "activity_change_months": len(shifted),
            }
    return metrics


def join(features, observations):
    lookup = {(row["office_id"], row["month"]): row for row in features}
    return [{**lookup[row["office_id"], row["month"]], **row} for row in observations]


def main():
    parser = argparse.ArgumentParser(description="Сравнить признаки подбора аналогов")
    parser.add_argument("--sensitivity", action="store_true", help="Повторить сравнение на двух дополнительных seed")
    args = parser.parse_args()
    predictions = predict(join(read("monthly_features.jsonl"), read("monthly_consumption.jsonl")))
    metrics = evaluate(predictions, read("validation_truth.jsonl"))
    with (ROOT / "peer_predictions.jsonl").open("w", encoding="utf-8", newline="\n") as output:
        for row in predictions:
            output.write(json.dumps(row, ensure_ascii=False) + "\n")
    (ROOT / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8", newline="\n")
    if args.sensitivity:
        offices, weather = load_inputs()
        runs = {}
        for seed in (20261128, 20261129):
            features, observations, truth = build(offices, weather, Random(seed))
            runs[seed] = evaluate(predict(join(features, observations)), truth)
        (ROOT / "sensitivity.json").write_text(json.dumps(runs, indent=2) + "\n", encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
