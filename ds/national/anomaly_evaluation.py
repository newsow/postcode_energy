"""Парное сравнение v2 и v3 на замороженных тестовых выборках."""

from collections import Counter, defaultdict
from math import sqrt

from ds.national.analytics import expected
from ds.national.intervals import FLOOR, experiment_split, season

VARIANTS = ("v2", "statistical", "significant", "action")


def ratio(a, b):
    return a / b if b else None


def summarize(score):
    tp, fp, fn, tn = (score[key] for key in ("tp", "fp", "fn", "tn"))
    return dict(score) | {
        "precision": ratio(tp, tp + fp), "recall": ratio(tp, tp + fn),
        "f1": ratio(2 * tp, 2 * tp + fp + fn), "f0_5": ratio(5 * tp, 5 * tp + 4 * fp + fn),
        "false_positive_rate": ratio(fp, fp + tn),
        "alerts_per_1000_office_months": ratio(1000 * (tp + fp), score["office_months"]),
        "normal_coverage": ratio(score["normal_inside"], score["normal"]),
        "mae": ratio(score["absolute_error"], score["compared"]),
        "rmse": sqrt(score["squared_error"] / score["compared"]) if score["compared"] else None,
        "detected_excess_share": ratio(score["detected_excess"], score["true_excess"]),
    }


def pr_curve(records):
    positives = sum(records.values())
    if not positives:
        return {"average_precision": None, "points": []}
    tp = total = 0
    average_precision = 0.0
    points = []
    last_percent = -1
    for level, count in sorted(records.items(), reverse=True):
        total += level[1]
        tp += count
        recall = tp / positives
        precision = tp / total
        average_precision += count * precision / positives
        if int(100 * recall) > last_percent:
            points.append([recall, precision])
            last_percent = int(100 * recall)
    return {"average_precision": average_precision, "points": points}


class Evaluation:
    def __init__(self):
        self.scores = defaultdict(Counter)
        self.continuous = defaultdict(Counter)
        self.monthly = defaultdict(Counter)
        self.examples = defaultdict(list)
        self.pr_floor = {"heat": .01, "electricity": 1, "water": .01}

    def record(self, row, truth, results, model, climate):
        split = experiment_split(row)
        test = split in {"new_offices", "later_months"}
        area = row["features"]["area_m2"]
        size = "small" if area < 100 else "large" if area >= 220 else "medium"
        weather = season(row["features"], model["settings"])
        for resource, result in results.items():
            month = row["period_start"][:7]
            monthly = self.monthly[month, resource]
            monthly["office_months"] += 1
            stratification = ("all", "size=" + size, "climate=" + climate)
            if test:
                for stratum in stratification:
                    for variant in VARIANTS:
                        self.scores[split, resource, stratum, variant]["office_months"] += 1
            if result["expected"] is None:
                continue
            monthly["compared"] += 1
            prediction, actual = result["expected"], result["actual"]
            delta = actual - prediction
            old_prediction = expected(row, resource, model)
            scale = max(FLOOR[resource], old_prediction)
            old = model["bounds"][resource]
            upper_v2 = old_prediction + old["upper"] * scale
            lower_v2 = max(0, old_prediction + old["lower"] * scale)
            alerts = (actual > upper_v2, result["statistical_anomaly"], result["significant_excess"],
                      result["operational_status"] == "ACTION_REQUIRED")
            label = truth["resources"][resource]
            event = label["physical_excess"]
            for variant, emitted in zip(VARIANTS, alerts):
                monthly[variant] += emitted
                monthly[variant + "_false_positive"] += emitted and not event
            monthly[result["operational_status"]] += 1
            if resource == "heat" and weather == "off":
                monthly["off_season_actions"] += alerts[-1]
                monthly["off_season_actions_below_minimum"] += (
                    alerts[-1] and delta < model["anomaly_policy"][resource]["off_season_absolute"]
                )
            if not test:
                continue
            excess = max(0, label["simulated_consumption"] - label["baseline_simulated"]) if event else 0
            for i, (variant, emitted) in enumerate(zip(VARIANTS, alerts)):
                lower, upper = (lower_v2, upper_v2) if i == 0 else (result["lower"], result["upper"])
                error = actual - round(old_prediction, 6) if i == 0 else delta
                outcome = "tp" if emitted and event else "fp" if emitted else "fn" if event else "tn"
                for stratum in stratification:
                    score = self.scores[split, resource, stratum, variant]
                    score[outcome] += 1
                    score["compared"] += 1
                    score["absolute_error"] += abs(error)
                    score["squared_error"] += error ** 2
                    score["true_excess"] += excess
                    score["detected_excess"] += excess if emitted else 0
                    if label["case"] == "normal":
                        score["normal"] += 1
                        score["normal_inside"] += lower <= actual <= upper
                if variant == "action" and outcome != "tn":
                    examples = self.examples[split, resource, outcome]
                    if len(examples) < 3:
                        examples.append({"office_id": row["office_id"], "month": month, "case": label["case"],
                                         "actual": actual, "expected": prediction, "upper": upper,
                                         "status": result["operational_status"], "true_excess": excess})
            scores = ((actual - old_prediction) / scale, delta / max(result["upper"] - prediction, self.pr_floor[resource]))
            for method, value in zip(VARIANTS, scores):
                quantized = round(value, 5)
                values = self.continuous[split, resource, method]
                values[quantized, False] += 1
                values[quantized, True] += event

    def report(self):
        curves = {}
        for key, pairs in self.continuous.items():
            records = {(score, count): pairs[score, True] for (score, kind), count in pairs.items() if not kind}
            curves["/".join(key)] = pr_curve(records)
        metrics = {"/".join(key): summarize(value) for key, value in sorted(self.scores.items())}
        return {"metrics": metrics, "pr_curves": curves,
                "monthly": {"/".join(key): value for key, value in sorted(self.monthly.items())},
                "examples": {"/".join(key): value for key, value in sorted(self.examples.items())}}
