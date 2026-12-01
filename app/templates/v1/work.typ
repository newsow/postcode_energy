#import "common.typ": *
#show: layout.with("Акт о выполненной работе", d.title)
#let r = d.details

== Задание
#fields([Исполнитель], d.assignee, [Назначено на], d.scheduled,
        [Основание], d.reason, [Что поручено], d.instructions)

== Результат работы
#if r == none { d.result } else {
  strong(r.outcome)
  parbreak()
  r.comment
  if r.next_action != none {
    heading(level: 2, "Дальнейшие действия")
    r.next_action
  }
  if r.document != none {
    heading(level: 2, "Расходы и экономия")
    if r.expense_rub != none or r.confirmed_savings_rub != none {
      fields(..(if r.expense_rub != none { ([Расходы], val(r.expense_rub, unit: "₽")) } else { () }),
        ..(if r.confirmed_savings_rub != none { ([Подтверждённая экономия], val(r.confirmed_savings_rub, unit: "₽")) } else { () }))
    }
    parbreak()
    [Документ: #r.document]
  }
}
