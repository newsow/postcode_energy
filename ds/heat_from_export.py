import argparse
from datetime import datetime, time, timezone
from decimal import Decimal, InvalidOperation
import json
from pathlib import Path
import sys
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from heat_demo import calculate_interval


DEMO_INTERVAL = Path(__file__).with_name("examples") / "demo_145_interval.json"


def to_local(value, zone):
    timestamp = datetime.fromisoformat(value[:-1] + "+00:00" if value.endswith("Z") else value)
    if timestamp.utcoffset() is None:
        raise ValueError("Границы export-ds должны содержать смещение времени")
    return timestamp.astimezone(zone)


def calculate_export(source, demo):
    try:
        zone = ZoneInfo(demo["timezone"])
    except ZoneInfoNotFoundError:
        raise ValueError("Для локальных дат установи базу часовых поясов: python -m pip install tzdata") from None

    match = None
    for line_number, line in enumerate(source, start=1):
        if not line.strip():
            continue
        try:
            row = json.loads(line, parse_float=Decimal)
        except json.JSONDecodeError as error:
            raise ValueError(f"Строка {line_number}: некорректный JSON") from error
        if not isinstance(row, dict):
            raise ValueError(f"Строка {line_number}: ожидается объект JSON")
        if (row.get("office_id"), row.get("meter_id"), row.get("resource")) != (
            demo["office_id"], demo["meter_id"], "heat"
        ):
            continue
        if row.get("schema_version") != "1":
            raise ValueError("Поддерживается версия 1 выгрузки export-ds")
        if row["timezone"] != demo["timezone"]:
            raise ValueError("Часовой пояс выгрузки отличается от часового пояса демонстрационного периода")
        start = to_local(row["period_start"], zone)
        end = to_local(row["period_end_exclusive"], zone)
        if (start.date().isoformat(), end.date().isoformat()) != (
            demo["period_start"], demo["period_end_exclusive"]
        ):
            continue
        if start.time() != time.min or end.time() != time.min:
            raise ValueError("Обе границы демонстрационного интервала должны быть в локальную полночь")
        if match is not None:
            raise ValueError("В выгрузке несколько строк для демонстрационного интервала")
        match = row

    if match is None:
        raise ValueError("В выгрузке нет январского интервала demo-145 / heat-145")
    if match["data_status"] != "complete":
        raise ValueError("Для первого прогона нужен интервал со статусом complete")
    area = match["office_features"]["heated_area_m2"]
    consumption = match["consumption"]
    if area is None or consumption is None:
        raise ValueError("Выгрузка должна содержать отапливаемую площадь и измеренный расход")
    area, consumption = Decimal(area), Decimal(consumption)
    if not (area.is_finite() and consumption.is_finite()):
        raise ValueError("Площадь и расход должны быть конечными числами")

    return calculate_interval({
        **demo,
        "actual_consumption": consumption,
        "heated_area_m2": area,
        "heat_load_type": "heating_only" if match["heat_load_type"] == "heating" else match["heat_load_type"],
        "measurement_scope": match["measurement_scope"],
        "unit": match["unit"],
        "data_completeness": 1,
        "data_status": match["data_status"],
        "input_version": match["input_version"],
        "calculated_at": datetime.now(timezone.utc).isoformat(),
        "payment_type": None,
    })["analytics"]


def main():
    parser = argparse.ArgumentParser(description="Рассчитать аналитику demo-145 по выгрузке backend")
    parser.add_argument("export", type=Path, help="Файл JSONL из export-ds")
    args = parser.parse_args()
    try:
        with DEMO_INTERVAL.open(encoding="utf-8") as context, args.export.open(encoding="utf-8-sig") as source:
            result = calculate_export(source, json.load(context, parse_float=Decimal))
    except (OSError, KeyError, TypeError, ValueError, InvalidOperation) as error:
        parser.error(str(error))
    sys.stdout.reconfigure(encoding="utf-8")
    print(json.dumps(result, default=lambda value: format(value, "f"), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
