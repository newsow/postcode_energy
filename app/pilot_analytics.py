from collections import defaultdict
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import select

from app.analytics import AnalyticsImport, import_result, service_for_resource
from app.analytics_input import input_rows
from app.analytics_snapshot import period_bounds
from app.pilot_data import pilot_inputs
from app.tables import offices
from ds.national.analytics import analyze
from ds.national.handoff import payload
from ds.national.heat import envelope_coefficient, monthly_heat
from ds.national.simulate import RESOURCES


def thermal_profile(profile, insulated=False):
    if not insulated:
        return profile
    return {**profile, "fragments": [
        {**part, "resistance_m2_c_w": part["resistance_m2_c_w"] * 1.8}
        if part.get("kind", part["name"]) == "external_walls" else part for part in profile["fragments"]
    ]}


def forecast_features(inputs, resource):
    activity, profile, days = (inputs[key] for key in ("activity", "profile", "weather"))
    features = {"days": inputs["days"], "area_m2": profile["area_m2"],
                **{key: activity[key] for key in ("working_days", "open_hours", "staff_days", "visitors")}}
    if resource == "water":
        if any(features[key] is None for key in ("working_days", "staff_days", "visitors")):
            return features, None, "activity_missing"
        return features, None, None
    if resource == "electricity" and not features["area_m2"]:
        return features, None, "office_area_missing"
    features.update(cooling=profile.get("cooling"), electric_heating=profile.get("electric_heating"),
                    cooling_degree_days=round(sum(max(0, temp - 22) for temp, _ in days), 3), heat_model_gcal=0)
    if not days and (resource == "heat" or features["cooling"] or features["electric_heating"]):
        return features, None, "weather_missing"
    if activity["open_hours"] is None or activity["working_days"] is None:
        return features, None, "activity_missing"
    if resource == "electricity" and not features["electric_heating"]:
        return features, None, None
    if profile.get("passport_boundary") == "building":
        return features, None, "thermal_boundary_mismatch"
    if not profile["closed_envelope"]:
        return features, None, "thermal_profile_incomplete"
    workdays = activity["working_days"]
    monthly_profile = {**profile, "daily_open_hours": activity["open_hours"] / workdays if workdays else 0}
    current = thermal_profile(monthly_profile, activity["wall_insulated"])
    insulated = thermal_profile(monthly_profile, True)
    try:
        coefficient, losses = envelope_coefficient(current)
        improved, _ = envelope_coefficient(insulated)
    except ValueError:
        return features, None, "thermal_profile_incomplete"
    features.update(k_envelope=round(coefficient, 6),
                    heat_model_gcal=round(monthly_heat(current, coefficient, days, workdays), 6),
                    heat_wall_insulation_gcal=round(monthly_heat(insulated, improved, days, workdays), 6))
    return features, {
        "source": profile["source"], "k_envelope": features["k_envelope"],
        "fragments": [{"name": part["name"], "label": part.get("label"),
                       "conductance_w_c": round(losses[part["name"]], 6)} for part in current["fragments"]],
        "wall_insulation_expected_gcal": features["heat_wall_insulation_gcal"],
    }, None


def calculate_period(item, resource, candidates, inputs, calculated_at):
    unit = RESOURCES[resource]
    base = {**item, "resource": resource, "unit": unit, "calculated_at": calculated_at,
            "model_type": "physical" if resource == "heat" else "linear"}
    own = [entry for entry in candidates if entry["measurement_scope"] == "office"]
    measured = own[0] if len(own) == 1 else None
    if not own:
        reason = "measurement_scope_not_office" if candidates else "no_exact_interval"
    elif len(own) > 1:
        reason = "ambiguous_meter_interval"
    elif resource == "heat" and measured["heat_load_type"] != "heating":
        reason = "heat_load_type_not_heating"
    else:
        features, thermal, reason = forecast_features(inputs, resource)
        if reason is None:
            observation = {"unit": unit, "actual": float(measured["consumption"]), "applicable": True,
                           "measurement_scope": "office", "heat_load_type": measured["heat_load_type"],
                           "source": "synthetic", "payment_type": None, "quality": "complete",
                           "evidence": inputs["activity"]["water_evidence"] if resource == "water" else {}}
            result = analyze({"features": features, "observations": {resource: observation}}, inputs["model"])[resource]
            reason = result["reason"]
            if reason is None:
                value = payload(item, resource, result, measured, calculated_at)
                if resource == "heat":
                    value["thermal_details"] = thermal
                return AnalyticsImport.model_validate(value)
    return AnalyticsImport.model_validate({
        **base, "analysis_status": "insufficient_data", "status_reasons": [reason],
        "data_status": "complete" if measured else "unavailable",
        "actual_consumption": measured["consumption"] if measured else None,
        "input_version": measured["input_version"] if measured else None,
    })


def recalculate_pilot(db, bundle, office_ids=(), month=None):
    if not bundle:
        raise ValueError("Укажите POSTCODE_ANALYTICS_PILOT")
    selected = tuple(dict.fromkeys(office_ids or bundle["offices"]))
    unknown = set(selected) - bundle["offices"].keys()
    if unknown:
        raise ValueError("Отделения отсутствуют в наборе: " + ", ".join(sorted(unknown)))
    calculated_at = datetime.now(timezone.utc).isoformat()
    counts = {"imported": 0, "unchanged": 0}
    for office_id in selected:
        office = bundle["offices"][office_id]
        office_timezone = db.scalar(select(offices.c.timezone).where(offices.c.id == office_id))
        if month is not None and month not in office["months"]:
            raise ValueError(f"Месяц {month} отсутствует у {office_id}")
        intervals = defaultdict(list)
        for row in input_rows(db, office_id=office_id):
            key = (row["resource"], datetime.fromisoformat(row["period_start"]),
                   datetime.fromisoformat(row["period_end_exclusive"]))
            intervals[key].append(row)
        connected = [resource for resource in RESOURCES if service_for_resource(db, office_id, resource)]
        if not connected:
            raise ValueError(f"Сначала загрузите локальные показания для {office_id}")
        for start in (month,) if month is not None else sorted(office["months"]):
            day = date.fromisoformat(start)
            end = date(day.year + (day.month == 12), day.month % 12 + 1, 1)
            left, right = period_bounds(day, end, office_timezone)
            inputs = pilot_inputs(db, bundle, office_id, day, end)
            item = {"office_id": office_id, "period_start": start, "period_end_exclusive": end.isoformat(),
                    "timezone": office_timezone, "model_version": bundle["model"]["version"]}
            for resource in connected:
                result = calculate_period(item, resource, intervals[resource, left, right], inputs, calculated_at)
                imported = import_result(db, result)
                counts["imported" if imported else "unchanged"] += 1
    return counts
