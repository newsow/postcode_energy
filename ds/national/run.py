import argparse
from collections import Counter, defaultdict
from contextlib import ExitStack
from gzip import GzipFile, open as gzip_open
from io import TextIOWrapper
from itertools import groupby
import json
from pathlib import Path
from shutil import copyfile
from time import monotonic

from ds.national.analytics import analyze, calibrate, collect_metrics, fit, summarize_metrics
from ds.national.anomaly_evaluation import Evaluation
from ds.national.consumption_history import ConsumptionHistory
from ds.national.hypotheses import RULESET, detect
from ds.national.registry import DATA, GEONAMES_URL, ROOT, build_registry, estimate_timezones, file_sha, read_json, weather_points, write_json
from ds.national.simulate import SEED, simulate_office
from ds.national.weather import attach_weather


def gzip_writer(stack, path):
    stream = stack.enter_context(path.open("wb"))
    compressed = stack.enter_context(GzipFile(filename="", mode="wb", fileobj=stream, compresslevel=1, mtime=0))
    return stack.enter_context(TextIOWrapper(compressed, encoding="utf-8", newline="\n"))


def json_line(stream, value):
    stream.write(json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n")


def rows(path):
    with gzip_open(path, "rt", encoding="utf-8") as stream:
        for line in stream:
            yield json.loads(line)


def evaluation_pairs(pairs):
    for _, office in groupby(pairs, key=lambda pair: pair[0]["office_id"]):
        office = list(office)
        daily = [row["features"] for row, _ in office if row["period_start"] < "2025"]
        days = sum(month["days"] for month in daily)
        annual_hdd = 365 * sum(month["heating_degree_days"] for month in daily) / days if days >= 330 else None
        climate = ("unknown" if annual_hdd is None else "mild" if annual_hdd < 3000
                   else "severe" if annual_hdd >= 5500 else "moderate")
        for row, truth in office:
            yield row, truth, climate


def build(data, output, seed, pilot_only):
    offices, exclusions, summary = build_registry(data / "official.zip", data / "postcalc.sql.gz")
    points = weather_points(offices)
    if pilot_only:
        offices = [office for office in offices if office["office_id"].startswith("pilot-")]
    weather = attach_weather(offices, points, data / "weather")
    geonames = data / "cities500.zip"
    estimate_timezones(offices, points, geonames)
    coverage = Counter()
    timezone_coverage = Counter()
    for office in offices:
        coverage[office["weather_source"]] += 1
        if office["timezone"] is None:
            office["timezone"] = "UTC"
            office["timezone_source"] = "synthetic_demo_default"
        timezone_coverage[office["timezone_source"]] += 1
    summary.update(weather_points=len(points), cached_weather_points=len(weather), weather_coverage=dict(coverage),
                   generated_offices=len(offices), pilot_only=pilot_only,
                   seed=seed, first_month="2024-01", last_month="2025-12",
                   weather_attribution=["Open-Meteo.com, ERA5 and ERA5-Land (ECMWF/Copernicus)", "NASA POWER"],
                   timezone_coverage=dict(timezone_coverage), geonames_source=GEONAMES_URL if geonames.exists() else None,
                   geonames_sha256=file_sha(geonames) if geonames.exists() else None)
    print(f"Реестр: {summary['office_count']} ОПС. Генерация: {len(offices)}. Погода: {dict(coverage)}", flush=True)
    write_json(output / "weather_points.json", points)
    with ExitStack() as stack:
        files = {name: gzip_writer(stack, output / f"{name}.jsonl.gz") for name in (
            "offices", "excluded", "profiles", "readings", "observations", "validation_truth", "events"
        )}
        for record in exclusions:
            json_line(files["excluded"], record)
        for index, office in enumerate(sorted(offices, key=lambda row: row["office_id"]), start=1):
            json_line(files["offices"], office)
            profile, initial, months = simulate_office(office, weather.get(office["weather_series_id"], {}), seed)
            json_line(files["profiles"], profile)
            for reading in initial:
                json_line(files["readings"], reading)
            for observation, truth, readings, events in months:
                json_line(files["observations"], observation)
                json_line(files["validation_truth"], truth)
                for reading in readings:
                    json_line(files["readings"], reading)
                for event in events:
                    json_line(files["events"], event)
            if index % 5000 == 0:
                print(f"Сгенерировано {index} из {len(offices)} отделений", flush=True)
    return summary


def migrate_v1(source, output):
    report = read_json(source / "report.json")
    if report["status"] != "complete" or read_json(source / "model.json")["version"] != "national-ds-v1":
        raise ValueError("Нужна завершённая выгрузка national-ds-v1")
    print("Переносим показания и очищаем профили и признаки v1", flush=True)
    for name in ("offices.jsonl.gz", "excluded.jsonl.gz", "readings.jsonl.gz",
                 "validation_truth.jsonl.gz", "events.jsonl.gz", "weather_points.json"):
        copyfile(source / name, output / name)
    with ExitStack() as stack:
        profiles = gzip_writer(stack, output / "profiles.jsonl.gz")
        for profile in rows(source / "profiles.jsonl.gz"):
            profile.pop("equipment_kw", None)
            profile.pop("standby_kw", None)
            json_line(profiles, profile)
        observations = gzip_writer(stack, output / "observations.jsonl.gz")

        def clean_observations():
            for row in rows(source / "observations.jsonl.gz"):
                row["features"].pop("equipment_kw", None)
                row["features"].pop("standby_kw", None)
                for observation in row["observations"].values():
                    evidence = observation["evidence"]
                    observation["evidence"] = {key: evidence[key] for key in ("maintenance_log_event",) if key in evidence}
                json_line(observations, row)
                yield row

        model = fit(clean_observations())
    return report | {"source_dataset_version": "national-ds-v1"}, model


def analyze_output(output, model=None, *, source=None):
    dataset = source if source is not None else output
    observed = dataset / "observations.jsonl.gz"
    if source is not None and model is None:
        model = read_json(source / "model.json")
    elif source is None:
        print("Подбираем коэффициенты и диапазоны на обучении и валидации", flush=True)
        if model is None:
            model = fit(rows(observed))
        model["bounds"] = calibrate(rows(observed), model)
    write_json(output / "model.json", model)
    scores = defaultdict(Counter)
    outcomes = defaultdict(Counter)
    hypotheses = defaultdict(Counter)
    evaluation = Evaluation() if "anomaly_policy" in model else None
    uses_history = evaluation and any(policy.get("use_history") for policy in model["anomaly_policy"].values())
    with ExitStack() as stack:
        stream = gzip_writer(stack, output / "analytics.jsonl.gz")
        cases = gzip_writer(stack, output / "pilot_cases.jsonl.gz")
        profiles = rows(dataset / "profiles.jsonl.gz")
        stack.callback(profiles.close)
        profile, last_row, last_results, history = None, None, {}, None
        count = 0
        pairs = zip(rows(observed), rows(dataset / "validation_truth.jsonl.gz"), strict=True)
        records = evaluation_pairs(pairs) if evaluation else ((row, truth, None) for row, truth in pairs)
        for row, truth, climate in records:
            if (row["office_id"], row["period_start"]) != (truth["office_id"], truth["period_start"]):
                raise ValueError("Нарушен порядок записей разметки")
            same_office = last_row is not None and last_row["office_id"] == row["office_id"]
            consecutive = same_office and last_row["period_end_exclusive"] == row["period_start"]
            if not same_office:
                history = ConsumptionHistory(model["settings"]["history"]) if uses_history else None
                profile = next(profiles, None)
                if profile is None or profile["office_id"] != row["office_id"]:
                    raise ValueError("Нарушен порядок профилей и наблюдений")
            if same_office and last_row["period_start"] >= row["period_start"] and evaluation:
                raise ValueError("Для повторяемости нужен хронологический порядок наблюдений отделения")
            results = analyze(row, model, last_results if consecutive else None, history)
            if evaluation:
                evaluation.record(row, truth, results, model, climate)
            else:
                collect_metrics(scores, row, truth, results, model)
            for resource, result in results.items():
                outcomes[resource][result["reason"] or result["status"]] += 1
                previous = None
                if consecutive and resource in last_results:
                    previous_status = last_results[resource]["status"]
                    if evaluation and previous_status == "above_expected_range" and not last_results[resource]["significant_excess"]:
                        previous_status = "minor_excess"
                    previous = {"month": last_row["period_start"], "status": previous_status,
                                "event": last_row["observations"][resource]["evidence"].get("maintenance_log_event"),
                                "usage_indicators": last_results[resource].get("usage_indicators", {})}
                if evaluation and result.get("diagnostic_category") and result["operational_status"] == "ACTION_REQUIRED":
                    result["hypotheses"] = [{
                        "type": "off_season_heat_usage", "status": "pending",
                        "description": "Нетипичное потребление тепловой энергии вне отопительного периода",
                        "evidence": [f"Погодная потребность в отоплении мала. Факт {result['actual']} Гкал при верхней границе {result['upper']} Гкал."],
                        "recommended_action": result["hypothesis"]["action"],
                    }]
                elif not evaluation or result.get("operational_status") in {"ACTION_REQUIRED", "DATA_QUALITY_ISSUE"}:
                    result["hypotheses"] = detect(row, resource, result, previous, profile)
                else:
                    result["hypotheses"] = []
                for finding in result["hypotheses"]:
                    hypotheses[resource][finding["type"]] += 1
            record = {key: row[key] for key in ("office_id", "region", "period_start", "period_end_exclusive",
                                               "timezone", "weather_source")}
            record.update(resources=results, model_version=f"{model['version']}-{RULESET}")
            json_line(stream, record)
            if row["office_id"] in {"pilot-183038", "pilot-184635", "pilot-422540", "pilot-678380", "pilot-354000"}:
                json_line(cases, record)
            count += 1
            last_row, last_results = row, results
            if evaluation and count % 100000 == 0:
                print(f"Пересчитано {count} отделение-месяцев", flush=True)
    if evaluation:
        write_json(output / "anomaly_evaluation.json", evaluation.report())
    return {"office_months": count, "resource_months": count * 3, "outcomes": outcomes,
            "hypotheses": hypotheses, "hypotheses_version": RULESET, "test_metrics": summarize_metrics(scores)}


def main():
    parser = argparse.ArgumentParser(description="Общесетевая аналитика для демонстрационных данных")
    parser.add_argument("--data", type=Path, default=DATA)
    parser.add_argument("--output", type=Path, default=ROOT / "output/v2")
    parser.add_argument("--seed", type=int, default=SEED)
    parser.add_argument("--pilot-only", action="store_true")
    sources = parser.add_mutually_exclusive_group()
    sources.add_argument("--migrate-v1", type=Path, help="Повторно использовать наблюдения и показания завершённого v1")
    sources.add_argument("--diagnose-v2", type=Path, help="Выпустить гипотезы по готовому набору и модели v2")
    sources.add_argument("--reanalyze-v2", type=Path, help="Пересчитать готовый набор v2 с утверждённой моделью v3")
    parser.add_argument("--anomaly-model", type=Path, help="Замороженная модель v3 для --reanalyze-v2")
    args = parser.parse_args()
    started = monotonic()
    if dataset := args.migrate_v1 or args.diagnose_v2 or args.reanalyze_v2:
        source = dataset.resolve()
        target = args.output.resolve()
        if target == source or target in source.parents:
            parser.error("Укажите отдельный каталог для результата")
        if args.pilot_only or args.seed != SEED:
            parser.error("Используется состав отделений и seed исходной выгрузки")
    if (source_v2 := args.diagnose_v2 or args.reanalyze_v2) and (
        read_json(source_v2 / "report.json")["status"] != "complete"
        or read_json(source_v2 / "model.json")["version"] != "national-ds-v2"
    ):
        parser.error("Нужна завершённая выгрузка national-ds-v2")
    if bool(args.reanalyze_v2) != bool(args.anomaly_model):
        parser.error("Укажите --reanalyze-v2 вместе с --anomaly-model")
    if args.reanalyze_v2 and args.output.exists() and any(args.output.iterdir()):
        parser.error("Укажите новый или пустой каталог для результата v3")
    if (args.output / "diagnostic_samples.jsonl.gz").exists():
        parser.error("Укажите отдельный каталог для v2 без диагностических рядов v1")
    args.output.mkdir(parents=True, exist_ok=True)
    report_path = args.output / "report.json"
    write_json(report_path, {"status": "running"})
    model = None
    if args.reanalyze_v2:
        model = read_json(args.anomaly_model)
        if model["version"] != "national-ds-v3" or "anomaly_policy" not in model:
            parser.error("Ожидается замороженная модель national-ds-v3")
        report = read_json(args.reanalyze_v2 / "report.json") | {"source_dataset": str(args.reanalyze_v2)}
        for name in ("offices", "excluded", "profiles", "observations", "readings", "validation_truth", "events"):
            copyfile(args.reanalyze_v2 / f"{name}.jsonl.gz", args.output / f"{name}.jsonl.gz")
        copyfile(args.reanalyze_v2 / "weather_points.json", args.output / "weather_points.json")
    elif args.diagnose_v2:
        report = {"source_dataset": str(args.diagnose_v2), "source_dataset_version": "national-ds-v2"}
    elif args.migrate_v1:
        report, model = migrate_v1(args.migrate_v1, args.output)
    else:
        report = build(args.data, args.output, args.seed, args.pilot_only)
    report.update(analyze_output(args.output, model, source=source_v2),
                  status="complete", dataset_version="national-ds-v2")
    if args.reanalyze_v2:
        report["analytics_version"] = model["version"]
        report["evaluation_file"] = "anomaly_evaluation.json"
        report.pop("test_metrics")
    write_json(report_path, report)
    print(f"{report['office_months']} отделение-месяцев, {report['resource_months']} ресурсо-месяцев "
          f"за {monotonic() - started:.1f} сек. Отчёт {report_path}", flush=True)


if __name__ == "__main__":
    main()
