"""Расчёт оболочки и месячный тепловой баланс в системе СИ."""

from math import isfinite


KWH_PER_GCAL = 1163.0
KWH_PER_W_DAY = 0.024


def temperature_factor(inside, outside, reference_inside, reference_outside):
    difference = reference_inside - reference_outside
    if difference <= 0:
        raise ValueError("Опорный температурный перепад должен быть положительным")
    return (inside - outside) / difference


def envelope_coefficient(profile):
    volume = profile["heated_volume_m3"]
    fragments = profile["fragments"]
    if not profile["closed_envelope"] or not fragments or not isfinite(volume) or volume <= 0:
        raise ValueError("Для расчёта нужна замкнутая оболочка и положительный отапливаемый объём")
    contributions = {}
    for fragment in fragments:
        name = fragment["name"]
        area, resistance, factor = (fragment[key] for key in ("area_m2", "resistance_m2_c_w", "temperature_factor"))
        if name in contributions or any(not isfinite(value) for value in (area, resistance, factor)):
            raise ValueError(f"Повторный фрагмент или некорректные данные {name}")
        if area <= 0 or resistance <= 0:
            raise ValueError(f"Площадь и сопротивление фрагмента {name} должны быть положительными")
        contributions[name] = factor * area / resistance
    return sum(contributions.values()) / volume, contributions


def heating_characteristic(k_envelope, k_vent, k_internal, k_solar, regulation, air_changes):
    gain_utilization = regulation / (1 + 0.5 * air_changes)
    return k_envelope + k_vent - gain_utilization * (k_internal + k_solar)


def seasonal_heat_kwh(characteristic, volume_m3, degree_days):
    return KWH_PER_W_DAY * characteristic * volume_m3 * degree_days


def monthly_heat(profile, k_envelope, days, workdays):
    """Адаптация баланса к дневной погоде и среднему расписанию за интервал."""
    volume = profile["heated_volume_m3"]
    heating_days = [(outside, radiation) for outside, radiation in days if outside < profile["heating_cutoff_c"]]
    degree_days = sum(max(0, profile["target_c"] - outside) for outside, _ in heating_days)
    if degree_days == 0:
        return 0.0
    mean_outside = sum(outside for outside, _ in heating_days) / len(heating_days)
    density = 353 / (273 + mean_outside)
    air_changes = profile["infiltration_ach"] + profile["ventilation_ach"] * workdays / len(days)
    effective_ach = profile["infiltration_ach"] + (
        profile["ventilation_ach"] * workdays / len(days) * (1 - profile["recovery_efficiency"])
    )
    k_vent = 0.28 * density * effective_ach
    internal_kwh = profile["internal_gain_kw"] * profile["daily_open_hours"] * workdays * len(heating_days) / len(days)
    solar_kwh = sum(radiation for _, radiation in heating_days) * profile["solar_aperture_m2"] / 3.6
    normalization = KWH_PER_W_DAY * volume * degree_days
    q = heating_characteristic(k_envelope, k_vent, internal_kwh / normalization,
                               solar_kwh / normalization, profile["regulation"], air_changes)
    return max(0, seasonal_heat_kwh(q, volume, degree_days) / KWH_PER_GCAL)
