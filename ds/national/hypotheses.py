"""Правила диагностики для месячной аналитики. Используют только доступные входы."""

from math import isclose


RULESET = "hypotheses-v1"
ABOVE = "above_expected_range"
NORMAL = "within_expected_range"
ENVELOPE_SHARE = 0.35
COLD_DD_PER_DAY = 5
WARM_DD_PER_DAY = 1
ACCOUNTING_REASONS = {
    "negative_delta": ("Показание счётчика уменьшилось.", "Сверить начальное и конечное показания и номер счётчика."),
    "meter_event": ("В периоде отмечен сброс или замена прибора.", "Сверить акт и показания до и после события."),
    "missing_month_boundary": ("Нет показания на одной из границ месяца.", "Найти показания на начало и конец месяца."),
    "non_office_meter": ("Прибор учитывает расход за пределами отделения.",
                         "Уточнить зону учёта и наличие отдельного прибора."),
}
FRAGMENTS = {
    "external_walls": "Наружные стены", "windows": "Окна", "doors": "Двери",
    "upper_boundary": "Верхнее перекрытие", "lower_boundary": "Нижнее перекрытие",
    "adjacent_walls": "Смежные стены",
}


def hypothesis(code, title, evidence, action):
    return {"type": code, "status": "pending", "description": title,
            "evidence": evidence, "recommended_action": action}


def envelope_hypothesis(profile, features, result):
    if not profile or not profile.get("closed_envelope") or result["expected"] <= 0:
        return None
    coefficient = features.get("k_envelope")
    base = profile.get("k_envelope")
    improved = profile.get("insulated_walls_k_envelope")
    contributions = dict(profile.get("envelope_contributions_w_c", {}))
    if coefficient is None or base is None or not contributions:
        return None
    if not isclose(coefficient, base, rel_tol=0, abs_tol=0.00000051):
        if improved is None or not isclose(coefficient, improved, rel_tol=0, abs_tol=0.00000051):
            return None
        # В подготовленном профиле сценарий меняет только сопротивление наружных стен.
        if "external_walls" not in contributions:
            return None
        contributions["external_walls"] -= (base - improved) * profile["heated_volume_m3"]
    total = sum(contributions.values())
    fragment = max(contributions, key=contributions.get)
    if total <= 0 or contributions[fragment] / total < ENVELOPE_SHARE:
        return None
    label = FRAGMENTS.get(fragment, fragment)
    evidence = [f"{label} — {contributions[fragment] / total:.0%} расчётных потерь через оболочку.",
                f"Расчётный k_об — {coefficient:.3f} Вт/(м³·°C)."]
    if fragment == "external_walls" and result["scenario_wall_insulation_gcal"] < result["expected"]:
        improvement = result["expected"] - result["scenario_wall_insulation_gcal"]
        evidence.append(f"Сценарий утепления стен уменьшает расчётное ожидание за месяц на {improvement:.2f} Гкал.")
    return hypothesis("envelope_fragment_review", "Существенный вклад конструкции в теплопотери", evidence,
                      f"Сверить площадь и сопротивление по паспорту и осмотреть конструкцию «{label}».")


def detect(row, resource, result, previous=None, profile=None):
    """Возвращает гипотезы в порядке показа. previous — предыдущий календарный месяц того же ОПС."""
    if result["reason"]:
        reason = ACCOUNTING_REASONS.get(result["reason"])
        if reason:
            evidence, action = reason
            return [hypothesis("reading_review", "Требуется проверить показания и границы учёта", [evidence], action)]
        return []

    features = row["features"]
    event = row["observations"][resource]["evidence"].get("maintenance_log_event")
    current = result["status"]
    findings = []
    if current == "measured_zero_review":
        return [hypothesis("zero_usage_review", "Требуется подтвердить нулевое показание",
                           [f"За месяц зафиксирован ноль при нижней границе {result['lower']:.2f} {result['unit']}."],
                           "Сверить оба показания и проверить, работало ли отделение в этом месяце.")]
    if current == ABOVE:
        evidence = [f"Факт {result['actual']:.2f} {result['unit']}, верхняя граница {result['upper']:.2f} {result['unit']}."]
        repeats = previous is not None and previous["status"] == ABOVE
        if repeats:
            evidence.append(f"В предыдущем месяце {previous['month'][:7]} расход тоже превысил верхнюю границу.")
        if resource == "water":
            if event == "cleaning_works" and previous is not None and previous["status"] == NORMAL:
                evidence.append("В журнале за текущий месяц отмечены работы по уборке. Предыдущий месяц был в диапазоне.")
                findings.append(hypothesis("usage_change_review", "Возможен рост расхода воды из-за разовых работ", evidence,
                                           "Сверить дату и объём работ с сотрудником. Проверить следующий полный месяц."))
            elif repeats and not event and not previous["event"]:
                indicators = result["usage_indicators"]
                daily = indicators["m3_per_workday"]
                prior_daily = previous.get("usage_indicators", {}).get("m3_per_workday")
                if daily is not None and prior_daily is not None and daily > prior_daily:
                    evidence.append(f"Расход на рабочий день вырос с {prior_daily:.2f} до {daily:.2f} м³.")
                findings.append(hypothesis("water_persistent_excess_review", "Возможен устойчивый расход воды вне обычной нагрузки", evidence,
                                           "Осмотреть краны, бачки и места возможных протечек. При необходимости сделать разовый замер."))
            else:
                if event == "cleaning_works":
                    evidence.append("В журнале за текущий месяц отмечена уборка.")
                findings.append(hypothesis("water_usage_review", "Повышенный расход воды", evidence,
                                           "Сверить показания, посещаемость и сведения о разовых работах."))
        elif resource == "heat":
            findings.append(hypothesis(
                "heating_schedule_review" if repeats else "heat_usage_review",
                "Возможное отклонение режима отопления" if repeats else "Повышенный расход тепла", evidence,
                "Сверить расписание и уставки отопления с часами работы отделения." if repeats
                else "Сверить показания и проверить настройки отопления.",
            ))
        elif resource == "electricity":
            days = features["days"]
            hdd = features.get("heating_degree_days")
            cdd = features.get("cooling_degree_days")
            if hdd is not None and hdd >= days * COLD_DD_PER_DAY and features.get("electric_heating") is False:
                evidence.append("Холодный месяц при отметке «Штатного электроотопления нет».")
                findings.append(hypothesis("electric_heating_review", "Возможна дополнительная электрическая нагрузка в холодный месяц",
                                           evidence, "Уточнить, использовались ли переносные обогреватели, и сверить часы работы."))
            elif cdd is not None and cdd >= days * WARM_DD_PER_DAY and type(features.get("cooling")) is bool:
                evidence.append("Жаркий месяц. В паспорте кондиционер "
                                + ("указан." if features["cooling"] else "отмечен как отсутствующий."))
                findings.append(hypothesis("electric_cooling_review", "Стоит проверить охлаждение в жаркий месяц", evidence,
                                           "Проверить наличие кондиционера и фактический режим его работы."))
            else:
                findings.append(hypothesis("electricity_usage_review", "Повышенный расход электричества", evidence,
                                           "Сверить фактические часы работы, наличие кондиционера и электроотопления."))
    if resource == "heat" and (fragment := envelope_hypothesis(profile, features, result)):
        findings.append(fragment)
    return findings
