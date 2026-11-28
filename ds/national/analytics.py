from collections import defaultdict
from math import sqrt
from statistics import median

from ds.national.heat import KWH_PER_GCAL
from ds.national.intervals import FLOOR, interval, season
from ds.national.operations import operational_result
from ds.national.simulate import RESOURCES, partition


VERSION = "national-ds-v2"
UTILITY_FEATURES = {
    "electricity": ("daily_intercept", "area_m2", "area_open_hours_per_day",
                    "area_cdd_per_day_div20", "electric_heat_kwh_per_day_div100"),
    "water": ("daily_intercept", "share_of_workdays", "staff_days_per_day", "visitors_per_day_div100"),
}


def features(row, resource):
    values = row["features"]
    days = values["days"]
    if resource == "electricity":
        return (1, values["area_m2"], values["area_m2"] * values["open_hours"] / days,
                values["cooling"] * values["area_m2"] * values["cooling_degree_days"] / days / 20,
                values["electric_heating"] * values["heat_model_gcal"] * KWH_PER_GCAL / days / 100)
    return (1, values["working_days"] / days, values["staff_days"] / days, values["visitors"] / days / 100)


def partition_for(row):
    if partition(row["office_id"]) == "new_offices":
        return "new_offices"
    if row["period_start"] < "2025":
        return "training"
    return "validation" if row["period_start"] < "2025-07" else "later_months"


def unavailable(observation):
    if not observation["applicable"]:
        return "resource_unavailable"
    if observation["measurement_scope"] != "office":
        return "non_office_meter"
    if observation["heat_load_type"] == "heating_and_dhw":
        return "mixed_heat_load"
    if observation["quality"] != "complete":
        return observation["quality"]
    return None


def comparison_reason(row, resource, observation):
    reason = unavailable(observation)
    if reason is None and resource == "electricity":
        if any(type(row["features"].get(key)) is not bool for key in ("cooling", "electric_heating")):
            return "unknown_equipment_flags"
    return reason


def solve(matrix, target):
    """Решает малую систему нормальных уравнений со стабилизацией диагонали."""
    size = len(target)
    system = [list(row) + [value] for row, value in zip(matrix, target)]
    for index in range(size):
        system[index][index] += 1e-7 * max(1, matrix[index][index])
    for index in range(size):
        pivot = max(range(index, size), key=lambda row: abs(system[row][index]))
        system[index], system[pivot] = system[pivot], system[index]
        divisor = system[index][index]
        system[index] = [value / divisor for value in system[index]]
        for row in range(size):
            if row != index:
                factor = system[row][index]
                system[row] = [value - factor * reference for value, reference in zip(system[row], system[index])]
    return [row[-1] for row in system]


def baseline_scale(row, resource):
    values = row["features"]
    if resource == "heat":
        return values["area_m2"] * values["heating_degree_days"]
    if resource == "electricity":
        return values["area_m2"] * values["days"]
    return values["days"]


def fit(rows):
    sizes = {resource: len(names) for resource, names in UTILITY_FEATURES.items()}
    matrices = {resource: [[0.] * size for _ in range(size)] for resource, size in sizes.items()}
    targets = {resource: [0.] * size for resource, size in sizes.items()}
    counts = defaultdict(int)
    basic = defaultdict(list)
    for row in rows:
        if partition_for(row) != "training":
            continue
        for resource, observation in row["observations"].items():
            if comparison_reason(row, resource, observation):
                continue
            value = observation["actual"]
            scale = baseline_scale(row, resource)
            if scale > 0:
                basic[resource].append(value / scale)
            counts[resource] += 1
            if resource in UTILITY_FEATURES:
                x = features(row, resource)
                y = value / row["features"]["days"]
                for i, predictor in enumerate(x):
                    targets[resource][i] += predictor * y
                    for j in range(i + 1):
                        matrices[resource][i][j] += predictor * x[j]
    coefficients = {}
    for resource, size in sizes.items():
        if counts[resource] < size:
            raise ValueError(f"Недостаточно обучающих интервалов для {resource}")
        matrix = matrices[resource]
        for i in range(size):
            for j in range(i):
                matrix[j][i] = matrix[i][j]
        coefficients[resource] = dict(zip(UTILITY_FEATURES[resource], solve(matrix, targets[resource])))
    return {"version": VERSION, "coefficients": coefficients, "training_counts": dict(counts),
            "reference_rates": {resource: median(values) for resource, values in basic.items()}}


def expected(row, resource, model):
    if resource == "heat":
        return row["features"]["heat_model_gcal"]
    return max(0, row["features"]["days"] * sum(
        value * coefficient for value, coefficient in zip(features(row, resource), model["coefficients"][resource].values())
    ))


def calibrate(rows, model):
    residuals = defaultdict(list)
    for row in rows:
        if partition_for(row) != "validation":
            continue
        for resource, observation in row["observations"].items():
            if not comparison_reason(row, resource, observation):
                prediction = expected(row, resource, model)
                if prediction > 0 or observation["actual"] > 0:
                    residuals[resource].append((observation["actual"] - prediction) / max(FLOOR[resource], prediction))
    bounds = {}
    for resource in RESOURCES:
        values = sorted(residuals[resource])
        if len(values) < 10:
            raise ValueError(f"Недостаточно валидационных интервалов для {resource}")
        bounds[resource] = {"lower": min(0, values[int(.10 * (len(values) - 1))]),
                            "upper": max(0, values[int(.90 * (len(values) - 1))]),
                            "validation_count": len(values)}
    return bounds


def diagnostic(resource, evidence, status, reason):
    if reason == "negative_delta":
        return ("reading_review", "Сверить исходные показания и номер счётчика с автором записи")
    if reason:
        return None
    if status == "measured_zero_review":
        return ("zero_usage_review", "Подтвердить нулевое показание и проверить график работы")
    if status != "above_expected_range":
        return None
    if evidence.get("maintenance_log_event"):
        return ("usage_change_review", "Сверить даты работ с показаниями и уточнить расход на уборку")
    return {
        "heat": ("heat_usage_review", "Подтвердить показания и проверить режим отопления"),
        "electricity": ("electricity_usage_review", "Подтвердить показания и проверить график и режим оборудования"),
        "water": ("water_usage_review", "Подтвердить показания и проверить изменения водопользования и возможные утечки"),
    }[resource]


def analyze(row, model, previous_results=None, history=None):
    policies = model.get("anomaly_policy")
    weather = season(row["features"], model["settings"]) if policies else None
    results = {}
    for resource, observation in row["observations"].items():
        reason = comparison_reason(row, resource, observation)
        actual = observation["actual"]
        result = {"unit": observation["unit"], "actual": actual, "payment_type": observation["payment_type"],
                  "source": observation["source"], "measurement_scope": observation["measurement_scope"],
                  "expected": None, "lower": None, "upper": None, "deviation": None, "deviation_pct": None,
                  "status": "not_applicable" if reason == "resource_unavailable" else "insufficient_data",
                  "reason": reason, "hypothesis": None}
        results[resource] = result
        if policies:
            result.update(
                operational_status="DATA_QUALITY_ISSUE" if reason != "resource_unavailable" else None,
                diagnostic_category=None, statistical_anomaly=None, significant_excess=None,
                consecutive_excess_months=0, excess_above_upper=None, estimated_excess_cost_rub=None,
            )
        if reason is None:
            prediction = expected(row, resource, model)
            if policies:
                policy = policies[resource]
                if policy.get("use_history"):
                    if history is None:
                        raise ValueError("Этот расчёт требует истории отделения")
                    result["base_expected"] = round(prediction, 6)
                    prediction = history.forecast(resource, row["period_start"], prediction, actual, weather,
                                                  observation.get("meter_resolution"))
                lower, upper = interval(resource, prediction, weather, policy["method"], policy["bands"], model["settings"])
                previous = (previous_results or {}).get(resource, {})
                result.update(operational_result(
                    resource, observation, prediction, lower, upper, weather,
                    policy, previous.get("consecutive_excess_months", 0),
                ))
            else:
                band = model["bounds"][resource]
                unit_scale = max(prediction, FLOOR[resource])
                lower = max(0, prediction + band["lower"] * unit_scale)
                upper = prediction + band["upper"] * unit_scale
            status = "within_expected_range"
            if actual > upper:
                status = "above_expected_range"
            elif actual < lower:
                status = "measured_zero_review" if actual == 0 else "below_expected_range"
            result.update(expected=round(prediction, 6), lower=round(lower, 6), upper=round(upper, 6),
                          status=status, deviation=round(actual - prediction, 6),
                          deviation_pct=round(100 * (actual - prediction) / prediction, 2)
                          if prediction >= FLOOR[resource] else None)
            if resource == "heat":
                result["k_envelope"] = row["features"]["k_envelope"]
                result["scenario_wall_insulation_gcal"] = row["features"]["heat_wall_insulation_gcal"]
            elif resource == "electricity":
                result["kwh_per_m2"] = round(actual / row["features"]["area_m2"], 4)
            else:
                visitors = row["features"]["visitors"]
                workdays = row["features"]["working_days"]
                result["usage_indicators"] = {"visitors": visitors,
                                              "liters_per_visitor": round(actual * 1000 / visitors, 4) if visitors else None,
                                              "m3_per_workday": round(actual / workdays, 4) if workdays else None}
        if result.get("diagnostic_category") == "off_season_heat_usage" and result["operational_status"] == "ACTION_REQUIRED":
            hypothesis = ("off_season_heat_usage", "Сверить показания, границу учёта и работу отопления и ГВС за период")
        elif not policies or result["operational_status"] in {"ACTION_REQUIRED", "DATA_QUALITY_ISSUE"}:
            hypothesis = diagnostic(resource, observation["evidence"], result["status"], reason)
        else:
            hypothesis = None
        if hypothesis:
            result["hypothesis"] = {"type": hypothesis[0], "status": "pending", "action": hypothesis[1],
                                    "evidence": observation["evidence"]}
    return results


def collect_metrics(scores, row, truth, results, model):
    split = partition_for(row)
    if split not in {"later_months", "new_offices"}:
        return
    for resource, result in results.items():
        score = scores[split, resource]
        score["intervals"] += 1
        if result["expected"] is None:
            continue
        score["compared"] += 1
        error = result["expected"] - result["actual"]
        score["absolute_error"] += abs(error)
        score["squared_error"] += error ** 2
        baseline = model["reference_rates"][resource] * baseline_scale(row, resource)
        score["absolute_baseline_error"] += abs(baseline - result["actual"])
        positive = result["status"] == "above_expected_range"
        event = truth["resources"][resource]["physical_excess"]
        score["tp" if positive and event else "fp" if positive else "fn" if event else "tn"] += 1


def summarize_metrics(scores):
    report = {}
    for (split, resource), score in sorted(scores.items()):
        compared = score["compared"]
        report.setdefault(split, {})[resource] = {
            "intervals": score["intervals"], "compared": compared,
            "mae": round(score["absolute_error"] / compared, 4) if compared else None,
            "rmse": round(sqrt(score["squared_error"] / compared), 4) if compared else None,
            "baseline_mae": round(score["absolute_baseline_error"] / compared, 4) if compared else None,
            "true_positive": score["tp"], "false_positive": score["fp"],
            "false_negative": score["fn"], "true_negative": score["tn"],
        }
    return report
