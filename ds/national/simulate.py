"""Демонстрационные профили и показания. Разметка сохраняется отдельно."""

from calendar import monthrange
from datetime import date, timedelta
from hashlib import blake2b
from math import cos, pi
from random import Random

from ds.national.heat import KWH_PER_GCAL, envelope_coefficient, monthly_heat, temperature_factor


SEED = 20261127
RESOURCES = {"heat": "Gcal", "electricity": "kWh", "water": "m3"}
MONTHS = [(year, month) for year in (2024, 2025) for month in range(1, 13)]
SCENARIOS = {
    "heat": ("overheating", "weak_envelope", "entry_losses", "after_hours"),
    "electricity": ("after_hours", "portable_heaters", "cooling_overuse"),
    "water": ("leak", "cleaning_works", "activity_change"),
}
PILOT_CASES = {
    ("183038", "heat"): "overheating",
    ("184635", "electricity"): "after_hours",
    ("422540", "water"): "leak",
    ("678380", "water"): "zero",
    ("420021", "heat"): "missing",
    ("692760", "heat"): "replacement",
    ("633010", "heat"): "reset",
}
WORKS = {
    ("heat", "overheating", 3): "heating_adjustment",
    ("heat", "weak_envelope", 4): "wall_insulation",
    ("electricity", "after_hours", 5): "equipment_schedule_adjustment",
    ("water", "leak", 5): "leak_repair",
}


def office_seed(office_id, seed=SEED):
    return int.from_bytes(blake2b(f"{seed}:{office_id}".encode(), digest_size=8).digest())


def partition(office_id):
    return "seen" if office_seed(office_id) % 5 else "new_offices"


def profile_for(office, rng):
    area = round(rng.triangular(45, 410, 113), 2)
    height = round(rng.uniform(2.65, 3.6), 3)
    aspect = rng.uniform(1, 2.4)
    length = (area * aspect) ** 0.5
    width = area / length
    heated_volume = round(area * height, 3)
    placement = rng.choice(("detached", "detached", "embedded"))
    sides = [length * height, width * height, length * height, width * height]
    outdoor_walls = sum(sides if placement == "detached" else sides[:rng.choice((1, 2, 2, 3))])
    indoor_walls = sum(sides) - outdoor_walls
    windows = outdoor_walls * rng.uniform(0.10, 0.27)
    doors = min(outdoor_walls * 0.15, rng.choice((2.1, 3.6, 4.4)))
    building = rng.choice(("masonry", "masonry", "panel", "timber", "insulated"))
    wall, window, roof, floor = {
        "masonry": (1.15, 0.46, 1.8, 1.3), "panel": (1.45, 0.51, 2.3, 1.7),
        "timber": (1.75, 0.54, 2.7, 1.8), "insulated": (3.2, 0.78, 4.2, 2.8),
    }[building]
    floor_environment = rng.choice(("ground", "unheated_basement")) if placement == "detached" else rng.choice(
        ("heated_adjacent", "unheated_basement")
    )
    roof_environment = "outdoor" if placement == "detached" else "heated_adjacent"
    reference_outdoor = -4.0  # Опорные условия сценарной оболочки, сохраняются в профиле.
    target = 20.0
    temperatures = {"outdoor": reference_outdoor, "heated_adjacent": target, "ground": 8, "unheated_basement": 5}
    parts = (
        ("external_walls", outdoor_walls - windows - doors, wall, "outdoor"),
        ("windows", windows, window, "outdoor"), ("doors", doors, 0.55, "outdoor"),
        ("upper_boundary", area, roof, roof_environment), ("lower_boundary", area, floor, floor_environment),
        ("adjacent_walls", indoor_walls, 1.1, "heated_adjacent"),
    )
    fragments = []
    for name, size, resistance, environment in parts:
        if size > 1e-8:
            fragments.append({
                "name": name, "area_m2": round(size, 4), "resistance_m2_c_w": round(resistance * rng.uniform(0.85, 1.15), 4),
                "temperature_factor": temperature_factor(target, temperatures[environment], target, reference_outdoor),
                "environment": environment, "source": "synthetic",
            })
    electric_heating = rng.random() < 0.08 and (office["postal_code"], "heat") not in PILOT_CASES
    electric_heating = electric_heating and office["postal_code"] not in {"354000", "422540", "630099"}
    return {
        "office_id": office["office_id"], "source": "synthetic", "placement": placement,
        "construction": building, "closed_envelope": True, "area_m2": area,
        "heated_volume_m3": heated_volume, "ceiling_height_m": height,
        "fragments": fragments, "target_c": target, "reference_outdoor_c": reference_outdoor,
        "heating_cutoff_c": 15.0, "solar_aperture_m2": round(windows * rng.uniform(0.08, 0.22), 3),
        "ventilation_ach": round(rng.uniform(0.25, 1.15), 3), "infiltration_ach": round(rng.uniform(0.25, 0.65), 3),
        "recovery_efficiency": rng.choice((0.0, 0.0, 0.0, 0.45)), "regulation": rng.choice((0.6, 0.7, 0.8, 0.9)),
        "internal_gain_kw": round(area * rng.uniform(0.013, 0.028), 3),
        "daily_open_hours": rng.choice((5, 6, 8, 9, 10, 11)), "week_days": rng.choice((5, 5, 6, 6, 7)),
        "staff": max(1, round(area / rng.uniform(25, 52))),
        "visitors_daily": round(max(8, area * rng.uniform(0.22, 1.28))),
        "cooling": rng.random() < 0.62, "electric_heating": electric_heating,
        "water_style": rng.choice(("staff", "visitors", "mixed")),
    }


def case_for(resource, office, rng):
    code = office["postal_code"]
    selected = PILOT_CASES.get((code, resource))
    if selected:
        return selected
    draw = rng.random()
    if draw < 0.045:
        return rng.choice(("missing", "input_error", "reset", "replacement"))
    if draw < 0.064:
        return "zero"
    if draw < 0.31:
        return rng.choice(SCENARIOS[resource])
    return "normal"


def resource_profiles(office, profile, rng):
    code = office["postal_code"]
    resources = {}
    for resource in RESOURCES:
        unavailable = resource == "heat" and (profile["electric_heating"] or code == "354208")
        unavailable |= resource == "water" and rng.random() < 0.025 and (code, resource) not in PILOT_CASES
        scope = "building" if (resource == "heat" and code == "422540") or rng.random() < 0.018 else "office"
        mixed_heat = resource == "heat" and (code == "630099" or rng.random() < 0.022)
        fixed = code == "354000" if resource == "heat" and code in {"354000", "183038"} else rng.random() < 0.08
        if (code, resource) in PILOT_CASES:
            scope = "office"
            mixed_heat = False
        resources[resource] = {
            "applicable": not unavailable, "measurement_scope": scope,
            "heat_load_type": ("heating_and_dhw" if mixed_heat else "heating") if resource == "heat" else None,
            "payment_type": "fixed" if fixed else "metered",
        }
    return resources


def climate_surrogate(year, month, latitude, longitude, rng):
    """Сценарная погода для отсутствующих рядов, с явным происхождением."""
    latitude = latitude if latitude is not None else 56
    longitude = longitude if longitude is not None else 48
    east = min(1, max(0, ((longitude + 360) % 360 - 37) / 84))
    amplitude = 12 + 12 * east
    mean = 10 - max(0, latitude - 46) * 0.68 - east * 4
    season = cos((month - 7) * pi / 6)
    radiation = max(0.4, 9 + (9 + max(0, latitude - 52) * 0.16) * season)
    return [(mean + amplitude * season + rng.gauss(0, 3), max(0.1, radiation * rng.uniform(0.55, 1.45)))
            for _ in range(monthrange(year, month)[1])]


def active_event(case, resource, year, month, case_month):
    if case == "weak_envelope":
        return year == 2024 or month <= 3
    if case in {"overheating", "entry_losses", "portable_heaters"}:
        return (year, month) in {(2024, 11), (2024, 12), (2025, 1), (2025, 2)}
    if case in {"after_hours", "leak"}:
        return year == 2025 and 2 <= month <= 4
    if case == "cooling_overuse":
        return year == 2025 and month in {6, 7, 8}
    if case == "activity_change":
        return year == 2025 and month >= 7
    return year == 2025 and month == case_month and case not in {"normal"}


def daily_totals(days, start, profile, k_envelope, workdays, visitors, noise, electric_load, rng):
    mean_solar = sum(radiation for _, radiation in days) / len(days)
    heat = electricity = 0.0
    previous = days[0][0]
    for index, (temperature, radiation) in enumerate(days):
        outdoor = 0.73 * temperature + 0.27 * previous
        previous = outdoor
        opened = (start.weekday() + index) % 7 < profile["week_days"]
        hours = profile["daily_open_hours"] if opened else 0
        heat_loss_w = (k_envelope + 0.30 * (
            profile["infiltration_ach"] + profile["ventilation_ach"] * hours / 24
        )) * profile["heated_volume_m3"] * max(0, profile["target_c"] - outdoor)
        if outdoor < profile["heating_cutoff_c"] + 1.0:
            heat += max(0, heat_loss_w * 0.024 - 0.74 * profile["internal_gain_kw"] * hours
                        - 0.63 * profile["solar_aperture_m2"] * radiation / 3.6) / KWH_PER_GCAL
        cooling = profile["area_m2"] * max(0, temperature - 22 + 0.07 * (radiation - mean_solar)) ** 1.15
        standby_kw, operating_kw = electric_load
        electricity += (24 * standby_kw + operating_kw * hours * rng.uniform(0.82, 1.16)
                        + (0.009 * cooling if profile["cooling"] else 0))
    if profile["electric_heating"]:
        electricity += heat * KWH_PER_GCAL * 0.91
    visitor_rate, staff_rate, daily_rate = {
        "staff": (0.0015, 0.038, 0.045), "visitors": (0.0042, 0.020, 0.035), "mixed": (0.0028, 0.028, 0.067),
    }[profile["water_style"]]
    water = visitors * visitor_rate + profile["staff"] * workdays * staff_rate + len(days) * daily_rate
    return {"heat": heat * noise[0] * rng.uniform(0.90, 1.10),
            "electricity": electricity * noise[1] * rng.uniform(0.93, 1.07),
            "water": water * noise[2] * rng.uniform(0.90, 1.10)}


def reading(office, resource, meter_no, boundary, volume, kind="observed"):
    return {"office_id": office["office_id"], "resource": resource, "unit": RESOURCES[resource],
            "meter_id": f"{office['office_id']}-{resource}-m{meter_no}", "local_date": boundary.isoformat(),
            "timezone": office["timezone"], "timezone_source": office["timezone_source"], "source": "synthetic",
            "quality": kind, "value": round(volume, 6) if volume is not None else None}


def simulate_office(office, weather, seed):
    rng = Random(office_seed(office["office_id"], seed))
    profile = profile_for(office, rng)
    coefficient, contributions = envelope_coefficient(profile)
    profile["k_envelope"] = coefficient
    profile["envelope_contributions_w_c"] = contributions
    improved = {**profile, "fragments": [
        {**part, "resistance_m2_c_w": part["resistance_m2_c_w"] * 1.8}
        if part["name"] == "external_walls" else part for part in profile["fragments"]
    ]}
    profile["insulated_walls_k_envelope"], _ = envelope_coefficient(improved)
    resources = resource_profiles(office, profile, rng)
    profile["resources"] = resources
    cases = {resource: case_for(resource, office, rng) for resource in RESOURCES}
    case_months = {resource: 8 if case == "zero" else rng.randint(2, 10) for resource, case in cases.items()}
    noise = (rng.uniform(0.83, 1.21), rng.uniform(0.76, 1.23), rng.uniform(0.78, 1.20))
    area = profile["area_m2"]
    electric_load = (area * rng.uniform(0.004, 0.012), area * rng.uniform(0.012, 0.037))
    state = {resource: {"counter": 100.0, "previous": 100.0, "meter": 1} for resource in RESOURCES}
    initial = [reading(office, resource, 1, date(2024, 1, 1), 100)
               for resource, details in resources.items() if details["applicable"]]
    return profile, initial, simulate_months(office, profile, weather, rng, cases, case_months, noise, electric_load, state)


def simulate_months(office, profile, weather, rng, cases, case_months, noise, electric_load, state):
    office_id = office["office_id"]
    for year, month in MONTHS:
        start = date(year, month, 1)
        feature_key = start.strftime("%Y-%m")
        days = weather.get(feature_key)
        weather_source = office["weather_source"] if days else "synthetic_climate"
        if days is None:
            days = climate_surrogate(year, month, office["latitude"], office["longitude"], rng)
        end = start + timedelta(days=len(days))
        workdays = sum((start.weekday() + index) % 7 < profile["week_days"] for index in range(len(days)))
        active = {resource: active_event(case, resource, year, month, case_months[resource])
                  for resource, case in cases.items()}
        visitors = round(workdays * profile["visitors_daily"] * rng.uniform(0.82, 1.2))
        if active["water"] and cases["water"] == "activity_change":
            visitors = round(visitors * 1.48)
        coefficient = profile["k_envelope"]
        if cases["heat"] == "weak_envelope" and not active["heat"]:
            coefficient = profile["insulated_walls_k_envelope"]
        heat_expected = monthly_heat(profile, coefficient, days, workdays)
        insulation_expected = monthly_heat(profile, profile["insulated_walls_k_envelope"], days, workdays)
        volumes = daily_totals(days, start, profile, coefficient, workdays, visitors, noise, electric_load, rng)
        features = {
            "days": len(days), "working_days": workdays, "open_hours": workdays * profile["daily_open_hours"],
            "staff_days": workdays * profile["staff"], "visitors": visitors,
            "heating_degree_days": round(sum(max(0, 18 - temp) for temp, _ in days), 3),
            "cooling_degree_days": round(sum(max(0, temp - 22) for temp, _ in days), 3),
            "area_m2": profile["area_m2"],
            "cooling": profile["cooling"], "electric_heating": profile["electric_heating"],
            "k_envelope": round(coefficient, 6), "heat_model_gcal": round(heat_expected, 6),
            "heat_wall_insulation_gcal": round(insulation_expected, 6),
        }
        monthly = {"office_id": office_id, "region": office["region"], "timezone": office["timezone"],
                   "period_start": start.isoformat(), "period_end_exclusive": end.isoformat(),
                   "weather_source": weather_source, "features": features, "observations": {}}
        truth = {"office_id": office_id, "period_start": start.isoformat(), "resources": {}}
        readings, service_events = [], []
        for resource, unit in RESOURCES.items():
            details = profile["resources"][resource]
            case = cases[resource] if active[resource] else "normal"
            observation = {**details, "unit": unit, "source": "synthetic", "actual": None,
                           "quality": "not_applicable", "evidence": {}}
            monthly["observations"][resource] = observation
            if not details["applicable"]:
                continue
            work = WORKS.get((resource, cases[resource], month))
            if year == 2025 and work:
                service_events.append({"office_id": office_id, "resource": resource, "local_date": start.isoformat(),
                                       "type": work, "source": "synthetic"})
            value = volumes[resource]
            base = value
            evidence = observation["evidence"]
            if case in {"overheating", "entry_losses", "after_hours", "portable_heaters", "cooling_overuse"}:
                value *= rng.uniform(1.23, 1.51)
            elif case == "leak":
                leak_rate = rng.uniform(0.07, 0.46)
                value += leak_rate * len(days)
            elif case == "cleaning_works":
                value += rng.uniform(2.5, 6.5)
                evidence["maintenance_log_event"] = "cleaning_works"
            elif case == "zero":
                value = 0.0
            if details["measurement_scope"] == "building":
                value *= 2.8
            if details["heat_load_type"] == "heating_and_dhw":
                value += len(days) * 0.1
            counter = state[resource]
            counter["counter"] += value
            quality = "observed"
            meter_value = counter["counter"]
            if case == "missing":
                meter_value = None
                quality = "missing"
            elif case == "input_error":
                meter_value += max(1, value * 2.3)
            elif case in {"reset", "replacement"}:
                event_date = start + timedelta(days=14)
                if case == "replacement":
                    counter["meter"] += 1
                counter["counter"] = meter_value = round(value * 0.45, 6)
                quality = "meter_event"
                service_events.append({"office_id": office_id, "resource": resource,
                                       "local_date": event_date.isoformat(), "type": case, "source": "synthetic"})
            readings.append(reading(office, resource, counter["meter"], end, meter_value, quality))
            previous = counter["previous"]
            if meter_value is None or previous is None:
                observation["quality"] = "missing_month_boundary"
            elif quality == "meter_event":
                observation["quality"] = "meter_event"
            else:
                delta = round(meter_value, 6) - round(previous, 6)
                observation["quality"] = "complete" if delta >= 0 else "negative_delta"
                observation["actual"] = round(delta, 6) if delta >= 0 else None
            counter["previous"] = meter_value
            truth["resources"][resource] = {
                "case": case, "baseline_simulated": round(base, 6), "simulated_consumption": round(value, 6),
                "physical_excess": case in {"overheating", "entry_losses", "after_hours", "portable_heaters",
                                            "cooling_overuse", "leak"} and value > base,
            }
        yield monthly, truth, readings, service_events
