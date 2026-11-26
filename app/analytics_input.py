import json
from hashlib import sha256

from sqlalchemy import select

from app.accounting import measured_intervals
from app.tables import office_resources, offices, resources


def input_rows(db, *, office_id=None, service_id=None):
    query = select(
        offices, office_resources.c.id.label("service_id"), resources.c.id.label("resource"), resources.c.unit,
    ).select_from(office_resources.join(offices).join(resources))
    if office_id is not None:
        query = query.where(offices.c.id == office_id)
    if service_id is not None:
        query = query.where(office_resources.c.id == service_id)
    for office in db.execute(query.order_by(offices.c.id, resources.c.id)).mappings():
        _, intervals = measured_intervals(db, office["service_id"])
        for interval in intervals:
            if interval.consumption is None:
                continue
            row = interval.model_dump(mode="json", exclude={
                "charge_rub", "contained_in_request", "status_reasons", "include_in_total",
            })
            row.update(
                schema_version="1", office_id=office["id"], resource=office["resource"], unit=office["unit"],
                timezone=office["timezone"], data_status="complete", provenance="measured",
                weather_series_id=office["weather_series_id"],
                office_features={key: str(office[key]) if office[key] is not None else None for key in (
                    "heated_area_m2", "heated_area_source", "placement_type", "latitude", "longitude",
                )},
            )
            payload = json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
            row["input_version"] = sha256(payload.encode()).hexdigest()
            yield row
