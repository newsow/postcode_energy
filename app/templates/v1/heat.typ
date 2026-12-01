#import "common.typ": *
#show: layout.with("Сверка поставки тепла", period(d.month))
#let labels = (within_tolerance: "В допуске", below_tolerance: "Ниже допуска", above_tolerance: "Выше допуска", insufficient_data: "Нет данных")
#let reasons = (missing_contract: "Нет договора", missing_schedule: "Нет графика",
  missing_measurement: "Нет измерения", delivery_point_mismatch: "Другая точка учёта",
  weather_source_mismatch: "Другой источник погоды", missing_outdoor_temperature: "Нет температуры на улице",
  missing_supply_temperature: "Нет температуры подачи", outdoor_temperature_outside_schedule: "Погода вне диапазона графика")
#let result(day) = {
  if day.reason_code != none { return reasons.at(day.reason_code, default: "Нет данных") }
  let label = labels.at(day.status)
  if day.outside_tolerance_by_c != none and day.status in ("above_tolerance", "below_tolerance") {
    return strong(label + " на " + val(day.outside_tolerance_by_c, unit: "°C"))
  }
  label
}

== Итог сверки
Проверено дней: #d.checked_days из #d.days.len().
Дней ниже допуска — #d.below_tolerance_days, выше допуска — #d.above_tolerance_days.
#if d.insufficient_data_days > 0 [Дней с неполными данными — #d.insufficient_data_days.]

== Суточная температура подачи
#text(size: 9.5pt)[#table(columns: (auto, 1fr, 1fr, 1fr, 2.2fr), align: (left, right, right, right, left),
  inset: (x: 4pt, y: 2.4pt), stroke: (x: none, y: 0.3pt + rule),
  table.header([*Дата*], [*Договор, °C*], [*Факт, °C*], [*Допуск, ±°C*], [*Результат сверки*]),
  ..d.days.map(day => (date-ru(day.date), val(day.expected_supply_temperature_c), val(day.actual_supply_temperature_c),
    val(day.tolerance_c), result(day))).flatten())]

#let contracts = d.days.map(day => day.contract_id).filter(id => id != none).dedup()
#if contracts.len() > 0 {
  heading(level: 2, "Документы сверки")
  for id in contracts {
    let days = d.days.filter(day => day.contract_id == id)
    let refs(ref, key) = days.map(day => if day.at(ref) != none { day.at(ref) } else { day.at(key) })
      .filter(value => value != none).dedup().join(", ")
    let schedules = refs("schedule_document_ref", "schedule_id")
    let statements = refs("statement_document_ref", "statement_id")
    [Договор #id]
    if schedules != "" { linebreak(); [Температурный график: #schedules] }
    if statements != "" { linebreak(); [Ведомость: #statements] }
    parbreak()
  }
}
