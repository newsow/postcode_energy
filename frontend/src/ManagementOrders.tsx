import { useCallback, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { accountRoles, apiMessage, listAll, officeUrl, useApiQuery, type Api, type NamedRecord, type Session } from './backend'
import { RegionField } from './RegionField'
import type { ReportEntry } from './Reports'
import { OrderMaterials } from './OrderMaterials'
import { dateLabel, regionLabel } from './format'
import { matchesWords, usePages } from './list-search'
import { Badge, Dialog } from './ui'

export const statuses = { assigned: 'Назначено', in_progress: 'В работе', completed: 'Выполнено' } as const
export type Order = {
  id: string; title: string; instruction: string; issuer_name: string; assignee_name: string
  due_on: string; status: keyof typeof statuses; reply: string | null; reminded_at: string | null
  requires_document: boolean; completed_at: string | null; parent_id: string | null; region_id: string; region_name: string
  office_id: string | null; office_name: string | null; can_reply: boolean; can_remind: boolean; can_delegate: boolean
}
type Recipient = { id: string; name: string; role: 'regional_manager' | 'office_manager'; office_name: string | null; postal_code: string | null }
export const orderPath = (id: string) => '/management-orders/' + encodeURIComponent(id)
const moscowDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' })
const stamp = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Moscow' })
export function Due({ order }: { order: Order }) {
  const late = order.status !== 'completed' && order.due_on < moscowDay.format(new Date())
  return <span className={late ? 'order-overdue' : undefined}>{dateLabel(order.due_on)}{late && ' · просрочено'}</span>
}
export function State({ order }: { order: Order }) {
  return <Badge tone={order.status === 'completed' ? 'green' : order.status === 'in_progress' ? 'blue' : 'gray'}>{statuses[order.status]}</Badge>
}

export function OrderForm({ api, session, parent, close, saved }: {
  api: Api; session: Session; parent?: Order; close: () => void; saved: (id: string) => void
}) {
  const network = session.role === 'network_manager'
  const [region, setRegion] = useState('')
  const [level, setLevel] = useState<Recipient['role']>(network ? 'regional_manager' : 'office_manager')
  const [needle, setNeedle] = useState('')
  const [chosen, setChosen] = useState('')
  const [required, setRequired] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const regions = useApiQuery(useCallback((signal: AbortSignal) =>
    network ? listAll<NamedRecord>(api, '/regions', signal) : Promise.resolve([]), [api, network, attempt]), 30000)
  // Registry imports may contain multiple IDs for the same displayed region.
  const groups = useMemo(() => {
    const byName = new Map<string, { id: string; name: string; ids: string[] }>()
    for (const row of regions?.data ?? []) {
      const key = row.name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('ru')
      const group = byName.get(key)
      if (group) group.ids.push(row.id)
      else byName.set(key, { id: key, name: regionLabel(row.name), ids: [row.id] })
    }
    return byName
  }, [regions?.data])
  const people = useApiQuery(useCallback(async (signal: AbortSignal) => {
    const ids = network ? groups.get(region)?.ids ?? [] : session.region_id ? [session.region_id] : []
    const lists = await Promise.all(ids.map(id =>
      listAll<Recipient>(api, '/management-recipients?' + new URLSearchParams({ region_id: id }), signal)))
    return lists.flat().sort((a, b) => (a.office_name ?? a.name).localeCompare(b.office_name ?? b.name, 'ru', { numeric: true }))
  }, [api, groups, network, region, session.region_id, attempt]), 30000)
  const candidates = (people?.data ?? []).filter(person => person.role === level)
  const matches = candidates.filter(person => matchesWords(needle, person.name, person.office_name, person.postal_code))
  const recipient = candidates.length === 1 ? candidates[0] : candidates.find(person => person.id === chosen)
  const [limit, setLimit] = useState(10)
  function clearRecipient() { setChosen(''); setNeedle(''); setLimit(10); setError('') }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!recipient || busy) return
    const values = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const title = String(values.get('title')).trim()
      const instruction = String(values.get('instruction')).trim()
      if (!title || !instruction) { setError(!title ? 'Введите тему поручения.' : 'Опишите, что должен сделать исполнитель.'); return }
      const row = await api<Order>('/management-orders', { method: 'POST', signal: AbortSignal.timeout(30000),
        body: JSON.stringify({ assignee_id: recipient.id, title, instruction, due_on: values.get('due_on'),
          parent_id: parent?.id ?? null, ...(required && { requires_document: true }) }) })
      saved(row.id)
    } catch (e) { setError(apiMessage(e)) } finally { setBusy(false) }
  }
  return <Dialog title={parent ? 'Поручить отделению' : 'Новое поручение'} onClose={close}>
    <form className="form" onSubmit={submit}>
      {parent && <p>По поручению «{parent.title}»</p>}
      {network && <>
        <RegionField regions={[...groups.values()]} value={region} change={id => { setRegion(id); clearRecipient() }} />
        {!regions && <p role="status">Загружаем регионы…</p>}
        {!!regions?.error && <p role="alert">{apiMessage(regions.error)} <button type="button" className="button" onClick={() => retry(n => n + 1)}>Повторить</button></p>}
      </>}
      {(!network || region) && <fieldset className="order-recipient">
        <legend>Кому поручить</legend>
        {network && <div className="section-tabs">
          {(['regional_manager', 'office_manager'] as const).map(role => <button key={role} type="button" aria-pressed={level === role}
            onClick={() => { setLevel(role); clearRecipient() }}>{role === 'regional_manager' ? 'Руководителю региона' : 'Руководителю отделения'}</button>)}
        </div>}
        {!people ? <p role="status">Загружаем получателей…</p> : people.error ? <p role="alert">{apiMessage(people.error)} <button type="button" className="button" onClick={() => retry(n => n + 1)}>Повторить</button></p>
          : !candidates.length ? <p role="status">{level === 'regional_manager' ? 'В этом регионе нет учётной записи руководителя региона.' : 'В этом регионе нет учётных записей руководителей отделений.'}</p>
          : <>
            {candidates.length > 1 && <label>{level === 'office_manager' ? 'Поиск по отделению' : 'Поиск по руководителю'}
              <input type="search" value={needle} placeholder={level === 'office_manager' ? 'Индекс, отделение или имя' : 'Имя или логин'} onChange={event => {
                setNeedle(event.target.value); setChosen(''); setLimit(10)
              }} /></label>}
            <div className="recipient-options">{matches.slice(0, limit).map(person =>
              <label key={person.id} className="recipient-option">
                <input type="radio" name="recipient" checked={recipient?.id === person.id} onChange={() => setChosen(person.id)} />
                <span><strong>{person.office_name ?? person.name}</strong><small>{person.office_name ? [person.postal_code, person.name].filter(Boolean).join(' · ')
                  : accountRoles[person.role]}</small></span>
              </label>)}</div>
            {!matches.length && <p role="status">По этому запросу получателей нет.</p>}
            {matches.length > limit && <button className="button" type="button" onClick={() => setLimit(n => n + 10)}>Показать ещё</button>}
          </>}
      </fieldset>}
      <label>Тема<input name="title" defaultValue={parent?.title} maxLength={200} required /></label>
      <label>Что сделать<textarea name="instruction" rows={3} maxLength={1000} required /></label>
      <label>Срок исполнения (мск)<input type="date" name="due_on" defaultValue={parent?.due_on} required /></label>
      <label className="check-line"><input type="checkbox" name="requires_document" checked={required} onChange={event => setRequired(event.target.checked)} />Для ответа нужен акт или отчёт</label>
      {required && <p className="order-field-help">Документ приложит исполнитель при завершении поручения.</p>}
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button" onClick={close}>Отмена</button>
        <button className="button button-primary" disabled={busy || !recipient}>{busy ? 'Выдаём поручение…' : 'Выдать поручение'}</button></div>
    </form>
  </Dialog>
}

export function OrderDetail({ api, session, order, close, choose, delegate, refresh }: {
  api: Api; session: Session; order: Order; close: () => void; choose: (id: string) => void
  delegate: (parent: Order) => void; refresh: (row: Order) => void
}) {
  const [reply, setReply] = useState('')
  const [attachments, setAttachments] = useState<ReportEntry[]>([])
  const answerField = useRef<HTMLTextAreaElement>(null)
  const [hasDocument, setHasDocument] = useState<boolean | undefined>()
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const children = useApiQuery(useCallback((signal: AbortSignal) => order.office_id ? Promise.resolve([]) :
    listAll<Order>(api, '/management-orders?' + new URLSearchParams({ parent_id: order.id }), signal), [api, order.id, order.office_id]))
  const page = usePages(children?.data ?? [], [order.id], 5)
  async function act(action: 'start' | 'remind' | 'complete') {
    if (busy) return
    const hasEvidence = attachments.length > 0 || hasDocument
    if (action === 'complete' && order.requires_document && !attachments.length && hasDocument === undefined) {
      setError('Не удалось подтвердить наличие документа. Дождитесь загрузки материалов или приложите отчёт к ответу.')
      return
    }
    if (action === 'complete' && order.requires_document && !hasEvidence) {
      setError('Для этого поручения нужен документ. Выберите его в архиве или создайте отчёт.')
      return
    }
    const comment = reply.trim()
    if (action === 'complete' && !comment && !hasEvidence) {
      setError('Напишите ответ по поручению или приложите отчёт.')
      answerField.current?.focus()
      return
    }
    setBusy(true)
    setError('')
    try {
      const updated = await api<Order>(orderPath(order.id), { method: 'PATCH', signal: AbortSignal.timeout(30000),
        body: JSON.stringify({ action, ...(action === 'complete' && { reply: comment || null, ...(attachments.length > 0 && { report_ids: attachments.map(doc => doc.id) }) }) }) })
      if (action === 'complete') setSent(true)
      refresh(updated)
    } catch (e) { setError(apiMessage(e)) } finally { setBusy(false) }
  }
  return <Dialog title={order.title} onClose={close}><div className="order-detail">
    <div><State order={order} /></div>
    <dl className="task-details">
      <div><dt>Постановщик</dt><dd>{order.issuer_name}</dd></div>
      <div><dt>Исполнитель</dt><dd>{order.assignee_name} · {order.office_name ?? order.region_name}</dd></div>
      <div><dt>Срок (мск)</dt><dd><Due order={order} /></dd></div>
    </dl>
    <p className="order-text">{order.instruction}</p>
    {order.requires_document && <p className="order-requirement">Для ответа обязателен акт или отчёт.</p>}
    {order.office_id && <Link to={officeUrl(order.office_id)}>Открыть отделение</Link>}
    {order.parent_id && session.role !== 'office_manager' && <button className="calendar-task-link" onClick={() => choose(order.parent_id!)}>Исходное поручение</button>}
    {!!children?.error && <p role="alert">{apiMessage(children.error)}</p>}
    {!!children?.data?.length && <section><h3>Поручения отделениям</h3><ul className="order-children">
      {page.rows.map(row => <li key={row.id}><button className="calendar-task-link" onClick={() => choose(row.id)}>{row.title} · {row.office_name}</button><State order={row} /></li>)}
      </ul>{children.data.length > 5 && page.controls}</section>}
    {order.reminded_at && <p className="order-reminder" role="status">Последнее напоминание · {stamp.format(new Date(order.reminded_at))} мск</p>}
    <OrderMaterials api={api} order={order} attachments={attachments} select={docs => { setAttachments(docs); setError('') }} onDocuments={setHasDocument} />
    {sent && <p className="notice" role="status">Ответ отправлен постановщику.</p>}
    {order.reply && <section><h3>Ответ исполнителя</h3><p className="order-text">{order.reply}</p>
      {order.completed_at && <small>{stamp.format(new Date(order.completed_at))} мск</small>}</section>}
    {order.can_reply && <label className="field-control">Ответ по поручению<textarea ref={answerField} placeholder="Опишите результат или приложите документ" rows={3} maxLength={1000} value={reply} onChange={e => { setReply(e.target.value); setError('') }} /></label>}
    {error && <p role="alert" className="form-error">{error}</p>}
    <div className="dialog-actions">
      {order.can_delegate && <button className="button" onClick={() => delegate(order)}>Поручить отделению</button>}
      {order.can_remind && <button className="button" disabled={busy} onClick={() => act('remind')}>Напомнить</button>}
      {order.can_reply && order.status === 'assigned' && <button className="button" disabled={busy} onClick={() => act('start')}>Взять в работу</button>}
      {order.can_reply && <button className="button button-primary" disabled={busy} onClick={() => act('complete')}>{busy ? 'Отправляем…' : 'Завершить с ответом'}</button>}
    </div>
  </div></Dialog>
}
