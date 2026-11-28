from collections import Counter, defaultdict
from functools import lru_cache
from gzip import open as gzip_open
from hashlib import sha256
from io import TextIOWrapper
import json
from math import cos, radians
from pathlib import Path
import re
from statistics import median
from struct import unpack_from
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parent
DS = ROOT.parent
DATA = ROOT / "data"
OFFICIAL_URL = "https://www.pochta.ru/assets/P_Indx_7647760d12.zip"
OFFICIAL_SHA = "e52972dc2d56fa37b86727f64438ef6ce7a533e4f31ed015b4675a8023199139"
POSTCALC_URL = "https://postcalc.ru/download/postcalc_mini_ops.sql.gz"
GEONAMES_URL = "https://download.geonames.org/export/dump/cities500.zip"
POSTCALC_ROW = re.compile(
    r"\(\d+,'(\d{6})','((?:[^'\\]|\\.)*)','(?:[^'\\]|\\.)*',"
    r"(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),'((?:[^'\\]|\\.)*)','(?:[^'\\]|\\.)*'\)"
)


def file_sha(path):
    with path.open("rb") as stream:
        return sha256(stream.read()).hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, value):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def official_rows(path):
    if file_sha(path) != OFFICIAL_SHA:
        raise ValueError("Контрольная сумма архива не соответствует срезу PIndx21")
    with ZipFile(path) as archive:
        data = archive.read("PIndx21.dbf")
    count, header, width = unpack_from("<IHH", data, 4)
    fields = {}
    offset = 1
    for position in range(32, header - 1, 32):
        name = data[position:position + 11].split(b"\0", 1)[0].decode("ascii")
        end = offset + data[position + 16]
        fields[name] = slice(offset, end)
        offset = end
    if offset != width or len(data) < header + count * width:
        raise ValueError("Повреждённая структура DBF")
    rows = []
    indexes = set()
    for index in range(count):
        row = data[header + index * width:header + (index + 1) * width]
        values = {key: row[field].decode("cp866").strip() for key, field in fields.items()}
        postal_code = values["INDEX"]
        if not re.fullmatch(r"\d{6}", postal_code) or postal_code in indexes:
            raise ValueError(f"Некорректный или повторный индекс {postal_code!r}")
        indexes.add(postal_code)
        rows.append((row[0:1] == b"*", values))
    return rows


def mysql_text(value):
    return re.sub(r"\\(.)", lambda match: match[1], value)


def normalized(value):
    return "".join(character for character in value.casefold().replace("ё", "е") if character.isalnum())


def postcalc_locations(path):
    if not path.exists():
        return {}
    result = {}
    with gzip_open(path, "rt", encoding="utf-8") as stream:
        for line in stream:
            if not line.startswith("INSERT INTO `postcalc_mini_ops` VALUES "):
                continue
            for match in POSTCALC_ROW.finditer(line):
                code, name, latitude, longitude, address = match.groups()
                latitude, longitude = float(latitude), float(longitude)
                point_valid = 35 < latitude < 83 and -180 <= longitude <= 180 and longitude != 0
                result[code] = {
                    "name": mysql_text(name), "address": mysql_text(address).strip() or None,
                    "latitude": latitude if point_valid else None,
                    "longitude": longitude if point_valid else None,
                }
    if not result:
        raise ValueError("Дамп Postcalc не содержит распознанных строк")
    return result


def build_registry(official_path, postcalc_path):
    official = official_rows(official_path)
    enrichment = postcalc_locations(postcalc_path)
    pilot = {row["postal_code"]: row for row in read_json(DS / "expanded/offices.json")}
    offices, exclusions = [], []
    counters = defaultdict(Counter)
    for deleted, row in official:
        code, name, kind = row["INDEX"], row["OPSNAME"], row["OPSTYPE"]
        region = row["AUTONOM"] or row["REGION"] or None
        counters[region]["source_rows"] += 1
        if deleted or kind != "О":
            reason = "dbf_deleted" if deleted else "outside_stationary_office_type"
            exclusions.append({"postal_code": code, "region": region, "office_type": kind, "reason": reason})
            counters[region]["excluded"] += 1
            continue
        if code in pilot:
            location, location_source = pilot[code], "pilot_postcalc_card"
        elif code in enrichment and normalized(enrichment[code]["name"]) == normalized(name):
            location, location_source = enrichment[code], "postcalc_bulk_2024"
        else:
            location, location_source = {}, None
        address = location.get("address")
        latitude = location.get("latitude")
        longitude = location.get("longitude")
        offices.append({
            "office_id": pilot[code]["office_id"] if code in pilot else f"ops-{code}",
            "postal_code": code, "name": name, "region": region, "office_type": kind,
            "parent_postal_code": row["OPSSUBM"] or None, "district": row["AREA"] or None,
            "settlement": row["CITY_1"] or row["CITY"] or None,
            "directory_record_date": row["ACTDATE"] or None, "operating_status": "unknown",
            "address": address, "latitude": latitude, "longitude": longitude,
            "location_source": location_source if address or latitude is not None else None,
            "timezone": location.get("timezone"), "timezone_source": location_source if location.get("timezone") else None,
        })
        counters[region]["included"] += 1
        counters[region]["with_address"] += bool(address)
        counters[region]["with_coordinates"] += latitude is not None
    report = {
        "directory_version": "PIndx21", "directory_date": "2026-11-16",
        "official_source": OFFICIAL_URL, "official_sha256": OFFICIAL_SHA,
        "enrichment_source": POSTCALC_URL if enrichment else None,
        "enrichment_sha256": file_sha(postcalc_path) if enrichment else None,
        "source_count": len(official), "office_count": len(offices), "excluded_count": len(exclusions),
        "source_types": dict(Counter(row["OPSTYPE"] for _, row in official).most_common()),
        "pilot_matched": sum(row["postal_code"] in pilot for row in offices),
        "pilot_missing": sorted(pilot.keys() - {row["postal_code"] for row in offices}),
        "coverage_by_region": dict(sorted(counters.items(), key=lambda item: item[0] or "")),
    }
    return offices, exclusions, report


def weather_points(offices):
    groups = defaultdict(list)
    for office in offices:
        if office["latitude"] is None:
            continue
        latitude, longitude = office["latitude"], office["longitude"]
        key = (office["region"], int(latitude // 7), int(((longitude + 360) % 360) // 18))
        groups[key].append(office)
    points = {}
    for key, candidates in sorted(groups.items()):
        lat_center = median(row["latitude"] for row in candidates)
        lons = [(row["longitude"] + 360) % 360 for row in candidates]
        lon_center = median(lons)
        longitude_weight = cos(radians(lat_center))
        typical = min(candidates, key=lambda row: (
            (row["latitude"] - lat_center) ** 2
            + (((row["longitude"] + 360) % 360 - lon_center) * longitude_weight) ** 2,
            row["postal_code"],
        ))
        point_id = f"region-weather-{typical['postal_code']}"
        points[key] = {"id": point_id, "latitude": typical["latitude"], "longitude": typical["longitude"],
                       "region": typical["region"], "office_count": len(candidates)}
        for office in candidates:
            office["regional_weather_id"] = point_id
    return list(points.values())


def estimate_timezones(offices, points, path):
    if not path.exists():
        return
    places = defaultdict(list)
    with ZipFile(path) as archive, archive.open("cities500.txt") as raw:
        for line in TextIOWrapper(raw, encoding="utf-8"):
            fields = line.rstrip("\n").split("\t")
            latitude, longitude = float(fields[4]), float(fields[5]) % 360
            zone = fields[17]
            if latitude >= 34 and (zone.startswith("Asia/") or zone.startswith("Europe/")):
                places[int(latitude), int(longitude)].append((latitude, longitude, zone))

    lat_offsets = (0, -1, 1, -2, 2)
    lon_offsets = tuple(sorted(range(-7, 8), key=abs))

    @lru_cache(maxsize=45000)
    def nearest(latitude, longitude):
        longitude %= 360
        weight = cos(radians(latitude))
        search_lat, search_lon = int(latitude), int(longitude)
        best_distance = 1.4 ** 2
        selected = None
        for lat_offset in lat_offsets:
            lat = search_lat + lat_offset
            min_latitude_delta = max(0, lat - latitude, latitude - lat - 1)
            if min_latitude_delta ** 2 >= best_distance:
                continue
            for lon_offset in lon_offsets:
                lon = search_lon + lon_offset
                min_longitude_delta = max(0, lon - longitude, longitude - lon - 1) * weight
                if min_latitude_delta ** 2 + min_longitude_delta ** 2 >= best_distance:
                    continue
                for candidate_lat, candidate_lon, zone in places.get((lat, lon % 360), ()):
                    delta_lon = (candidate_lon - longitude + 180) % 360 - 180
                    distance = (candidate_lat - latitude) ** 2 + (delta_lon * weight) ** 2
                    if distance < best_distance:
                        best_distance, selected = distance, zone
        return selected

    zones = {point["id"]: nearest(point["latitude"], point["longitude"]) for point in points}
    for office in offices:
        if office["timezone_source"] == "pilot_postcalc_card":
            continue
        zone = nearest(office["latitude"], office["longitude"]) if office["latitude"] is not None else None
        if zone:
            office["timezone"], office["timezone_source"] = zone, "geonames_nearest_settlement_estimate"
        elif office["timezone"] is None and (zone := zones.get(office["weather_series_id"])):
            office["timezone"], office["timezone_source"] = zone, "geonames_regional_estimate"
