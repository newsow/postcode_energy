import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from itertools import islice
import json
from pathlib import Path
from time import sleep
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from ds.national.registry import DATA, build_registry, read_json, weather_points, write_json


START = date(2024, 1, 1)
END = date(2026, 1, 1)
DATES = [(START + timedelta(days=index)).isoformat() for index in range((END - START).days)]
URL = "https://archive-api.open-meteo.com/v1/archive"
MODEL = "era5_seamless"
NASA_URL = "https://power.larc.nasa.gov/api/temporal/daily/point"
NASA_MODEL = "nasa_power"
DAILY = ("temperature_2m_mean", "shortwave_radiation_sum")


def fetch(points):
    params = {
        "latitude": ",".join(str(row["latitude"]) for row in points),
        "longitude": ",".join(str(row["longitude"]) for row in points),
        "start_date": START.isoformat(), "end_date": (END - timedelta(days=1)).isoformat(),
        "daily": ",".join(DAILY), "timezone": "auto", "models": MODEL,
    }
    url = URL + "?" + urlencode(params)
    request = Request(url, headers={"User-Agent": "postcode-energy-hackathon/1.0"})
    for delay in (2, 5, None):
        try:
            with urlopen(request, timeout=40) as response:
                rows = json.load(response)
            break
        except HTTPError as error:
            if error.code < 500 or delay is None:
                raise
            sleep(delay)
        except (URLError, TimeoutError):
            if delay is None:
                raise
            sleep(delay)
    rows = rows if isinstance(rows, list) else [rows]
    if len(points) != len(rows):
        raise ValueError("Количество погодных рядов отличается от числа запрошенных точек")
    for point, row in zip(points, rows):
        longitude_error = abs((point["longitude"] - row["longitude"] + 180) % 360 - 180)
        if abs(point["latitude"] - row["latitude"]) > 0.6 or longitude_error > 0.9:
            raise ValueError(f"Погодная точка слишком далеко от запрошенной {point['id']}")
        if row["daily"]["time"] != DATES or any(
            len(row["daily"][key]) != len(DATES) or any(value is None for value in row["daily"][key])
            for key in DAILY
        ):
            raise ValueError(f"Неполный погодный ряд {point['id']}")
        yield point["id"], {"point": point, "request_url": url, "response": row, "model": MODEL}


def fetch_nasa(point):
    parameters = ("T2M", "ALLSKY_SFC_SW_DWN")
    params = {"parameters": ",".join(parameters), "community": "SB", "latitude": point["latitude"],
              "longitude": point["longitude"], "start": START.strftime("%Y%m%d"),
              "end": (END - timedelta(days=1)).strftime("%Y%m%d"), "format": "JSON", "time-standard": "UTC"}
    url = NASA_URL + "?" + urlencode(params)
    with urlopen(url, timeout=45) as response:
        source = json.load(response)
    values = source["properties"]["parameter"]
    radiation_unit = source["parameters"][parameters[1]]["units"]
    scale = {"W m-2": 0.0864, "kW-hr/m^2/day": 3.6, "MJ/m^2/day": 1}[radiation_unit]
    if source["parameters"]["T2M"]["units"] != "C":
        raise ValueError("Неожиданная единица температуры NASA POWER")
    temperatures, radiation = [[values[key].get(iso.replace("-", "")) for iso in DATES] for key in parameters]
    if any(value is None or value == -999 for value in temperatures + radiation):
        raise ValueError(f"Неполный погодный ряд NASA POWER {point['id']}")
    row = {"timezone": None, "day_boundary": "UTC", "daily": {
        "time": DATES, "temperature_2m_mean": temperatures,
        "shortwave_radiation_sum": [round(value * scale, 5) for value in radiation],
    }}
    return point["id"], {"point": point, "request_url": url, "response": row, "model": NASA_MODEL}


def monthly_weather(series):
    row = series["response"]
    days = defaultdict(list)
    for iso, temp, radiation in zip(row["daily"]["time"], *(row["daily"][key] for key in DAILY)):
        days[iso[:7]].append((temp, radiation))
    return dict(days)


def attach_weather(offices, points, cache_dir):
    cached = {}
    representative = {}
    for point in sorted(points, key=lambda item: (-item["office_count"], item["id"])):
        path = cache_dir / f"{point['id']}.json"
        if path.exists():
            value = read_json(path)
            if value["point"] != point or value["model"] not in {MODEL, NASA_MODEL}:
                raise ValueError(f"Параметры сохранённой погоды изменились для {point['id']}")
            cached[point["id"]] = (value, monthly_weather(value))
            representative.setdefault(point["region"], point["id"])
    for office in offices:
        point_id = office.get("regional_weather_id")
        if point_id in cached:
            source = "regional_grid_estimate"
        else:
            point_id = representative.get(office["region"])
            source = "regional_representative_estimate" if point_id else "unavailable"
        office["weather_series_id"] = point_id
        office["weather_source"] = f"{cached[point_id][0]['model']}_{source}" if point_id else source
        if point_id and office["timezone"] is None and (zone := cached[point_id][0]["response"]["timezone"]):
            office["timezone"] = zone
            office["timezone_source"] = "regional_weather_estimate"
    return {key: value[1] for key, value in cached.items()}


def main():
    parser = argparse.ArgumentParser(description="Загрузка исторической погоды для региональных точек")
    parser.add_argument("--data", type=Path, default=DATA)
    parser.add_argument("--limit", type=int, help="Максимум новых точек за запуск")
    parser.add_argument("--provider", choices=("open-meteo", "nasa"), default="open-meteo")
    parser.add_argument("--primary-only", action="store_true", help="Только основная точка каждого региона")
    args = parser.parse_args()
    offices, _, _ = build_registry(args.data / "official.zip", args.data / "postcalc.sql.gz")
    points = weather_points(offices)
    primary = {}
    for point in sorted(points, key=lambda item: (-item["office_count"], item["id"])):
        primary.setdefault(point["region"], point["id"])
    points.sort(key=lambda item: (item["id"] != primary[item["region"]], -item["office_count"], item["id"]))
    cache = args.data / "weather"
    cache.mkdir(parents=True, exist_ok=True)
    missing = [point for point in points if not (cache / f"{point['id']}.json").exists()]
    total = len(points)
    done = total - len(missing)
    print(f"Погодных точек уже загружено {done} из {total}", flush=True)
    if args.primary_only:
        missing = [point for point in missing if point["id"] == primary[point["region"]]]
    if args.provider == "nasa":
        with ThreadPoolExecutor(max_workers=3) as pool:
            jobs = {point["id"]: pool.submit(fetch_nasa, point) for point in missing[:args.limit]}
            for point_id, job in jobs.items():
                try:
                    _, value = job.result()
                    write_json(cache / f"{point_id}.json", value)
                    done += 1
                except (URLError, TimeoutError, ValueError, KeyError) as error:
                    print(f"Пропущено {point_id}: {error}", flush=True)
        print(f"Сохранено {done} из {total}", flush=True)
        return
    pending = iter(missing[:args.limit])
    while batch := list(islice(pending, 6)):
        for point_id, value in fetch(batch):
            write_json(cache / f"{point_id}.json", value)
            done += 1
        print(f"Сохранено {done} из {total}", flush=True)


if __name__ == "__main__":
    main()
