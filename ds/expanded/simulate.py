from collections import defaultdict
from datetime import date, timedelta
import json
from pathlib import Path
from random import Random


ROOT = Path(__file__).parent
SEED = 20261127
RESOURCES = ("electricity", "water")
SCENARIOS = ("normal", "chronic_excess", "spike", "activity_change", "missing_observation")
COUNTS = {"reference": (44, 10, 7, 7, 4), "validation": (14, 4, 3, 2, 1), "test": (14, 4, 2, 3, 1)}
MONTHS = [date(year, month, 1) for year in (2024, 2025) for month in range(1, 13)]
ACTIVITY_START = "2025-07"


def write_jsonl(name, rows):
    with (ROOT / name).open("w", encoding="utf-8", newline="\n") as output:
        for row in rows:
            output.write(json.dumps(row, ensure_ascii=False) + "\n")


def assignments(offices, rng):
    by_region = defaultdict(list)
    for office in offices:
        by_region[office["region"]].append(office["office_id"])
    groups = defaultdict(list)
    for region in sorted(by_region):
        ids = sorted(by_region[region])
        rng.shuffle(ids)
        for group, subset in zip(("reference", "validation", "test"), (ids[:12], ids[12:16], ids[16:])):
            groups[group].extend(subset)
    mapping = {}
    for group, ids in groups.items():
        for resource in RESOURCES:
            pool = [scenario for scenario, count in zip(SCENARIOS, COUNTS[group]) for _ in range(count)]
            if len(ids) != len(pool):
                raise ValueError(f"Некорректный размер группы: {group}")
            rng.shuffle(pool)
            for office_id, scenario in zip(ids, pool):
                mapping[office_id, resource] = (group, scenario)
    return mapping


def scenario_for(group, scenario, rng):
    strength = 1.0
    start = end = None
    if scenario == "chronic_excess":
        start, end, strength = "2024-01", "2025-12", rng.uniform(1.35, 1.75)
    elif scenario == "spike":
        start = end = f"2025-{rng.randint(2, 11):02d}"
        strength = rng.uniform(1.65, 2.25)
    elif scenario == "activity_change":
        start, end = ACTIVITY_START, "2025-12"
        strength = rng.uniform(1.45, 1.65)
    elif scenario == "missing_observation":
        start = end = f"2025-{rng.randint(3, 10):02d}"
    return {"split": group, "scenario": scenario, "start_month": start, "end_month": end,
            "strength": round(strength, 6)}


def active(scenario, month):
    return scenario["start_month"] is not None and scenario["start_month"] <= month <= scenario["end_month"]


def working_days(start, days, week_length):
    return sum((start + timedelta(days=i)).weekday() < week_length for i in range(days))


def build(offices, weather, rng):
    membership = assignments(offices, rng)
    features, observations, scenarios = [], [], []
    for office in sorted(offices, key=lambda row: row["office_id"]):
        office_id = office["office_id"]
        plans = {resource: scenario_for(*membership[office_id, resource], rng) for resource in RESOURCES}
        area = rng.randint(65, 400)
        week_length = rng.choice((5, 5, 6, 7))
        open_hours = rng.choice((6, 8, 8, 10))
        staff = max(1, int(area / 40 * rng.uniform(0.55, 1.65)))
        visits_per_workday = max(12, int(area * rng.uniform(0.23, 1.2)))
        cooling = rng.random() < (0.85 if office["region"] == "south" else 0.58)
        electric_heat = rng.random() < 0.20
        equipment = rng.choice((0.82, 1.0, 1.23))
        base_factor, shift_factor = rng.uniform(0.84, 1.16), rng.uniform(0.76, 1.24)
        water_regime = rng.choice(("visitors", "staff", "facility"))
        visitors_rate, staff_rate, facility_rate = {
            "visitors": (0.0056, 0.023, 0.022), "staff": (0.0010, 0.064, 0.026),
            "facility": (0.00055, 0.026, 0.16),
        }[water_regime]
        water_factor = rng.uniform(0.78, 1.22)
        for resource, plan in plans.items():
            scenarios.append({"office_id": office_id, "resource": resource, **plan,
                              "water_regime": water_regime if resource == "water" else None})
        for start in MONTHS:
            month = start.strftime("%Y-%m")
            period = weather[office_id][month]
            days = period["days"]
            workdays = working_days(start, days, week_length)
            hours = workdays * open_hours
            if plans["electricity"]["scenario"] == "activity_change" and active(plans["electricity"], month):
                hours = round(hours * plans["electricity"]["strength"])
            staff_days = workdays * staff
            visitors = round(visits_per_workday * workdays * rng.uniform(0.83, 1.15))
            if plans["water"]["scenario"] == "activity_change" and active(plans["water"], month):
                visitors = round(visitors * plans["water"]["strength"])
            feature = {"office_id": office_id, "month": month, "region": office["region"],
                       "split": plans["water"]["split"], "days": days, "area_m2": area, "workdays": workdays,
                       "open_hours": hours, "staff_days": staff_days, "visitors": visitors, "cooling": cooling,
                       "electric_heat": electric_heat, "cdd22": period["cdd22"], "hdd18": period["hdd18"],
                       "activity_source": "synthetic", "weather_source": "ERA5-Land"}
            features.append(feature)
            base_electricity = area * 0.325 * days * base_factor
            open_electricity = area * 0.013 * hours * equipment * shift_factor
            cooling_load = area * 0.0085 * period["cdd22"] ** 1.05 if cooling else 0
            heating_load = area * 0.0034 * period["hdd18"] if electric_heat else 0
            electricity = (base_electricity + open_electricity + cooling_load + heating_load) * rng.uniform(0.94, 1.06)
            water = (visitors * visitors_rate + staff_days * staff_rate + days * facility_rate) * water_factor * rng.uniform(0.91, 1.09)
            for resource, amount, unit in (("electricity", electricity, "kWh"), ("water", water, "m3")):
                plan = plans[resource]
                missing = plan["scenario"] == "missing_observation" and active(plan, month)
                if plan["scenario"] in {"chronic_excess", "spike"} and active(plan, month):
                    amount *= plan["strength"]
                value = None if missing else round(amount, 4)
                record = {"office_id": office_id, "month": month, "resource": resource, "unit": unit,
                                     "period_start": start.isoformat(),
                                     "period_end_exclusive": (start + timedelta(days=days)).isoformat(),
                                     "timezone": office["timezone"], "measurement_scope": "office", "source": "synthetic",
                                     "data_status": "unavailable" if missing else "complete", "consumption": value}
                if resource == "electricity":
                    record["kwh_per_m2"] = round(value / area, 4) if value is not None else None
                else:
                    record["m3_per_workday"] = round(value / workdays, 4) if value is not None and workdays else None
                    record["liters_per_visitor"] = round(1000 * value / visitors, 4) if value is not None and visitors else None
                observations.append(record)
    return features, observations, scenarios


def load_inputs():
    offices = json.loads((ROOT / "offices.json").read_text(encoding="utf-8"))
    data = json.loads((ROOT / "weather.json").read_text(encoding="utf-8"))
    weather = {row["office_id"]: {month["month"]: month for month in row["months"]} for row in data}
    return offices, weather


def main():
    offices, weather = load_inputs()
    features, observations, scenarios = build(offices, weather, Random(SEED))
    write_jsonl("monthly_features.jsonl", features)
    write_jsonl("monthly_consumption.jsonl", observations)
    write_jsonl("validation_truth.jsonl", scenarios)
    print(f"Offices: {len(offices)}, office-months: {len(features)}, resource-months: {len(observations)}")


if __name__ == "__main__":
    main()
