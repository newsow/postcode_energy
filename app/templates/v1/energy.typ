#import "common.typ": *
#show: layout
#let a = d.analytics
#let payment = (fixed: "Фиксированная", metered: "По счётчику", mixed: "Смешанная")
#let quality = (complete: "Полные", partial: "Частичные", unavailable: "Нет данных", not_applicable: "Ресурс отсутствует")
#fields([Ресурс], d.resource, [Тип оплаты], if d.payment_type != none { payment.at(d.payment_type, default: "Нет данных") } else { "Нет данных" },
  [Данные о расходе], quality.at(d.data_status), [Данные о начислениях], quality.at(d.billing_status),
  [Расход за месяц], val(d.consumption, unit: d.unit),
  ..(if d.data_status == "partial" { ([Известная часть расхода], val(d.known_consumption, unit: d.unit)) } else { () }),
  [Начислено за месяц], val(d.charge_rub, unit: "₽"),
  ..(if d.billing_status == "partial" { ([Известная часть начислений], val(d.known_charge_rub, unit: "₽")) } else { () }),
  [Ожидаемый расход], val(if a != none { a.expected_consumption }, unit: d.unit),
  [Потенциальная экономия за месяц], val(if a != none { a.potential_payment_savings_rub }, unit: "₽"))
#if a != none and a.hypotheses.len() > 0 {
  heading(level: 2, "Что проверить")
  for h in a.hypotheses {
    strong(h.description)
    for reason in h.evidence { parbreak(); reason }
    parbreak()
    [Действие: #h.recommended_action]
    parbreak()
  }
}
