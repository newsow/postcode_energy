#import "common.typ": *
#show: layout
Проверено дней: #d.checked_days из #d.days.len(). Ниже допуска: #d.below_tolerance_days. Выше допуска: #d.above_tolerance_days. Недостаточно данных: #d.insufficient_data_days.
#let labels = (within_tolerance: "В допуске", below_tolerance: "Ниже допуска", above_tolerance: "Выше допуска", insufficient_data: "Нет данных")
#let reasons = (missing_contract: "Нет договора", missing_schedule: "Нет графика",
  missing_measurement: "Нет измерения", delivery_point_mismatch: "Другая точка учёта",
  weather_source_mismatch: "Другой источник погоды", missing_outdoor_temperature: "Нет температуры на улице",
  missing_supply_temperature: "Нет температуры подачи", outdoor_temperature_outside_schedule: "Погода вне диапазона графика")
#table(columns: (auto, 1fr, 1fr, 1fr, 1.4fr), inset: 4pt, stroke: 0.4pt + luma(200),
  table.header([Дата], [По графику, °C], [Факт, °C], [Допуск ±°C], [Результат]),
  ..d.days.map(day => (day.date, val(day.expected_supply_temperature_c), val(day.actual_supply_temperature_c),
    val(day.tolerance_c), if day.reason_code != none { reasons.at(day.reason_code, default: "Нет данных") } else { labels.at(day.status) })).flatten())
#let refs = d.days.map(day => (day.contract_id, if day.statement_document_ref != none { day.statement_document_ref } else { day.statement_id },
  if day.schedule_document_ref != none { day.schedule_document_ref } else { day.schedule_id })).dedup()
#for (contract, statement, schedule) in refs {
  if contract != none { parbreak(); [Договор #contract · График: #(if schedule != none { schedule } else { "Нет данных" }) · Ведомость: #(if statement != none { statement } else { "Нет данных" })] }
}
