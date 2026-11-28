"""Подбор интервалов и рабочих порогов v3. NumPy используется только в эксперименте."""

import argparse
from collections import defaultdict
from itertools import product
from pathlib import Path

import numpy as np

from ds.national.analytics import FLOOR, comparison_reason, expected
from ds.national.consumption_history import ConsumptionHistory
from ds.national.intervals import METHODS, calibrate_samples, experiment_split, interval, season
from ds.national.registry import read_json, write_json
from ds.national.run import rows
from ds.national.simulate import RESOURCES

VERSION = "national-ds-v3"


def samples(source, model, settings, use_history=False):
    calibration = []
    validation = defaultdict(list)
    history = None
    previous_office = None
    for row, truth in zip(rows(source / "observations.jsonl.gz"), rows(source / "validation_truth.jsonl.gz"), strict=True):
        part = experiment_split(row)
        if part not in {"calibration", "validation"} and not (use_history and part == "training"):
            continue
        office, start = row["office_id"], row["period_start"]
        if use_history and office != previous_office:
            history = ConsumptionHistory(settings["history"])
            previous_office = office
        if (office, start) != (truth["office_id"], truth["period_start"]):
            raise ValueError("Наблюдения и разметка рассинхронизированы")
        weather = season(row["features"], settings)
        for resource, observation in row["observations"].items():
            if comparison_reason(row, resource, observation) is not None:
                continue
            original = expected(row, resource, model)
            actual = observation["actual"]
            prediction = history.forecast(resource, start, original, actual, weather, observation.get("meter_resolution")) if history else original
            if part == "calibration":
                calibration.append((resource, prediction, actual, weather))
            elif part == "validation":
                label = truth["resources"][resource]
                validation[resource].append((prediction, actual, weather, label["physical_excess"],
                                             label["case"] == "normal", office, start, row["period_end_exclusive"], original))
    return calibration, validation


def measures(alert, target):
    tp = int(np.count_nonzero(alert & target))
    fp = int(np.count_nonzero(alert & ~target))
    fn = int(np.count_nonzero(target)) - tp
    return {"tp": tp, "fp": fp, "fn": fn, "precision": tp / (tp + fp) if tp + fp else 0,
            "recall": tp / (tp + fn) if tp + fn else 0,
            "f0_5": 5 * tp / (5 * tp + 4 * fp + fn) if tp + fp + fn else 0}


def rank(metrics, baseline, recall_loss):
    recall_ok = metrics["recall"] >= baseline["recall"] - recall_loss
    all_targets = recall_ok and metrics["precision"] >= .5 and metrics["fp"] <= baseline["fp"] / 2
    return all_targets, recall_ok, metrics["f0_5"], metrics["recall"], -metrics["fp"]


def select(model, calibration, validation, settings, statistical_targets=False):
    alphas = settings["tail_probabilities"]
    intervals = {method: calibrate_samples(calibration, method, alphas, settings) for method in METHODS}
    policy = {}
    report = {}
    for resource in RESOURCES:
        records = validation[resource]
        prediction, actual, weather, labels, normals, office, start, end, original = zip(*records)
        prediction, actual = np.array(prediction), np.array(actual)
        original = np.array(original)
        target, normal = np.array(labels), np.array(normals)
        delta = actual - prediction
        adjacent = np.array([False] + [office[i] == office[i - 1] and start[i] == end[i - 1]
                                      for i in range(1, len(office))])
        baseline_upper = original + model["bounds"][resource]["upper"] * np.maximum(original, FLOOR[resource])
        baseline = measures(actual > baseline_upper, target)
        baseline["n"] = len(records)
        def preference(entry):
            significance = rank(entry["significant"], baseline, settings["max_recall_loss"])
            raw = rank(entry["raw"], baseline, settings["max_recall_loss"])
            return (raw[0], *significance, raw[2]) if statistical_targets else significance

        grid = settings["resources"][resource]
        off_absolute = grid.get("off_season_absolute", 0)
        off = np.array(weather) == "off"
        relative_scale = np.where(prediction >= FLOOR[resource], prediction, 0)
        methods = {}
        candidates = []
        for method, by_alpha in intervals.items():
            for alpha, by_resource in by_alpha.items():
                bands = by_resource[resource]
                limits = np.array([interval(resource, pred, clima, method, bands, settings)
                                   for pred, clima in zip(prediction, weather)])
                lower, upper = limits.T
                raw = actual > upper
                coverage = float(np.mean(((actual >= lower) & (actual <= upper))[normal]))
                raw_metrics = measures(raw, target) | {"normal_coverage": coverage}
                for absolute, relative in product(grid["absolute"], grid["relative"]):
                    minimum = np.maximum(np.where(off, max(absolute, off_absolute), absolute), relative_scale * relative)
                    significant = raw & (delta >= minimum)
                    metrics = measures(significant, target)
                    candidates.append({"method": method, "alpha": alpha, "absolute": absolute, "relative": relative,
                                       "raw": raw_metrics, "significant": metrics})
            methods[method] = max((entry for entry in candidates if entry["method"] == method),
                                  key=preference)
        best = max(methods.values(), key=preference)
        method, alpha = best["method"], best["alpha"]
        bands = intervals[method][alpha][resource]
        upper = np.array([interval(resource, pred, clima, method, bands, settings)[1]
                          for pred, clima in zip(prediction, weather)])
        minimum = np.maximum(np.where(off, max(best["absolute"], off_absolute), best["absolute"]),
                             relative_scale * best["relative"])
        significant = (actual > upper) & (delta >= minimum)
        streak = significant
        actions = []
        for months in range(2, max(settings["repeat_months"]) + 1):
            streak = significant & adjacent & np.r_[False, streak[:-1]]
            if months not in settings["repeat_months"]:
                continue
            for factor in settings["action_factors"]:
                large = delta >= factor * np.maximum(minimum, upper - prediction)
                metrics = measures(significant & (large | streak), target)
                actions.append({"repeat_months": months, "action_factor": factor, "metrics": metrics})
        action = max(actions, key=lambda entry: rank(entry["metrics"], baseline, settings["max_recall_loss"]))
        policy[resource] = {key: best[key] for key in ("method", "alpha", "absolute", "relative")} | {
            "bands": bands, "off_season_absolute": off_absolute, "action_cost_rub": None,
            "repeat_months": action["repeat_months"], "action_factor": action["action_factor"],
        }
        report[resource] = {"baseline": baseline, "methods": methods, "selected": best,
                            "actions": actions, "selected_action": action, "grid": candidates,
                            "mae": float(np.mean(np.abs(delta))), "baseline_mae": float(np.mean(np.abs(actual - original)))}
    return policy, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--settings", type=Path, default=Path(__file__).with_name("anomaly_search.json"))
    parser.add_argument("--history", action="store_true", help="Оценить поправку по истории на валидации")
    parser.add_argument("--statistical-targets", action="store_true", help="Учитывать цели также для выхода за интервал")
    args = parser.parse_args()
    if args.source.resolve() == args.output.resolve():
        parser.error("Укажите отдельный каталог для эксперимента")
    settings = read_json(args.settings)
    model = read_json(args.source / "model.json")
    if model["version"] != "national-ds-v2":
        parser.error("Ожидается воспроизведённая исходная модель v2")
    print("Читаем независимые выборки калибровки и подбора", flush=True)
    calibration, validation = samples(args.source, model, settings, args.history)
    print("Сравниваем методы и подбираем пороги", flush=True)
    policy, report = select(model, calibration, validation, settings, args.statistical_targets)
    for resource in policy:
        policy[resource]["use_history"] = args.history
    args.output.mkdir(parents=True, exist_ok=True)
    write_json(args.output / "candidate_model.json", model | {
        "version": VERSION, "anomaly_policy": policy, "settings": settings,
        "selection": {"statistical_targets": args.statistical_targets},
    })
    write_json(args.output / "validation.json", report)


if __name__ == "__main__":
    main()
