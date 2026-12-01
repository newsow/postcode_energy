#import "common.typ": *
#show: layout
#fields([Работа], d.title, [Исполнитель], d.assignee, [Назначено на], d.scheduled,
        [Основание], d.reason, [Задание], d.instructions)
= Результат
#if d.details == none { d.result } else {
  let r = d.details
  strong(r.outcome)
  parbreak()
  r.comment
  if r.next_action != none { parbreak(); [Следующий шаг: #r.next_action] }
  if r.document != none {
    parbreak()
    fields([Расходы по документу], val(r.expense_rub, unit: "₽"),
           [Подтверждённая экономия], val(r.confirmed_savings_rub, unit: "₽"), [Документ], r.document)
  }
}
