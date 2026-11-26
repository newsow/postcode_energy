import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from hashlib import sha256
from html import unescape
from io import BytesIO
import json
from pathlib import Path
from random import Random
import re
from struct import unpack_from
from time import sleep
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from zipfile import ZipFile


ROOT = Path(__file__).parent
PILOT = ROOT.parent / "pilot"
SEED = 20261126
SNAPSHOT_DATE = "2026-11-26"
REGIONS = {
    "northwest": ("МУРМАНСКАЯ ОБЛАСТЬ", "МУРМАНСК", "Europe/Moscow"),
    "south": ("КРАСНОДАРСКИЙ КРАЙ", "КРАСНОДАР", "Europe/Moscow"),
    "volga": ("ТАТАРСТАН РЕСПУБЛИКА", "КАЗАНЬ", "Europe/Moscow"),
    "western_siberia": ("НОВОСИБИРСКАЯ ОБЛАСТЬ", "НОВОСИБИРСК", "Asia/Novosibirsk"),
    "yakutia": ("САХА (ЯКУТИЯ) РЕСПУБЛИКА", "ЯКУТСК", "Asia/Yakutsk"),
    "primorye": ("ПРИМОРСКИЙ КРАЙ", "ВЛАДИВОСТОК", "Asia/Vladivostok"),
}
WEATHER_URL = "https://archive-api.open-meteo.com/v1/archive"


def get(url):
    request = Request(url, headers={"User-Agent": "postcode-energy-educational-pilot/1.0"})
    with urlopen(request, timeout=20) as response:
        return response.read()


def parse_directory(archive, filename):
    with ZipFile(BytesIO(archive)) as source:
        raw = source.read(filename)
    count, header, width = unpack_from("<IHH", raw, 4)
    offset = 1
    fields = {}
    for pos in range(32, header - 1, 32):
        name = raw[pos:pos + 11].split(b"\0", 1)[0].decode("ascii")
        end = offset + raw[pos + 16]
        fields[name] = slice(offset, end)
        offset = end
    for i in range(count):
        row = raw[header + i * width:header + (i + 1) * width]
        if row[:1] == b"*":
            continue
        summary = {key: row[fields[key]].decode("cp866").strip() for key in ("INDEX", "OPSNAME", "OPSTYPE", "REGION")}
        if summary["OPSTYPE"] == "О":
            yield summary


def clean(value):
    return " ".join(unescape(re.sub(r"<[^>]*>", " ", value)).split())


def read_card(code, group, timezone):
    url = f"https://postcalc.ru/offices/{code}"
    page = get(url).decode("utf-8")
    fields = {}
    for tr in re.findall(r"<tr\b[^>]*>(.*?)</tr>", page, re.I | re.S):
        cells = re.findall(r"<t[dh]\b[^>]*>(.*?)</t[dh]>", tr, re.I | re.S)
        if len(cells) >= 2:
            fields[clean(cells[0])] = clean(cells[1])
    heading = clean(re.search(r"<h1\b[^>]*>(.*?)</h1>", page, re.I | re.S).group(1))
    if f" {code} " not in heading + " " or not fields.get("Тип ОПС", "").startswith("Отделение связи"):
        return None
    schedule = fields.get("Время работы", "")
    if not re.search(r"\d{2}:\d{2}", schedule) or re.search(r"временно закрыт|ликвидирован", schedule, re.I):
        return None
    if not fields.get("Адрес") or not all(fields.get(key) for key in ("Широта", "Долгота")):
        return None
    latitude, longitude = float(fields["Широта"]), float(fields["Долгота"])
    if not latitude or not longitude:
        return None
    return {"office_id": f"pilot-{code}", "postal_code": code, "name": heading.split('"', 1)[-1].strip('"'),
            "region": group, "timezone": timezone, "address": fields["Адрес"], "latitude": latitude,
            "longitude": longitude, "published_work_schedule": schedule, "source_url": url}


def collect(directory, existing, pool):
    rng = Random(SEED)
    outputs = []
    for group, (region, capital, zone) in REGIONS.items():
        by_town = defaultdict(list)
        for row in directory:
            if row["REGION"] == region:
                by_town[re.sub(r"\s+\d+$", "", row["OPSNAME"])].append(row["INDEX"])
        by_code = {code: town for town, codes in by_town.items() for code in codes}
        seed = {row["postal_code"] for row in existing if row["selection_group"] == group}
        towns = sorted(set(by_town) - {capital})
        rng.shuffle(towns)
        capitals = sorted(by_town[capital])
        assert capitals and seed <= by_code.keys(), group
        rng.shuffle(capitals)
        for target, candidates in (
            (8, [code for code in sorted(seed) if by_code[code] == capital] + capitals),
            (12, [code for code in sorted(seed) if by_code[code] != capital]
             + [rng.choice(sorted(by_town[town])) for town in towns]),
        ):
            selected = []
            candidates = list(dict.fromkeys(candidates))
            for start in range(0, len(candidates), 6):
                batch = candidates[start:start + 6]
                jobs = {code: pool.submit(read_card, code, group, zone) for code in batch}
                for code, job in jobs.items():
                    try:
                        card = job.result()
                    except (URLError, TimeoutError, ValueError, AttributeError):
                        continue
                    if card is not None:
                        selected.append({**card, "settlement": by_code[code], "regional_capital": target == 8})
                    if len(selected) == target:
                        break
                if len(selected) == target:
                    break
            if len(selected) != target:
                raise RuntimeError(f"В группе {group} удалось проверить {len(selected)} отделений из {target}")
            outputs.extend(selected)
        print(group, "20 verified office cards", flush=True)
    return outputs


def weather_for(offices):
    zone = offices[0]["timezone"]
    params = {"latitude": ",".join(str(office["latitude"]) for office in offices),
              "longitude": ",".join(str(office["longitude"]) for office in offices), "timezone": zone,
              "start_date": "2024-01-01", "end_date": "2025-12-31", "daily": "temperature_2m_mean", "models": "era5_land"}
    url = WEATHER_URL + "?" + urlencode(params)
    for delay in (1, 3, 0):
        try:
            responses = json.loads(get(url))
            break
        except (URLError, TimeoutError):
            if delay == 0:
                raise
            sleep(delay)
    responses = responses if isinstance(responses, list) else [responses]
    if len(responses) != len(offices):
        raise ValueError("Число погодных ответов не совпадает с числом точек запроса")
    return [summarize_weather(office, response, url) for office, response in zip(offices, responses)]


def summarize_weather(office, response, url):
    begin = date(2024, 1, 1)
    days = response["daily"]["time"]
    temperatures = response["daily"]["temperature_2m_mean"]
    if (response["timezone"] != office["timezone"] or len(temperatures) != 731 or
            abs(response["latitude"] - office["latitude"]) > 0.3 or
            abs(response["longitude"] - office["longitude"]) > 0.3 or
            days != [(begin + timedelta(days=i)).isoformat() for i in range(731)] or
            not all(isinstance(value, (int, float)) for value in temperatures)):
        raise ValueError(f"Неполный погодный ряд: {office['office_id']}")
    values = defaultdict(list)
    for day, value in zip(days, temperatures):
        values[day[:7]].append(value)
    months = [{"month": month, "days": len(group), "mean_temp_c": round(sum(group) / len(group), 4),
               "cdd22": round(sum(max(0, temp - 22) for temp in group), 4),
               "hdd18": round(sum(max(0, 18 - temp) for temp in group), 4)} for month, group in values.items()]
    return {"office_id": office["office_id"], "source_url": url, "timezone": response["timezone"],
            "grid_latitude": response["latitude"], "grid_longitude": response["longitude"], "months": months}


def write_json(name, payload):
    (ROOT / name).write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description="Сбор реестра и погоды расширенного пилота")
    parser.add_argument("--weather-only", action="store_true", help="Использовать уже собранный offices.json")
    args = parser.parse_args()
    pilot_manifest = json.loads((PILOT / "manifest.json").read_text(encoding="utf-8"))
    source = pilot_manifest["official_directory"]
    if args.weather_only:
        offices = json.loads((ROOT / "offices.json").read_text(encoding="utf-8"))
    else:
        archive = get(source["archive_url"])
        if sha256(archive).hexdigest() != source["archive_sha256"]:
            raise ValueError("Контрольная сумма официального архива изменилась")
        directory = list(parse_directory(archive, source["dbf_file"]))
        existing = json.loads((PILOT / "offices.json").read_text(encoding="utf-8"))
        with ThreadPoolExecutor(max_workers=5) as pool:
            offices = collect(directory, existing, pool)
        write_json("offices.json", offices)
    by_zone = defaultdict(list)
    for office in offices:
        by_zone[office["timezone"]].append(office)
    batches = [items[i:i + 6] for items in by_zone.values() for i in range(0, len(items), 6)]
    with ThreadPoolExecutor(max_workers=3) as pool:
        series = [result for batch in pool.map(weather_for, batches) for result in batch]
    if {row["office_id"] for row in series} != {row["office_id"] for row in offices}:
        raise ValueError("Объекты в реестре и погодной выгрузке различаются")
    write_json("weather.json", series)
    write_json("manifest.json", {"snapshot_date": SNAPSHOT_DATE, "office_count": len(offices), "selection_seed": SEED,
                                  "historical_days_checked": len(offices) * 731, "official_directory": source,
                                  "office_cards": "https://postcalc.ru/offices", "weather_model": "ERA5-Land",
                                  "weather_attribution": pilot_manifest["weather"]["attribution"],
                                  "weather_terms": pilot_manifest["weather"]["terms"]})


if __name__ == "__main__":
    main()
