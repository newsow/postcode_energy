"""Подготовленные входы для локального пилота. Включаются явно через окружение."""

import json
import os
from datetime import date
from functools import lru_cache
from pathlib import Path
from sqlalchemy import select

from app.office_inputs import ThermalPassport, latest_input
from app.tables import office_activity_revisions, offices, thermal_passport_revisions


@lru_cache(maxsize=2)
def _read_bundle(path, modified, size):
    bundle = json.loads(path.read_text(encoding="utf-8"))
    if bundle["version"] != "local-analytics-pilot-v1":
        raise ValueError("Неподдерживаемая версия набора аналитического пилота")
    return bundle


def pilot_bundle():
    location = os.getenv("POSTCODE_ANALYTICS_PILOT")
    if not location:
        return None
    path = Path(location)
    state = path.stat()
    return _read_bundle(path, state.st_mtime_ns, state.st_size)


def pilot_inputs(db, bundle, office_id, start, end):
    if not bundle or office_id not in bundle["offices"]:
        return None
    office = bundle["offices"][office_id]
    day = date.fromisoformat(str(start))
    next_month = date(day.year + (day.month == 12), day.month % 12 + 1, 1)
    if day.day != 1 or str(end) != next_month.isoformat():
        return None
    activity = office["months"].get(day.isoformat())
    if activity is None:
        return None
    area = db.scalar(select(offices.c.area_m2).where(offices.c.id == office_id))
    result = {
        "profile": {**office["profile"], "area_m2": float(area) if area is not None else None},
        "activity": activity,
        "weather": bundle["weather"].get(office["weather_id"], {}).get(day.isoformat(), []),
        "days": (next_month - day).days,
        "model": bundle["model"],
    }
    passport_row = latest_input(db, thermal_passport_revisions, office_id)
    if passport_row:
        passport = ThermalPassport.model_validate(passport_row["payload"])
        ready = not passport.issues()
        fragments = []
        if ready:
            for index, part in enumerate(passport.fragments, start=1):
                fragments.append({
                    "name": f"{part.kind}:{index}", "kind": part.kind, "label": part.label,
                    "area_m2": float(part.area_m2), "resistance_m2_c_w": float(part.resistance_m2_c_w),
                    "temperature_factor": float(part.factor()),
                })
        volume = float(passport.heated_volume_m3) if passport.heated_volume_m3 is not None else None
        result["profile"] = {
            **result["profile"], "source": passport.source, "heated_volume_m3": volume,
            "closed_envelope": ready, "fragments": fragments, "passport_boundary": passport.boundary,
            "cooling": passport.cooling, "electric_heating": passport.electric_heating,
        }
        result["passport_version"] = passport_row["version"]
        # Введённые конструкции уже отражают фактическое состояние на момент заполнения.
        result["activity"] = {**activity, "wall_insulated": False}
    activity_row = latest_input(db, office_activity_revisions, office_id, day)
    if activity_row:
        result["activity"] = {**result["activity"], **activity_row["payload"]}
        if result["activity"]["open_hours"] is not None:
            result["activity"]["open_hours"] = float(result["activity"]["open_hours"])
        result["activity_version"] = activity_row["version"]
    return result
