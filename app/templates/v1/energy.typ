#import "common.typ": *
#show: layout.with("Расход и начисления", d.resource + " · " + period(d.month))
#let a = d.analytics
#let payment = (fixed: "фиксированный платёж", metered: "по показаниям счётчика", mixed: "смешанная")
#let quality = (complete: "За весь месяц", partial: "За часть месяца", unavailable: "Нет данных", not_applicable: "Ресурс не подключён")

== Итоги месяца
#table(columns: (2fr, 1.4fr, 1.7fr), align: (left, right, right), inset: (x: 4pt, y: 5pt),
  stroke: (x: none, y: 0.35pt + rule),
  table.header([*Показатель*], [*Значение*], [*Период учёта*]),
  [Расход], val(if d.data_status == "partial" { d.known_consumption } else { d.consumption }, unit: d.unit), quality.at(d.data_status),
  [Начислено], val(if d.billing_status == "partial" { d.known_charge_rub } else { d.charge_rub }, unit: "₽"), quality.at(d.billing_status))
#if d.payment_type != none [Оплата по договору: #payment.at(d.payment_type).]
== Прогноз и возможная экономия
#if a == none [За этот месяц нет актуального прогноза.] else {
  fields([Ожидаемый расход], val(a.expected_consumption, unit: d.unit),
         [Возможное снижение начислений], val(a.potential_payment_savings_rub, unit: "₽"))
  if a.potential_payment_savings_rub != none [
    Оценка показывает, как изменился бы платёж при расходе на уровне прогноза и действующих условиях договора.
  ]
  if a.hypotheses.len() > 0 {
    heading(level: 2, "Что проверить")
    for h in a.hypotheses {
      strong(h.description)
      parbreak()
      for evidence in h.evidence { list.item(evidence) }
      parbreak()
      [Рекомендуемая проверка: #h.recommended_action]
      parbreak()
    }
  }
}
