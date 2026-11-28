"""Извлекает локальный набор из готовых наблюдений v2."""

import argparse
import json
from pathlib import Path

from ds.national.registry import read_json
from ds.national.run import rows
from ds.national.weather import monthly_weather


GROUPS = (
    ("murmansk-pilot", "Мурманская область", (68.96, 33.08), ("183038", "184635", "183014", "183025")),
    ("krasnodar-pilot", "Краснодарский край", (45.04, 38.98), ("354000", "354208", "350011", "350012")),
    ("tatarstan-pilot", "Республика Татарстан", (55.79, 49.12), ("422540", "420021", "420010", "420054")),
)
START, END = "2025-01-01", "2025-07-01"


def build(dataset, weather_dir):
    offices = {
        f"pilot-{code}": {
            "region_id": region, "postal_code": code, "name": f"Демо ОПС {code}",
            "address": "Демонстрационный адрес",
            "latitude": round(center[0] - 0.018 * index, 6), "longitude": round(center[1] + 0.032 * index, 6),
            "months": {},
        }
        for region, _, center, codes in GROUPS for index, code in enumerate(codes)
    }
    weather = {}
    for record in rows(dataset / "offices.jsonl.gz"):
        office = offices.get(record["office_id"])
        if office is not None:
            series = record["weather_series_id"]
            office.update(timezone=record["timezone"], weather_id=series)
            if series not in weather:
                source = read_json(weather_dir / f"{series}.json")
                weather[series] = {month + "-01": days for month, days in monthly_weather(source).items()
                                   if START[:7] <= month < END[:7]}
    for profile in rows(dataset / "profiles.jsonl.gz"):
        office = offices.get(profile["office_id"])
        if office is not None:
            office["profile"] = profile
    insulated_since = {
        event["office_id"]: event["local_date"]
        for event in rows(dataset / "events.jsonl.gz")
        if event["type"] == "wall_insulation" and event["office_id"] in offices
    }
    for month in rows(dataset / "observations.jsonl.gz"):
        office = offices.get(month["office_id"])
        day = month["period_start"]
        if office is not None and START <= day < END:
            activity = {key: month["features"][key] for key in ("working_days", "open_hours", "staff_days", "visitors")}
            activity["wall_insulated"] = day >= insulated_since.get(month["office_id"], END)
            activity["water_evidence"] = month["observations"]["water"]["evidence"]
            office["months"][day] = activity
    readings = [row for row in rows(dataset / "readings.jsonl.gz")
                if row["office_id"] in offices and START <= row["local_date"] <= END]
    if any(row["quality"] not in {"observed", "missing"} for row in readings):
        raise ValueError("В выбранных месяцах нужны дополнительные события счётчиков")
    if any(len(office["months"]) != 6 or "profile" not in office for office in offices.values()):
        raise ValueError("Неполные месячные признаки или паспорт отделения")
    return {
        "version": "local-analytics-pilot-v1", "start": START, "end": END,
        "regions": {region: name for region, name, _, _ in GROUPS}, "offices": offices,
        "readings": readings, "weather": weather, "model": read_json(dataset / "model.json"),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("weather", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)
    bundle = build(args.dataset, args.weather)
    # Суточные ряды держим компактными, чтобы набор удобно было передавать с веткой.
    args.output.write_text(json.dumps(bundle, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"Готово: {len(bundle['offices'])} отделений, {len(bundle['readings'])} показаний")


if __name__ == "__main__":
    main()
