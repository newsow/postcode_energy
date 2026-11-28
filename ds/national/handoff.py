"""Сопоставляет локальный расчёт с текущими фактами из backend export-ds."""

import argparse
from datetime import datetime, time, timezone
from decimal import Decimal
import json
from pathlib import Path
from zoneinfo import ZoneInfo

from ds.national.run import rows


DECIMAL_PLACES = Decimal("0.000001")


def backend_key(item):
    return (item["office_id"], item["resource"], item["unit"], item["timezone"],
            datetime.fromisoformat(item["period_start"]), datetime.fromisoformat(item["period_end_exclusive"]))


def analysis_key(item, resource, unit):
    zone = ZoneInfo(item["timezone"])
    return (item["office_id"], resource, unit, item["timezone"],
            *(datetime.combine(datetime.fromisoformat(item[key]).date(), time.min, zone)
              for key in ("period_start", "period_end_exclusive")))


def payload(item, resource, result, exported, calculated_at):
    actual = Decimal(exported["consumption"])
    if actual != Decimal(str(result["actual"])).quantize(DECIMAL_PLACES):
        raise ValueError(f"Факт backend отличается от расчёта для {item['office_id']} {resource} {item['period_start']}")
    expected = Decimal(str(result["expected"])).quantize(DECIMAL_PLACES)
    status = result["status"]
    output = {
        **{key: item[key] for key in ("office_id", "period_start", "period_end_exclusive", "timezone", "model_version")},
        "resource": resource, "unit": result["unit"], "actual_consumption": str(actual),
        "expected_consumption": str(expected), "expected_consumption_lower": str(result["lower"]),
        "expected_consumption_upper": str(result["upper"]), "deviation_consumption": str(actual - expected),
        "deviation_pct": str(result["deviation_pct"]) if result["deviation_pct"] is not None else None,
        "data_status": "complete", "analysis_status": "within_expected" if status == "within_expected_range" else "review_required",
        "status_reasons": [] if status == "within_expected_range" else [status], "hypotheses": [],
        "model_type": "physical" if resource == "heat" else "linear",
        "input_version": exported["input_version"], "calculated_at": calculated_at,
    }
    if result.get("operational_status") is not None:
        output["operational_status"] = result["operational_status"]
    if result.get("diagnostic_category"):
        output["status_reasons"].append(result["diagnostic_category"])
    if "hypotheses" in result:
        output["hypotheses"] = result["hypotheses"]
    elif hypothesis := result["hypothesis"]:
        evidence = [f"Расход {actual} {result['unit']} при ожидании {expected} {result['unit']}."]
        if "maintenance_log_event" in hypothesis["evidence"]:
            evidence.append("В журнале за период отмечены работы по уборке.")
        output["hypotheses"].append({
            "type": hypothesis["type"], "status": hypothesis["status"], "description": {
                "heat_usage_review": "Повышенный расход тепла",
                "off_season_heat_usage": "Нетипичное потребление тепловой энергии вне отопительного периода",
                "electricity_usage_review": "Повышенный расход электричества",
                "water_usage_review": "Повышенный расход воды",
                "zero_usage_review": "Требуется подтвердить нулевое показание",
                "usage_change_review": "Возможен рост расхода из-за разовых работ",
            }.get(hypothesis["type"], "Требуется проверка расхода"),
            "evidence": evidence, "recommended_action": hypothesis["action"],
        })
    if resource == "water" and (indicators := result.get("usage_indicators")):
        liters = indicators["liters_per_visitor"]
        output["usage_indicators"] = {"visitors": indicators["visitors"],
                                      "liters_per_visitor": f"{liters:.4f}" if liters is not None else None}
    return output


def main():
    parser = argparse.ArgumentParser(description="Подготовить результаты для текущего import-ds после загрузки фактов")
    parser.add_argument("analytics", type=Path, help="analytics.jsonl.gz или pilot_cases.jsonl.gz")
    parser.add_argument("export", type=Path, help="Backend export-ds в JSONL для выбранных отделений")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    with args.export.open(encoding="utf-8-sig") as stream:
        exports = {}
        for line in stream:
            if line.strip():
                item = json.loads(line)
                if item["measurement_scope"] == "office" and item["data_status"] == "complete":
                    exports.setdefault(backend_key(item), []).append(item)
    calculated_at = datetime.now(timezone.utc).isoformat()
    matches = []
    for item in rows(args.analytics):
        for resource, result in item["resources"].items():
            if result["expected"] is None:
                continue
            exported = exports.get(analysis_key(item, resource, result["unit"]), [])
            if len(exported) == 1:
                matches.append(payload(item, resource, result, exported[0], calculated_at))
            elif exported:
                raise ValueError("Несколько выгруженных фактов за один период и ресурс")
    if not matches:
        raise ValueError("Выгрузка backend и выбранный набор аналитики не содержат общих пригодных интервалов")
    with args.output.open("w", encoding="utf-8", newline="\n") as stream:
        for match in matches:
            stream.write(json.dumps(match, ensure_ascii=False) + "\n")
    print(f"Подготовлено {len(matches)} результатов для import-ds")


if __name__ == "__main__":
    main()
