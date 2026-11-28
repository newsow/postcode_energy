"""Диагностика остатков и влияния синтетических событий на v2."""

import argparse
from collections import Counter, defaultdict
from pathlib import Path

from ds.national.analytics import FLOOR, comparison_reason, expected, fit, partition_for
from ds.national.intervals import group, season
from ds.national.registry import read_json, write_json
from ds.national.run import rows


def audit(source, settings):
    model = read_json(source / "model.json")
    residuals = defaultdict(list)
    counts = defaultdict(Counter)
    training = defaultdict(Counter)

    def normal_training():
        for row, truth in zip(rows(source / "observations.jsonl.gz"), rows(source / "validation_truth.jsonl.gz"), strict=True):
            part = partition_for(row)
            if part not in {"training", "validation"}:
                continue
            if (row["office_id"], row["period_start"]) != (truth["office_id"], truth["period_start"]):
                raise ValueError("Наблюдения и разметка рассинхронизированы")
            weather = season(row["features"], settings)
            clean = {}
            for resource, observation in row["observations"].items():
                if comparison_reason(row, resource, observation) is not None:
                    continue
                label = truth["resources"][resource]
                case = label["case"]
                if part == "training":
                    training[resource][case] += 1
                    if case == "normal":
                        clean[resource] = observation
                    continue
                prediction = expected(row, resource, model)
                actual = observation["actual"]
                error = actual - prediction
                relative = error / max(FLOOR[resource], prediction)
                groups = ("all", *group(resource, prediction, weather, settings))
                for key in groups:
                    count = counts[resource, key]
                    count["zero_zero"] += prediction == actual == 0
                    count["zero_with_use"] += prediction == 0 < actual
                    count["near_zero"] += 0 < prediction < FLOOR[resource]
                    count["positive"] += error > 0
                    count["compared"] += 1
                    count["labeled_physical_excess"] += label["physical_excess"]
                    if prediction != 0 or actual != 0:
                        residuals[resource, key, "mixed"].append((error, relative))
                        if case == "normal":
                            residuals[resource, key, "normal_only"].append((error, relative))
            if part == "training":
                yield row | {"observations": clean}

    clean_model = fit(normal_training())
    distributions = {}
    for key, values in sorted(residuals.items()):
        item = {"n": len(values)}
        for index, name in enumerate(("absolute", "relative")):
            ordered = sorted(pair[index] for pair in values)
            item[name] = {str(q): ordered[int(q * (len(ordered) - 1))]
                          for q in (.01, .05, .10, .25, .50, .75, .85, .90, .95, .99)}
            if key[-1] == "mixed":
                item[name + "_quantiles"] = [ordered[i * (len(ordered) - 1) // 200] for i in range(201)]
        distributions["/".join(key)] = item
    return {"distributions": distributions, "counts": {"/".join(key): value for key, value in counts.items()},
            "training_cases": training, "observed_coefficients": model["coefficients"],
            "normal_only_coefficients": clean_model["coefficients"]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--settings", type=Path, default=Path(__file__).with_name("anomaly_search.json"))
    args = parser.parse_args()
    write_json(args.output, audit(args.source, read_json(args.settings)))


if __name__ == "__main__":
    main()
