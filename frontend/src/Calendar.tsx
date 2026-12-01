import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useCallback, useState } from 'react'
import type { FormEvent } from 'react'
import { apiMessage, useApiQuery, workKinds } from './backend'
import type { Api, WorkTask } from './backend'
import type { Order } from './ManagementOrders'
import { State } from './ManagementOrders'
import { dateLabel } from './format'
import { AppLink, Badge, Dialog, PanelHeading } from './ui'

const dayFormat = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
const monthFormat = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const outcomes = ['Устранено', 'Устранить не удалось', 'Проблема не подтвердилась', 'Нужна повторная проверка']
function reportedOutcome(result: string | null) {
  return outcomes.find(outcome => result?.split('\n', 1)[0] === 'Исход выезда: ' + outcome)
}
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

export function localDay(value: string | Date, timeZone?: string) {
  return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone }).format(new Date(value))
}
export function localTime(task: WorkTask) {
  return new Intl.DateTimeFormat('ru-RU', { timeStyle: 'short', timeZone: task.timezone }).format(new Date(task.due_at))
}
export function kindLabel(task: WorkTask) { return workKinds[task.kind] ?? 'Работа' }

export type TaskEntry =
  | { kind: 'work'; day: string; task: WorkTask }
  | { kind: 'order'; day: string; order: Order }

export function Calendar({ entries, openWork, openOrder, showEmpty }: {
  showEmpty: boolean; entries: TaskEntry[]; openWork: (id: string) => void; openOrder: (id: string) => void
}) {
  const today = localDay(new Date())
  const pending = entries.filter(row => row.kind === 'work' ? !row.task.result : row.order.status !== 'completed')
  const [picked, setPicked] = useState<string>()
  const selected = picked ?? pending.find(row => row.day >= today)?.day ?? pending[0]?.day ?? today
  const month = selected.slice(0, 7)
  const [year, monthNumber] = month.split('-').map(Number)
  const firstDay = new Date(Date.UTC(year, monthNumber - 1, 1))
  const startOffset = (firstDay.getUTCDay() + 6) % 7
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const cellCount = Math.ceil((startOffset + lastDay) / 7) * 7
  const byDay = new Map<string, TaskEntry[]>()
  for (const row of entries) {
    const group = byDay.get(row.day)
    if (group) group.push(row)
    else byDay.set(row.day, [row])
  }
  const title = monthFormat.format(firstDay)
  const selectedEntries = byDay.get(selected) ?? []
  return <div className="calendar-layout">
    <section className="panel work-calendar" aria-label="Календарная сетка">
      <PanelHeading title={title[0].toUpperCase() + title.slice(1)} end={<div className="calendar-nav">
        <button className="button" onClick={() => setPicked(today)}>Сегодня</button>
        <button className="icon-button" aria-label="Предыдущий месяц" onClick={() => setPicked(new Date(Date.UTC(year, monthNumber - 2, 1)).toISOString().slice(0, 10))}><ChevronLeft size={20} /></button>
        <button className="icon-button" aria-label="Следующий месяц" onClick={() => setPicked(new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10))}><ChevronRight size={20} /></button>
      </div>} />
      <div className="calendar-grid">
        {weekdays.map(day => <span className="calendar-weekday" key={day}>{day}</span>)}
        {Array.from({ length: cellCount }, (_, cell) => {
          const day = cell - startOffset + 1
          if (day < 1 || day > lastDay) return <span className="calendar-blank" aria-hidden="true" key={cell} />
          const key = month + '-' + String(day).padStart(2, '0')
          const count = byDay.get(key)?.length ?? 0
          return <button className="calendar-day" aria-label={dateLabel(key) + (count ? ', задач: ' + count : '')}
            aria-current={key === today ? 'date' : undefined} aria-pressed={key === selected} onClick={() => setPicked(key)} key={cell}>
            <span>{day}</span>{count > 0 && <small>Задач: {count}</small>}
          </button>
        })}
      </div>
    </section>
    <section className="panel">
      <PanelHeading title={dayFormat.format(new Date(selected + 'T12:00:00Z'))} />
      {showEmpty && !selectedEntries.length && <p className="panel-foot">На эту дату задач нет.</p>}
      {selectedEntries.map(row => {
        if (row.kind === 'order') {
          const order = row.order
          return <div className="hypothesis calendar-task" key={'order-' + order.id}>
            <div className="calendar-task-top"><span>Срок поручения · мск</span><State order={order} /></div>
            <h3><button className="calendar-task-link" onClick={() => { setPicked(selected); openOrder(order.id) }}>{order.title}</button></h3>
            <p>{order.assignee_name} · {order.office_name ?? order.region_name}</p>
          </div>
        }
        const task = row.task
        return <div className="hypothesis calendar-task" key={'work-' + task.id}>
          <div className="calendar-task-top"><span>{localTime(task)} · {kindLabel(task)} · местное время</span><WorkState task={task} /></div>
          <h3><button className="calendar-task-link" onClick={() => { setPicked(selected); openWork(task.id) }}>{task.title}</button></h3>
          <p>{task.office_name} · {task.address}</p><p>{task.reason}</p>{reportedOutcome(task.result) && <p className="task-outcome">{reportedOutcome(task.result)}</p>}
        </div>
      })}
    </section>
  </div>
}

export function WorkState({ task }: { task: WorkTask }) {
  return <Badge tone={task.result ? 'green' : 'blue'}>{task.result ? 'Выполнена' : 'Назначена'}</Badge>
}

export function WorkDetail({ api, open, isAssignee, showOrder, close, completed }: {
  api: Api; open: WorkTask; isAssignee: boolean; showOrder: boolean; close: () => void; completed: (reportId?: string) => void
}) {
  const report = useApiQuery(useCallback((signal: AbortSignal) => open.result ?
    api<{ id: string }[]>('/reports?' + new URLSearchParams({ work_task_id: open.id, limit: '1' }), { signal }) : Promise.resolve([]),
  [api, open.id, open.result]))
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const comment = String(form.get('notes') ?? '').trim()
    const next = String(form.get('next') ?? '').trim()
    const notes = [`Исход выезда: ${form.get('outcome')}`, comment, next && `Следующее действие: ${next}`].filter(Boolean).join('\n')
    if (notes.length > 1000) { setFormError('Сократите отчёт до 1000 знаков вместе с исходом и следующим действием.'); return }
    if (!comment) { setFormError('Опишите результат работы.'); return }
    const field = (key: string) => String(form.get(key) ?? '').trim() || null
    const details = { outcome: String(form.get('outcome')), comment, next_action: next || null,
      expense_rub: field('expense'), confirmed_savings_rub: field('savings'), document: field('document') }
    if ((details.expense_rub || details.confirmed_savings_rub) && !details.document) {
      setFormError('Укажите документ, по которому внесли сумму.')
      return
    }
    setBusy(true)
    setFormError('')
    try {
      const task = await api<{ report_id?: string }>('/work-tasks/' + open.id, { method: 'PATCH', body: JSON.stringify({ result: notes, details }) })
      completed(task.report_id)
    }
    catch (problem) { setFormError(apiMessage(problem)) }
    finally { setBusy(false) }
  }

  return <Dialog title={open.title} onClose={close}><form className="form" onSubmit={save}>
      <dl className="task-details">
        <div><dt>Вид работы</dt><dd>{kindLabel(open)}</dd></div>
        <div><dt>Когда</dt><dd>{dateLabel(localDay(open.due_at, open.timezone))}, {localTime(open)} · местное время</dd></div>
        <div><dt>Куда</dt><dd>{open.office_name}<br />{open.address}</dd></div>
        {!isAssignee && <div><dt>Исполнитель</dt><dd>{open.assignee_name ?? open.assignee}</dd></div>}
        <div><dt>Зачем</dt><dd>{open.reason}</dd></div>
        <div><dt>Что проверить</dt><dd>{open.instructions}</dd></div>
        {open.result && <div><dt>Результат</dt><dd>{open.result}</dd></div>}
      </dl>
      {report?.data?.[0] && <AppLink to="/tasks/documents" query={{ document: report.data[0].id }}>Открыть акт работы</AppLink>}
      {!!report?.error && <p role="alert">{apiMessage(report.error)}</p>}
      {showOrder && open.order_id && <AppLink to="/tasks" query={{ order: open.order_id }}>Исходное поручение</AppLink>}
      {isAssignee && !open.result && <>
        <label>{open.kind === 'meter_check' ? 'Итог проверки' : 'Исход выезда'}<select name="outcome" defaultValue="" required><option value="" disabled>Выберите исход</option>
          {outcomes.map(outcome => <option key={outcome}>{outcome}</option>)}</select></label>
        <label>Комментарий<textarea name="notes" rows={3} required maxLength={1000} /></label>
        <label>Следующее действие (при необходимости)<input name="next" maxLength={1000} /></label>
        <details className="work-finances"><summary>Расходы и экономия по документам</summary>
          <label>Расходы, ₽<input name="expense" type="number" step="0.01" min="0" /></label>
          <label>Подтверждённая экономия, ₽<input name="savings" type="number" step="0.01" min="0" /></label>
          <label>Основание суммы<input name="document" placeholder="Например, номер и дата акта" maxLength={1000} /></label>
        </details>
      </>}
      {formError && <p className="form-error" role="alert">{formError}</p>}
      <div className="dialog-actions"><button type="button" className="button" onClick={close}>Закрыть</button>
        {isAssignee && !open.result && <button className="button button-primary" disabled={busy}>Сохранить результат</button>}</div>
    </form></Dialog>
}
