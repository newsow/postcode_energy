import argparse
from datetime import datetime, timedelta, timezone
from decimal import Decimal, ROUND_HALF_UP
from math import ceil
from pathlib import Path
import json


ROOT = Path(__file__).parent
OFFICE_ID = "pilot-184635"
ZONE = "Europe/Moscow"
MOSCOW_OFFSET = timezone(timedelta(hours=3))
CASES = (("electricity", "2025-06"), ("water", "2025-06"), ("water", "2025-07"))
UNITS = {"electricity": "kWh", "water": "m3"}
MODEL_VERSION = "expanded-utilities-card-v1"


def rows(path):
    with path.open(encoding="utf-8-sig") as source:
        return [json.loads(line) for line in source if line.strip()]


def localized(utc_timestamp):
    value = datetime.fromisoformat(utc_timestamp.replace("Z", "+00:00"))
    if value.utcoffset() is None:
        raise ValueError("Время в export-ds должно содержать смещение")
    return value.astimezone(MOSCOW_OFFSET).isoformat()


def number(value, step="0.000001"):
    return Decimal(str(value)).quantize(Decimal(step), rounding=ROUND_HALF_UP)


def offsets(predictions, resource):
    validation = sorted(Decimal(str(row["relative_deviation"])) for row in predictions
                        if row["split"] == "validation" and row["resource"] == resource
                        and row["model"] == "own_history" and row["relative_deviation"] is not None)
    return (min(Decimal(0), validation[ceil(0.10 * len(validation)) - 1]),
            max(Decimal(0), validation[ceil(0.90 * len(validation)) - 1]))


def source_for(export, observation):
    resource = observation["resource"]
    start = observation["period_start"] + "T00:00:00+03:00"
    end = observation["period_end_exclusive"] + "T00:00:00+03:00"
    matching = [row for row in export if row["office_id"] == OFFICE_ID and row["resource"] == resource
                and localized(row["period_start"]) == start and localized(row["period_end_exclusive"]) == end]
    if len(matching) != 1:
        raise ValueError(f"Нужна одна точная строка export-ds: {resource}, {observation['month']}")
    source = matching[0]
    if (source["schema_version"], source["unit"], source["timezone"], source["measurement_scope"], source["data_status"]) != (
        "1", UNITS[resource], ZONE, "office", "complete"
    ):
        raise ValueError(f"Параметры экспортированного интервала отличаются от примера: {resource}")
    if Decimal(source["consumption"]) != Decimal(str(observation["consumption"])):
        raise ValueError(f"Расход в backend отличается от расчётного примера: {resource}, {observation['month']}")
    return source


def payload(source, observation, own, bounds, calculated_at, model_version=MODEL_VERSION):
    actual = Decimal(source["consumption"])
    expected = number(own["expected"])
    lower, upper = (number(max(Decimal(0), expected * (1 + offset))) for offset in bounds)
    delta = actual - expected
    reasons = ["above_expected_range"] if own["alert"] else []
    if actual < lower:
        reasons.append("below_expected_range")
    return {"office_id": source["office_id"], "resource": source["resource"], "unit": source["unit"], "timezone": source["timezone"],
            "period_start": observation["period_start"], "period_end_exclusive": observation["period_end_exclusive"],
            "actual_consumption": str(actual), "expected_consumption": str(expected),
            "expected_consumption_lower": str(lower), "expected_consumption_upper": str(upper),
            "deviation_consumption": str(delta), "deviation_pct": str(number(100 * delta / expected, "0.01")) if expected else None,
            "data_status": "complete", "analysis_status": "review_required" if reasons else "within_expected",
            "status_reasons": reasons, "hypotheses": [], "model_type": "basic", "model_version": model_version,
            "input_version": source["input_version"], "calculated_at": calculated_at}


def write(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description="Связать три примера карточки с реальным export-ds тестового backend")
    parser.add_argument("export", type=Path)
    parser.add_argument("--output", type=Path, default=ROOT / "handoff")
    args = parser.parse_args()
    export = rows(args.export)
    observations = {(row["resource"], row["month"]): row for row in rows(ROOT / "monthly_consumption.jsonl")
                    if row["office_id"] == OFFICE_ID}
    features = {row["month"]: row for row in rows(ROOT / "monthly_features.jsonl") if row["office_id"] == OFFICE_ID}
    predictions = rows(ROOT / "peer_predictions.jsonl")
    examples = {(row["resource"], row["month"], row["model"]): row for row in predictions if row["office_id"] == OFFICE_ID}
    calculated_at = datetime.now(timezone.utc).isoformat()
    prepared = {}
    for resource, month in CASES:
        observation = observations[resource, month]
        source = source_for(export, observation)
        result = payload(source, observation, examples[resource, month, "own_history"],
                         offsets(predictions, resource), calculated_at)
        if resource == "electricity":
            peer = examples[resource, month, "area"]
            if not peer["persistent_alert"]:
                raise ValueError("В примере электричества ожидается устойчивое превышение относительно аналогов")
            result["peer_comparison"] = {"unit": source["unit"], "median_expected_consumption": str(number(peer["expected"])),
                                         "peer_count": peer["peer_count"],
                                         "deviation_pct": str(number(100 * peer["relative_deviation"], "0.01")),
                                         "status": "persistently_above_peers"}
        else:
            indicators = {"visitors": features[month]["visitors"],
                          "liters_per_visitor": str(number(observation["liters_per_visitor"], "0.0001"))}
            prepared[f"{resource}-{month}.draft.json"] = {**result, "usage_indicators": indicators}
        prepared[f"{resource}-{month}.json"] = result

    args.output.mkdir(parents=True, exist_ok=True)
    for name, result in prepared.items():
        write(args.output / name, result)


if __name__ == "__main__":
    main()
