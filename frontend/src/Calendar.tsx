import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useCallback, useState } from 'react'
import type { FormEvent } from 'react'
import { apiMessage, listAll, useApiQuery, workKinds } from './backend'
import type { Api, WorkTask } from './backend'
import { dateLabel } from './format'
import { AppLink, Badge, Dialog, Empty, PageTitle, PanelHeading } from './ui'

const dayFormat = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
const monthFormat = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const outcomes = ['Устранено', 'Устранить не удалось', 'Проблема не подтвердилась', 'Нужна повторная проверка']
function reportedOutcome(result: string | null) {
  return outcomes.find(outcome => result?.split('\n', 1)[0] === 'Исход выезда: ' + outcome)
}
const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']

function localDay(value: string | Date, timeZone?: string) {
  return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeZone }).format(new Date(value))
}
function localTime(task: WorkTask) {
  return new Intl.DateTimeFormat('ru-RU', { timeStyle: 'short', timeZone: task.timezone }).format(new Date(task.due_at))
}
function kindLabel(task: WorkTask) { return workKinds[task.kind] ?? 'Работа' }

export function WorkCalendar({ api, isAssignee }: { api: Api; isAssignee: boolean }) {
  const [revision, setRevision] = useState(0)
  const load = useCallback((signal: AbortSignal) => {
    void revision
    return listAll<WorkTask>(api, '/work-tasks', signal)
  }, [api, revision])
  const result = useApiQuery(load)

  const [reportId, setReportId] = useState('')
  async function complete(id: string, notes: string, details: WorkDetails) {
    const task = await api<{ report_id?: string }>('/work-tasks/' + id, { method: 'PATCH', body: JSON.stringify({ result: notes, details }) })
    setReportId(task.report_id ?? '')
    setRevision(value => value + 1)
  }
  return <>
    {reportId && <p className="notice" role="status">Работа завершена. <AppLink to="/reports" query={{ document: reportId }}>Открыть акт</AppLink></p>}
    <Calendar tasks={result?.data ?? []} waiting={!result} error={result?.error ? apiMessage(result.error) : ''}
      isAssignee={isAssignee} onComplete={complete} />
  </>
}

type WorkDetails = {
  outcome: string; comment: string; next_action: string | null
  expense_rub: string | null; confirmed_savings_rub: string | null; document: string | null
}

function Calendar({ tasks, waiting, error, isAssignee, onComplete }: {
  tasks: WorkTask[]; waiting: boolean; error: string; isAssignee: boolean; onComplete: (id: string, notes: string, details: WorkDetails) => Promise<void>
}) {
  const today = localDay(new Date())
  const firstPending = tasks.find((task) => !task.result && localDay(task.due_at, task.timezone) >= today)
    ?? tasks.find((task) => !task.result)
  const [picked, setPicked] = useState<string>()
  const selected = picked ?? (firstPending ? localDay(firstPending.due_at, firstPending.timezone) : today)
  const month = selected.slice(0, 7)
  const [open, setOpen] = useState<WorkTask>()
  const [formError, setFormError] = useState('')
  const [busy, setBusy] = useState(false)
  const [year, monthNumber] = month.split('-').map(Number)
  const firstDay = new Date(Date.UTC(year, monthNumber - 1, 1))
  const startOffset = (firstDay.getUTCDay() + 6) % 7
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const cellCount = Math.ceil((startOffset + lastDay) / 7) * 7
  const byDay = new Map<string, WorkTask[]>()
  for (const task of tasks) {
    const day = localDay(task.due_at, task.timezone)
    const entries = byDay.get(day)
    if (entries) entries.push(task)
    else byDay.set(day, [task])
  }
  const selectedTasks = byDay.get(selected) ?? []
  const title = monthFormat.format(firstDay)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const comment = String(form.get('notes') ?? '').trim()
    const next = String(form.get('next') ?? '').trim()
    const notes = [`Исход выезда: ${form.get('outcome')}`, comment, next && `Следующее действие: ${next}`].filter(Boolean).join('\n')
    if (!open) return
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
    try { await onComplete(open.id, notes, details); setPicked(selected); setOpen(undefined) }
    catch (problem) { setFormError(apiMessage(problem)) }
    finally { setBusy(false) }
  }

  return <>
    <PageTitle title={isAssignee ? 'Календарь работ' : 'Работы'} >
      <button className="button" onClick={() => setPicked(today)}>Сегодня</button>
    </PageTitle>
    <div className="calendar-layout">
      <section className="panel work-calendar" aria-label="Календарная сетка">
        <PanelHeading title={title[0].toUpperCase() + title.slice(1)} end={<div className="calendar-nav">
          <button className="icon-button" aria-label="Предыдущий месяц" onClick={() => setPicked(new Date(Date.UTC(year, monthNumber - 2, 1)).toISOString().slice(0, 10))}><ChevronLeft size={20} /></button>
          <button className="icon-button" aria-label="Следующий месяц" onClick={() => setPicked(new Date(Date.UTC(year, monthNumber, 1)).toISOString().slice(0, 10))}><ChevronRight size={20} /></button>
        </div>} />
        <div className="calendar-grid">
          {weekdays.map((weekday) => <span key={weekday} className="calendar-weekday">{weekday}</span>)}
          {Array.from({ length: cellCount }, (_, cell) => {
            const day = cell - startOffset + 1
            if (day < 1 || day > lastDay) return <span className="calendar-blank" aria-hidden="true" key={cell} />
            const key = `${month}-${String(day).padStart(2, '0')}`
            const scheduled = byDay.get(key)
            return <button className="calendar-day" aria-label={`${dateLabel(key)}${scheduled ? `, работ: ${scheduled.length}` : ''}`}
              aria-current={key === today ? 'date' : undefined} aria-pressed={key === selected} onClick={() => setPicked(key)} key={cell}>
              <span>{day}</span>{scheduled?.length ? <small>Работ: {scheduled.length}</small> : null}
            </button>
          })}
        </div>
      </section>
      <section className="panel">
        <PanelHeading title={dayFormat.format(new Date(`${selected}T12:00:00Z`))} />
        {error ? <p className="panel-foot" role="alert">{error}</p> : waiting ? <p className="panel-foot" role="status">Загружаем работы…</p>
          : !tasks.length ? <Empty title="Работ пока нет" description="Здесь появятся назначенные работы." />
          : !selectedTasks.length ? <p className="panel-foot">Работ на эту дату нет.</p>
            : selectedTasks.map((task) => <div className="hypothesis calendar-task" key={task.id}>
              <div className="calendar-task-top"><span>{localTime(task)} · {kindLabel(task)}</span><Badge tone={task.result ? 'green' : 'blue'}>{task.result ? 'Выполнена' : 'Назначена'}</Badge></div>
              <h3><button className="calendar-task-link" onClick={() => { setOpen(task); setFormError('') }}>{task.title}</button></h3>
              <p>{task.office_name} · {task.address}</p><p>{task.reason}</p>{reportedOutcome(task.result) && <p className="task-outcome">{reportedOutcome(task.result)}</p>}
            </div>)}
      </section>
    </div>
    {open && <Dialog title={open.title} onClose={() => setOpen(undefined)}><form className="form" onSubmit={save}>
      <dl className="task-details">
        <div><dt>Вид работы</dt><dd>{kindLabel(open)}</dd></div>
        <div><dt>Когда</dt><dd>{dateLabel(localDay(open.due_at, open.timezone))}, {localTime(open)} · местное время</dd></div>
        <div><dt>Куда</dt><dd>{open.office_name}<br />{open.address}</dd></div>
        {!isAssignee && <div><dt>Исполнитель</dt><dd>{open.assignee_name ?? open.assignee}</dd></div>}
        <div><dt>Зачем</dt><dd>{open.reason}</dd></div>
        <div><dt>Что проверить</dt><dd>{open.instructions}</dd></div>
        {open.result && <div><dt>Результат</dt><dd>{open.result}</dd></div>}
      </dl>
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
      <div className="dialog-actions"><button type="button" className="button" onClick={() => setOpen(undefined)}>Закрыть</button>
        {isAssignee && !open.result && <button className="button button-primary" disabled={busy}>Сохранить результат</button>}</div>
    </form></Dialog>}
  </>
}
