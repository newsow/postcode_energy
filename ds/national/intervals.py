"""Калибровка интервалов отдельно от физического и линейных прогнозов."""

from collections import defaultdict
from math import ceil

from ds.national.simulate import office_seed

FLOOR = {"heat": 0.1, "electricity": 30, "water": 0.25}
METHODS = ("absolute", "relative", "conditional", "split_conformal")


def experiment_split(row):
    bucket = office_seed(row["office_id"])
    if bucket % 5 == 0:
        return "new_offices"
    month = row["period_start"][:7]
    if month < "2025-01":
        return "training"
    if month >= "2025-07":
        return "later_months"
    return "calibration" if (bucket // 5) % 2 == 0 else "validation"


def season(values, settings):
    degree_days = values.get("heating_degree_days")
    if degree_days is None or not values.get("days"):
        return "unknown"
    daily = degree_days / values["days"]
    if daily <= settings["off_season_hdd_per_day"]:
        return "off"
    if daily < settings["heating_hdd_per_day"]:
        return "transition"
    return "heating"


def group(resource, prediction, weather, settings):
    bands = settings["scale_bins"][resource]
    size = str(sum(prediction >= edge for edge in bands))
    if resource != "heat":
        return (size,)
    return (weather + "/" + size, weather)


def residual_scale(resource, prediction, method):
    return max(FLOOR[resource], prediction) if method != "absolute" else 1


def calibrate_samples(samples, method, alphas, settings):
    """Принимает прогнозы и факты исключительно из калибровочной выборки."""
    distributions = defaultdict(list)
    for resource, prediction, actual, weather in samples:
        score = (actual - prediction) / residual_scale(resource, prediction, method)
        for key in ("all", *group(resource, prediction, weather, settings)) if method == "conditional" else ("all",):
            distributions[resource, key].append(score)
    result = {alpha: {} for alpha in alphas}
    for (resource, key), values in distributions.items():
        n = len(values)
        if n < settings["min_group_count"] and key != "all":
            continue
        values.sort()
        for alpha in alphas:
            if method == "split_conformal":
                # Односторонние conformal-квантили для обоих знаков остатка.
                rank = ceil((n + 1) * (1 - alpha))
                if rank > n:
                    continue
                lower, upper = values[n - rank], values[rank - 1]
            else:
                lower, upper = values[int(alpha * (n - 1))], values[int((1 - alpha) * (n - 1))]
            result[alpha].setdefault(resource, {})[key] = {
                "lower": min(0, lower), "upper": max(0, upper), "count": n,
            }
    return result


def interval(resource, prediction, weather, method, bands, settings):
    keys = group(resource, prediction, weather, settings) if method == "conditional" else ()
    band = next((bands[key] for key in keys if key in bands), bands["all"])
    scale = residual_scale(resource, prediction, method)
    return max(0, prediction + band["lower"] * scale), prediction + band["upper"] * scale
