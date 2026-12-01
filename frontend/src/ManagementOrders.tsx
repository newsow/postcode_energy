import { useCallback, useMemo, useState, type FormEvent } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { accountRoles, apiMessage, listAll, officeUrl, useApiQuery, type Api, type NamedRecord, type Session } from './backend'
import { RegionField } from './RegionField'
import { dateLabel, regionLabel } from './format'
import { matchesWords, usePages } from './list-search'
import { Badge, Dialog, PageTitle } from './ui'

const statuses = { assigned: 'Назначено', in_progress: 'В работе', completed: 'Выполнено' } as const
type Order = {
  id: string; title: string; instruction: string; issuer_name: string; assignee_name: string
  due_on: string; status: keyof typeof statuses; reply: string | null; reminded_at: string | null
  completed_at: string | null; parent_id: string | null; region_id: string; region_name: string
  office_id: string | null; office_name: string | null; can_reply: boolean; can_remind: boolean; can_delegate: boolean
}
type Recipient = { id: string; name: string; role: 'regional_manager' | 'office_manager'; office_name: string | null; postal_code: string | null }
const orderPath = (id: string) => '/management-orders/' + encodeURIComponent(id)
const moscowDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' })
const stamp = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Moscow' })
function Due({ order }: { order: Order }) {
  const late = order.status !== 'completed' && order.due_on < moscowDay.format(new Date())
  return <span className={late ? 'order-overdue' : undefined}>{dateLabel(order.due_on)}{late && ' · просрочено'}</span>
}
function State({ order }: { order: Order }) {
  return <Badge tone={order.status === 'completed' ? 'green' : order.status === 'in_progress' ? 'blue' : 'gray'}>{statuses[order.status]}</Badge>
}

function OrderForm({ api, session, parent, close, saved }: {
  api: Api; session: Session; parent?: Order; close: () => void; saved: (id: string) => void
}) {
  const network = session.role === 'network_manager'
  const [region, setRegion] = useState('')
  const [level, setLevel] = useState<Recipient['role']>(network ? 'regional_manager' : 'office_manager')
  const [needle, setNeedle] = useState('')
  const [chosen, setChosen] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [attempt, retry] = useState(0)
  const regions = useApiQuery(useCallback((signal: AbortSignal) =>
    network ? listAll<NamedRecord>(api, '/regions', signal) : Promise.resolve([]), [api, network, attempt]))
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
  }, [api, groups, network, region, session.region_id, attempt]))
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
      const row = await api<Order>('/management-orders', { method: 'POST', body: JSON.stringify({
        assignee_id: recipient.id, title: String(values.get('title')).trim(), instruction: String(values.get('instruction')).trim(),
        due_on: values.get('due_on'), parent_id: parent?.id ?? null,
      }) })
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
      <label>Срок исполнения<input type="date" name="due_on" defaultValue={parent?.due_on} required /></label>
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="dialog-actions"><button type="button" className="button" onClick={close}>Отмена</button>
        <button className="button button-primary" disabled={busy || !recipient}>Выдать поручение</button></div>
    </form>
  </Dialog>
}

function OrderDetail({ api, session, order, close, choose, delegate, refresh }: {
  api: Api; session: Session; order: Order; close: () => void; choose: (id: string) => void
  delegate: (parent: Order) => void; refresh: (row: Order) => void
}) {
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const children = useApiQuery(useCallback((signal: AbortSignal) => order.office_id ? Promise.resolve([]) :
    listAll<Order>(api, '/management-orders?' + new URLSearchParams({ parent_id: order.id }), signal), [api, order.id, order.office_id]))
  const page = usePages(children?.data ?? [], [order.id], 5)
  async function act(action: 'start' | 'remind' | 'complete') {
    setBusy(true)
    setError('')
    try {
      const updated = await api<Order>(orderPath(order.id), { method: 'PATCH',
        body: JSON.stringify({ action, ...(action === 'complete' ? { reply: reply.trim() } : {}) }) })
      refresh(updated)
    } catch (e) { setError(apiMessage(e)) } finally { setBusy(false) }
  }
  return <Dialog title={order.title} onClose={close}><div className="order-detail">
    <div><State order={order} /></div>
    <dl className="task-details">
      <div><dt>Постановщик</dt><dd>{order.issuer_name}</dd></div>
      <div><dt>Исполнитель</dt><dd>{order.assignee_name} · {order.office_name ?? order.region_name}</dd></div>
      <div><dt>Срок исполнения</dt><dd><Due order={order} /></dd></div>
    </dl>
    <p className="order-text">{order.instruction}</p>
    {order.office_id && <Link to={officeUrl(order.office_id)}>Открыть отделение</Link>}
    {order.parent_id && session.role !== 'office_manager' && <button className="calendar-task-link" onClick={() => choose(order.parent_id!)}>Исходное поручение</button>}
    {!!children?.error && <p role="alert">{apiMessage(children.error)}</p>}
    {!!children?.data?.length && <section><h3>Поручения отделениям</h3><ul className="order-children">
      {page.rows.map(row => <li key={row.id}><button className="calendar-task-link" onClick={() => choose(row.id)}>{row.title} · {row.office_name}</button><State order={row} /></li>)}
      </ul>{children.data.length > 5 && page.controls}</section>}
    {order.reminded_at && <p className="order-reminder" role="status">Последнее напоминание · {stamp.format(new Date(order.reminded_at))} мск</p>}
    {order.reply && <section><h3>Ответ исполнителя</h3><p className="order-text">{order.reply}</p>
      {order.completed_at && <small>{stamp.format(new Date(order.completed_at))} мск</small>}</section>}
    {order.can_reply && <label className="field-control">Ответ по поручению<textarea rows={3} maxLength={1000} value={reply} onChange={e => setReply(e.target.value)} /></label>}
    {error && <p role="alert" className="form-error">{error}</p>}
    <div className="dialog-actions">
      {order.can_delegate && <button className="button" onClick={() => delegate(order)}>Поручить отделению</button>}
      {order.can_remind && <button className="button" disabled={busy} onClick={() => act('remind')}>Напомнить</button>}
      {order.can_reply && order.status === 'assigned' && <button className="button" disabled={busy} onClick={() => act('start')}>Взять в работу</button>}
      {order.can_reply && <button className="button button-primary" disabled={busy || !reply.trim()} onClick={() => act('complete')}>Завершить с ответом</button>}
    </div>
  </div></Dialog>
}

export function ManagementOrders({ api, session }: { api: Api; session: Session }) {
  const [params, setParams] = useSearchParams()
  const id = params.get('order')
  const [box, setBox] = useState('scope')
  const [status, setStatus] = useState('')
  const [offset, setOffset] = useState(0)
  const [revision, setRevision] = useState(0)
  const [form, setForm] = useState<Order | 'new' | null>(null)
  const [changed, setChanged] = useState<Order | null>(null)
  const size = 10
  const listing = useApiQuery(useCallback((signal: AbortSignal) => {
    const search = new URLSearchParams({ box, limit: String(size + 1), offset: String(offset) })
    if (status) search.set('status', status)
    return api<Order[]>('/management-orders?' + search, { signal })
  }, [api, box, status, offset, revision]))
  const selected = useApiQuery(useCallback((signal: AbortSignal) => id ? api<Order>(orderPath(id), { signal }) : Promise.resolve(null), [api, id, revision]))
  const rows = listing?.data ?? []
  function choose(next?: string) {
    setChanged(null)
    setForm(null)
    setParams(next ? { order: next } : {})
  }
  const order = selected?.data ?? (changed?.id === id ? changed : null)
  return <>
    <PageTitle title="Поручения">{session.role !== 'office_manager' && <button className="button button-primary" onClick={() => setForm('new')}>Новое поручение</button>}</PageTitle>
    <section className="panel"><div className="supplier-filters">
      <label className="field-control">Показать<select value={box} onChange={e => { setBox(e.target.value); setOffset(0) }}>
        <option value="scope">Все доступные</option><option value="incoming">Поручено мне</option>
        {session.role !== 'office_manager' && <option value="outgoing">Выданные мной</option>}</select></label>
      <label className="field-control">Статус<select value={status} onChange={e => { setStatus(e.target.value); setOffset(0) }}>
        <option value="">Все статусы</option>{Object.entries(statuses).map(([v, label]) => <option key={v} value={v}>{label}</option>)}</select></label>
    </div>
    {listing?.error ? <p className="panel-foot" role="alert">{apiMessage(listing.error)} <button className="button" onClick={() => setRevision(n => n + 1)}>Повторить</button></p> :
      !listing ? <p className="panel-foot" role="status">Загружаем поручения…</p> : !rows.length ? <p className="panel-foot">Поручений по выбранным условиям нет.</p> :
      <div className="table-scroll"><table className="data-table"><thead><tr><th>Тема</th><th>Исполнитель</th><th>Срок</th><th>Статус</th></tr></thead>
        <tbody>{rows.slice(0,size).map(row => <tr key={row.id}><td><button className="calendar-task-link" onClick={() => choose(row.id)}>{row.title}</button>
          {row.reminded_at && row.status !== 'completed' && <small className="table-address">Есть напоминание</small>}</td>
          <td>{row.assignee_name}<small className="table-address">{row.office_name ?? row.region_name}</small></td>
          <td><Due order={row} /></td><td><State order={row} /></td></tr>)}</tbody></table></div>}
    {(offset > 0 || rows.length > size) && <nav className="list-pager" aria-label="Страницы поручений"><span>Страница {1 + offset / size}</span>
      <button className="button" disabled={!offset} onClick={() => setOffset(offset - size)}>Назад</button>
      <button className="button" disabled={rows.length <= size} onClick={() => setOffset(offset + size)}>Далее</button></nav>}</section>
    {form ? <OrderForm key={form === 'new' ? 'new' : form.id} api={api} session={session} parent={form === 'new' ? undefined : form}
      close={() => setForm(null)} saved={next => { setOffset(0); setBox('scope'); setStatus(''); setRevision(n => n + 1); choose(next) }} />
      : id && (order ? <OrderDetail key={order.id} {...{ api, session, order, choose }} close={() => choose()} delegate={setForm}
        refresh={row => { setChanged(row); setRevision(n => n + 1) }} />
        : <Dialog title="Поручение" onClose={() => choose()}><p className="panel-foot" role={selected?.error ? 'alert' : 'status'}>{selected?.error ? apiMessage(selected.error) : 'Загружаем поручение…'}</p></Dialog>)}
  </>
}
