import argparse
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import json
from pathlib import Path
from random import Random


ROOT = Path(__file__).parent
SEED = 20261126
RESOURCES = {"heat": ("Тепло", "Gcal", "3000"), "electricity": ("Электричество", "kWh", "8"),
             "water": ("Вода", "m3", "65")}
OVERHEAT_START = date(2024, 11, 1)
ADJUSTMENT_DATE = date(2025, 3, 1)
REPLACEMENT_DATE = date(2025, 1, 1)
RESET_DATE = date(2025, 2, 15)


def json_file(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def json_lines(path, rows):
    with path.open("w", encoding="utf-8", newline="\n") as stream:
        for row in rows:
            stream.write(json.dumps(row, ensure_ascii=False) + "\n")


def number(value):
    return f"{Decimal(str(value)).quantize(Decimal('0.000001')):f}"


def midnight(day, offset):
    return datetime.combine(day, time.min, offset).isoformat()


def daily_usage(day, outdoor, previous, office, rng):
    area = office["area_m2"]
    heated_area = office["heated_area_m2"] or 0
    placement_factor = 0.75 if office["placement_type"] == "embedded" else 1.0
    hours = (9, 9, 9, 9, 9, 5, 0)[day.weekday()]
    visitors = int(area * hours / 11 * rng.uniform(0.65, 1.3))
    cold = max(0, 17 - (0.7 * outdoor + 0.3 * previous))
    season = day.month in {1, 2, 3, 4, 10, 11, 12} or outdoor < 8
    thermal_load = heated_area * placement_factor * (0.00008 * cold + 0.0000009 * cold**2)
    heat = thermal_load * rng.uniform(0.86, 1.14) if season else 0.0
    electricity = (0.025 * area * 24 + hours * area * 0.014 + max(0, outdoor - 23) * area * 0.0015
                   + visitors * 0.012) * rng.uniform(0.91, 1.09)
    water = (0.004 * visitors + 0.016 * hours + 0.02) * rng.uniform(0.85, 1.15)
    return {"heat": heat, "electricity": electricity, "water": water}


def build(seed):
    rng = Random(seed)
    offices = json.loads((ROOT / "offices.json").read_text(encoding="utf-8"))
    weather = json.loads((ROOT / "weather.json").read_text(encoding="utf-8"))
    by_weather = {series["weather_series_id"]: series["response"] for series in weather}
    registry = defaultdict(list)
    readings, truth = [], []
    registry["office_types"] = [{"id": "pilot-customer-office", "name": "Почтовое отделение"}]
    registry["resources"] = [{"id": key, "name": name, "unit": unit}
                             for key, (name, unit, _) in RESOURCES.items()]
    registry["regions"] = [dict(id=f"pilot-region-{group}", name=name) for group, name in sorted({
        (office["selection_group"], office["region_name"]) for office in offices
    })]

    for source in sorted(offices, key=lambda row: row["postal_code"]):
        code = source["postal_code"]
        features = {key: source[key] for key in ("postal_code", "name", "address", "timezone", "latitude",
                                                   "longitude", "weather_series_id")}
        features.update(id=source["office_id"], region_id=f"pilot-region-{source['selection_group']}",
                        office_type_id="pilot-customer-office", area_m2=rng.randint(75, 300),
                        placement_type=rng.choice(("detached", "embedded")))
        features["heated_area_m2"] = int(features["area_m2"] * rng.uniform(0.78, 0.98))
        features["heated_area_source"] = "synthetic"
        if code == "354208":
            features["heated_area_m2"] = features["heated_area_source"] = None
        registry["offices"].append(features)
        response = by_weather[features["weather_series_id"]]
        offset = timezone(timedelta(seconds=response["utc_offset_seconds"]))
        days = [date.fromisoformat(value) for value in response["daily"]["time"]]
        temperatures = response["daily"]["temperature_2m_mean"]
        usage_by_day = [daily_usage(day, temp, temperatures[max(0, i - 1)], features, rng)
                        for i, (day, temp) in enumerate(zip(days, temperatures))]
        for resource, (_, _, rate) in RESOURCES.items():
            if code == "354208" and resource == "heat":
                continue
            service = f"{features['id']}-{resource}"
            fixed = code == "354000" and resource == "heat"
            shared = code == "422540" and resource == "heat"
            combined = code == "630099" and resource == "heat"
            replacement = code == "692760" and resource == "heat"
            registry["office_resources"].append(dict(id=service, office_id=features["id"], resource_id=resource))
            contract = dict(id=f"{service}-contract", office_resource_id=service, valid_from=days[0].isoformat(),
                            payment_type="fixed" if fixed else "metered")
            if fixed:
                contract["monthly_amount_rub"] = "60000"
            else:
                registry["tariffs"].append(dict(id=f"{service}-tariff", contract_id=contract["id"],
                                               valid_from=days[0].isoformat(), rate_rub_per_unit=rate))
            registry["contracts"].append(contract)

            meter = dict(id=f"{service}-m1", office_resource_id=service, serial_number=f"SYN-{code}-{resource}-1",
                         active_from=midnight(days[0], offset), measurement_scope="building" if shared else "office",
                         include_in_total=not shared)
            if resource == "heat":
                meter["heat_load_type"] = "heating_and_dhw" if combined else "heating"
            if replacement:
                meter["active_to"] = midnight(REPLACEMENT_DATE, offset)
            registry["meters"].append(meter)
            cumulative = 100.0

            def record(day, quality="observed"):
                readings.append(dict(id=f"{meter['id']}-{day:%Y%m%d}", meter_id=meter["id"],
                                     observed_at=midnight(day, offset), source="synthetic", quality=quality,
                                     value=number(cumulative) if quality == "observed" else None))

            record(days[0])
            period_total = avoidable_total = 0.0
            cases = set()
            for day, usage in zip(days, usage_by_day):
                if code == "633010" and resource == "heat" and day == RESET_DATE:
                    cumulative = 0.0
                    registry["meter_resets"].append(dict(meter_id=meter["id"], reset_at=midnight(day, offset),
                                                        reason="Синтетический сброс"))
                    cases.add("meter_reset")
                consumption = usage[resource]
                if shared:
                    consumption *= 3.3
                if combined:
                    consumption += 0.12
                if code == "183038" and resource == "heat" and OVERHEAT_START <= day < ADJUSTMENT_DATE:
                    excess = 0.32 * consumption
                    consumption += excess
                    avoidable_total += excess
                    cases.add("overheating")
                if code == "183038" and resource == "heat" and day == ADJUSTMENT_DATE:
                    cases.add("adjustment_performed")
                if code == "678380" and resource == "water" and day.year == 2025 and day.month == 8:
                    consumption = 0.0
                    cases.add("zero_consumption")
                cumulative += consumption
                period_total += consumption
                boundary = day + timedelta(days=1)
                if boundary.day != 1:
                    continue
                missing = code == "420021" and resource == "heat" and boundary == date(2025, 2, 1)
                if missing:
                    cases.add("missing_month_boundary")
                record(boundary, "missing" if missing else "observed")
                if replacement and boundary == REPLACEMENT_DATE:
                    cases.add("meter_replacement")
                    meter = {key: value for key, value in meter.items() if key != "active_to"} | {
                        "id": f"{service}-m2", "serial_number": f"SYN-{code}-{resource}-2",
                        "active_from": midnight(boundary, offset), "replaces_meter_id": meter["id"],
                    }
                    registry["meters"].append(meter)
                    cumulative = 10.0
                    record(boundary)
                truth.append(dict(office_id=features["id"], resource=resource,
                                  period_start=day.replace(day=1).isoformat(), period_end_exclusive=boundary.isoformat(),
                                  simulated_consumption=number(period_total), simulated_avoidable=number(avoidable_total),
                                  cases=sorted(cases)))
                period_total = avoidable_total = 0.0
                cases.clear()
    return registry, readings, truth


def main():
    parser = argparse.ArgumentParser(description="Воспроизводимый синтетический пилот по данным отделений и погоды")
    parser.add_argument("--seed", type=int, default=SEED)
    parser.add_argument("--output", type=Path, default=ROOT / "synthetic")
    args = parser.parse_args()
    registry, readings, truth = build(args.seed)
    args.output.mkdir(parents=True, exist_ok=True)
    json_file(args.output / "registry.json", registry)
    json_lines(args.output / "readings.jsonl", readings)
    json_lines(args.output / "validation_truth.jsonl", truth)
    json_lines(args.output / "indoor_measurements.jsonl", [
        {"office_id": "pilot-183038", "observed_at": "2025-02-14T11:00:00+03:00",
         "temperature_c": 24.0, "target_temperature_c": 21.0, "source": "synthetic"},
        {"office_id": "pilot-183038", "observed_at": "2025-03-14T11:00:00+03:00",
         "temperature_c": 21.0, "target_temperature_c": 21.0, "source": "synthetic"},
    ])
    json_file(args.output / "manifest.json", {"schema_version": "pilot-synthetic-v1", "seed": args.seed,
                                               "reading_count": len(readings), "truth_count": len(truth)})
    print(f"{len(registry['offices'])} offices, {len(registry['meters'])} meters, {len(readings)} readings")


if __name__ == "__main__":
    main()
