"""Строит графики из сохранённых файлов диагностики и тестовой оценки."""

import argparse
from pathlib import Path

import matplotlib.pyplot as plt
from matplotlib.ticker import PercentFormatter

from ds.national.registry import read_json

RESOURCES = (("heat", "Отопление", "Гкал"), ("electricity", "Электричество", "кВт·ч"), ("water", "Вода", "м³"))


def residual_figure(audit, output):
    figure, axes = plt.subplots(2, 3, figsize=(13, 7), constrained_layout=True)
    for column, (resource, title, unit) in enumerate(RESOURCES):
        distributions = audit["distributions"]
        series = [("all", "Все месяцы")]
        if resource == "heat":
            series += [("heating", "Отопление"), ("transition", "Переходный"), ("off", "Без потребности")]
        else:
            series += [("0", "Малый прогноз"), ("2", "Крупный прогноз")]
        for row, metric in enumerate(("absolute", "relative")):
            ax = axes[row, column]
            for group, name in series:
                item = distributions.get(f"{resource}/{group}/mixed")
                if item is None:
                    continue
                curve = item[metric + "_quantiles"]
                ax.plot(curve[2:-2], [i / 200 for i in range(2, 199)], label=f"{name} (n={item['n']:,})")
            ax.axvline(0, color="#626671", linestyle=":", linewidth=1)
            ax.axhline(.9, color="#626671", linestyle=":", linewidth=1)
            ax.set(title=title, xlabel=f"Факт − прогноз, {unit}" if row == 0 else "Нормированный остаток",
                   ylabel="Доля наблюдений" if column == 0 else None)
            ax.yaxis.set_major_formatter(PercentFormatter(1))
            if row == 0:
                ax.legend(fontsize=8, loc="lower right")
    figure.suptitle("Распределения остатков v2 на калибровочном периоде")
    figure.savefig(output / "residuals.png", dpi=160)
    plt.close(figure)


def precision_recall_figure(evaluation, output):
    figure, axes = plt.subplots(1, 3, figsize=(13, 4.2), constrained_layout=True)
    split = "new_offices"
    for ax, (resource, title, _) in zip(axes, RESOURCES):
        average_precisions = []
        for variant, label, color in (
            ("v2", "v2", "#6b7280"), ("statistical", "v3", "#12756e"),
        ):
            curve = evaluation["pr_curves"][f"{split}/{resource}/{variant}"]
            recall, precision = zip(*curve["points"])
            ax.plot(recall, precision, label=label, color=color)
            average_precisions.append(f"{label} {curve['average_precision']:.1%}")
        for variant, label, color, marker in (
            ("v2", "Порог v2", "#6b7280", "s"),
            ("significant", "Существенное отклонение", "#12756e", "o"),
            ("action", "Требуется проверка", "#bc4600", "*"),
        ):
            point = evaluation["metrics"][f"{split}/{resource}/all/{variant}"]
            if point["precision"] is not None and point["recall"] is not None:
                ax.scatter(point["recall"], point["precision"], label=label, marker=marker,
                           s=100 if marker == "*" else 40, color=color, zorder=3)
        ax.set(title=f"{title}\nAP {' → '.join(average_precisions)}", xlim=(-.02, 1.02), ylim=(-.02, 1.02), xlabel="Recall")
        ax.xaxis.set_major_formatter(PercentFormatter(1))
        ax.yaxis.set_major_formatter(PercentFormatter(1))
    axes[0].set_ylabel("Precision")
    axes[-1].legend(fontsize=8, loc="lower left")
    figure.suptitle("Precision–Recall на новых отделениях")
    figure.savefig(output / "precision-recall.png", dpi=160)
    plt.close(figure)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audit", type=Path)
    parser.add_argument("evaluation", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    residual_figure(read_json(args.audit), args.output)
    precision_recall_figure(read_json(args.evaluation), args.output)


if __name__ == "__main__":
    main()
