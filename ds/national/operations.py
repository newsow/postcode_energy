"""Операционные правила для одного ресурса за месяц."""

from math import isfinite

from ds.national.intervals import FLOOR


def positive_number(value):
    return type(value) in (int, float) and isfinite(value) and value > 0


def minimum_excess(resource, prediction, weather, policy, observation):
    resolution = observation.get("meter_resolution")
    absolute = max(policy["absolute"], resolution if positive_number(resolution) else 0)
    if resource == "heat" and weather == "off":
        absolute = max(absolute, policy["off_season_absolute"])
    return max(absolute, policy["relative"] * prediction if prediction >= FLOOR[resource] else 0)


def operational_result(resource, observation, prediction, lower, upper, weather, policy, previous_streak):
    actual = observation["actual"]
    delta = actual - prediction
    threshold = minimum_excess(resource, prediction, weather, policy, observation)
    outside = actual > upper
    significant = outside and delta >= threshold
    streak = previous_streak + 1 if significant else 0
    excess = max(0, actual - upper)
    payment = observation["payment_type"]
    tariff = observation.get("verified_tariff_rub_per_unit")
    cost = 0 if payment == "fixed" else excess * tariff if payment == "metered" and positive_number(tariff) else None
    large = delta >= policy["action_factor"] * max(threshold, upper - prediction)
    financial_limit = policy.get("action_cost_rub")
    costly = positive_number(financial_limit) and cost is not None and cost >= financial_limit
    category = "off_season_heat_usage" if significant and resource == "heat" and weather == "off" else None
    if actual == 0 < lower:
        status = "DATA_QUALITY_ISSUE"
    elif significant:
        status = "ACTION_REQUIRED" if large or costly or streak >= policy["repeat_months"] else "MONITORING"
    elif outside or actual < lower:
        status = "MINOR_DEVIATION"
    else:
        status = "NORMAL"
    return {
        "operational_status": status, "diagnostic_category": category,
        "statistical_anomaly": outside, "significant_excess": significant,
        "consecutive_excess_months": streak, "excess_above_upper": round(excess, 6),
        "estimated_excess_cost_rub": round(cost, 2) if cost is not None else None,
    }
