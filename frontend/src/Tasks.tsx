import { CalendarDays, Files, List, Plus } from 'lucide-react'
import { useCallback, useMemo, useState } from 'react'
import { NavLink, useSearchParams } from 'react-router-dom'
import { apiMessage, listAll, useApiQuery, type Api, type Session, type WorkTask } from './backend'
import { Calendar, kindLabel, localDay, localTime, WorkDetail, WorkState, type TaskEntry } from './Calendar'
import { Due, OrderDetail, OrderForm, orderPath, State, statuses, type Order } from './ManagementOrders'
import { dateLabel } from './format'
import { Reports } from './Reports'
import { usePages } from './list-search'
import { AppLink, Dialog, PageTitle } from './ui'

type View = 'list' | 'calendar' | 'documents'

function entryStatus(row: TaskEntry) {
  return row.kind === 'order' ? row.order.status : row.task.result ? 'completed' : 'assigned'
}

export function Tasks({ api, session, view }: { api: Api; session: Session; view: View }) {
  const assignee = session.role === 'engineer' || session.role === 'operator'
  const admin = session.role === 'admin'
  const canIssue = session.role === 'network_manager' || session.role === 'regional_manager'
  const [form, setForm] = useState<Order | 'new' | null>(null)
  const [params, setParams] = useSearchParams()
  const [revision, setRevision] = useState(0)
  const [reportId, setReportId] = useState('')
  const [box, setBox] = useState(session.role === 'network_manager' ? 'outgoing' : 'incoming')
  const [status, setStatus] = useState('')
  const [changed, setChanged] = useState<Order>()
  const calendar = view === 'calendar'
  const loadWork = view !== 'documents' && (assignee || calendar || box === 'scope' || box === 'work')
  const loadOrders = view !== 'documents' && !assignee && !admin && (calendar || box !== 'work')
  const orderBox = calendar ? 'scope' : box
  const orders = useApiQuery(useCallback((signal: AbortSignal) =>
    loadOrders ? listAll<Order>(api, '/management-orders?box=' + orderBox, signal) : Promise.resolve([]),
  [api, loadOrders, orderBox, revision]))
  const work = useApiQuery(useCallback((signal: AbortSignal) =>
    loadWork ? listAll<WorkTask>(api, '/work-tasks', signal) : Promise.resolve([]), [api, loadWork, revision]))
  const orderId = assignee || admin ? null : params.get('order')
  const workId = params.get('work')
  const selected = useApiQuery(useCallback((signal: AbortSignal) => orderId ?
    api<Order>(orderPath(orderId), { signal }) : Promise.resolve(null), [api, orderId, revision]))
  const order = changed?.id === orderId ? changed : selected?.data
  const task = work?.data?.find(row => row.id === workId)
  const entries = useMemo(() => {
    const rows: TaskEntry[] = [
      ...(orders?.data ?? []).map(order => ({ kind: 'order' as const, day: order.due_on, order })),
      ...(work?.data ?? []).map(task => ({ kind: 'work' as const, day: localDay(task.due_at, task.timezone), task })),
    ]
    return rows.sort((a, b) => a.day.localeCompare(b.day) || (a.kind === 'work' && b.kind === 'work' ?
      a.task.due_at.localeCompare(b.task.due_at) : a.kind.localeCompare(b.kind)))
  }, [orders?.data, work?.data])
  const filtered = entries.filter(row => !status || status === entryStatus(row))
    .sort((a, b) => Number(entryStatus(a) === 'completed') - Number(entryStatus(b) === 'completed'))
  const page = usePages(filtered, [box, status], 15)
  const loading = loadWork && !work || loadOrders && !orders
  const failure = orders?.error || work?.error
  function choose(id?: string) {
    setChanged(undefined)
    setForm(null)
    setParams(id ? { order: id } : {})
  }
  function openWork(id: string) { setParams({ work: id }) }
  return <>
    <PageTitle title={admin ? 'Документы' : 'Задачи'}>{canIssue && view !== 'documents' &&
      <button className="button button-primary" onClick={() => setForm('new')}><Plus size={16} />Новое поручение</button>}</PageTitle>
    {!admin && <nav className="task-nav" aria-label="Представление задач">
      <NavLink end to="/tasks"><List size={16} />Список</NavLink>
      <NavLink to="/tasks/calendar"><CalendarDays size={16} />Календарь</NavLink>
      <NavLink to="/tasks/documents"><Files size={16} />Документы</NavLink>
    </nav>}
    {view === 'documents' ? <Reports api={api} assignee={assignee} /> : <>
      {reportId && <p className="notice" role="status">Работа завершена. <AppLink to="/tasks/documents" query={{ document: reportId }}>Открыть акт</AppLink></p>}
      {!!failure && <p className="notice" role="alert">{apiMessage(failure)} <button className="button" onClick={() => setRevision(n => n + 1)}>Повторить</button></p>}
      {calendar ? <>
        {loading && <p role="status">Загружаем календарь…</p>}
        <Calendar showEmpty={!loading && !failure} entries={entries} openWork={openWork} openOrder={choose} />
      </> : <section className="panel">
        <div className="supplier-filters">{!assignee && <label className="field-control">Показать<select value={box} onChange={e => setBox(e.target.value)}>
          <option value="scope">Все задачи</option>{session.role !== 'network_manager' && <option value="incoming">Поручено мне</option>}
          {canIssue && <option value="outgoing">Выданные мной поручения</option>}<option value="work">Работы отделений</option>
        </select></label>}
          <label className="field-control">Статус<select value={status} onChange={e => setStatus(e.target.value)}>
            <option value="">Все статусы</option>{Object.entries(statuses).filter(([key]) => !assignee || key !== 'in_progress').map(([key, title]) =>
              <option key={key} value={key}>{title}</option>)}</select></label>
        </div>
        {loading ? <p className="panel-foot" role="status">Загружаем задачи…</p> : !page.rows.length ? !failure && <p className="panel-foot">По выбранным условиям задач нет.</p> :
          <div className="table-scroll"><table className="data-table"><thead><tr><th>Задача</th><th>{assignee ? 'Отделение' : 'Исполнитель'}</th><th>Срок</th><th>Статус</th></tr></thead>
            <tbody>{page.rows.map(row => {
              if (row.kind === 'order') {
                const item = row.order
                return <tr key={'order-' + item.id}><td><button className="calendar-task-link" onClick={() => choose(item.id)}>{item.title}</button>
                  <small className="table-address">Поручение{item.reminded_at && !item.completed_at ? ' · есть напоминание' : ''}</small></td>
                  <td>{item.assignee_name}<small className="table-address">{item.office_name ?? item.region_name}</small></td>
                  <td><Due order={item} /></td><td><State order={item} /></td></tr>
              }
              const item = row.task
              return <tr key={'work-' + item.id}><td><button className="calendar-task-link" onClick={() => openWork(item.id)}>{item.title}</button>
                <small className="table-address">{kindLabel(item)}</small></td>
                <td>{!assignee && (item.assignee_name ?? item.assignee)}<span className={assignee ? undefined : 'table-address'}>{item.office_name}</span></td>
                <td>{dateLabel(row.day)}<small className="table-address">{localTime(item)} · местное</small></td>
                <td><WorkState task={item} /></td></tr>
            })}</tbody></table></div>}
        {filtered.length > 15 && page.controls}
      </section>}
    </>}
    {form ? <OrderForm key={form === 'new' ? 'new' : form.id} api={api} session={session} parent={form === 'new' ? undefined : form}
      close={() => setForm(null)} saved={id => { setBox('outgoing'); setStatus(''); setRevision(n => n + 1); choose(id) }} /> :
      orderId ? order ? <OrderDetail key={order.id} api={api} session={session} order={order} close={() => choose()} choose={choose}
        delegate={setForm} refresh={row => { setChanged(row); setRevision(n => n + 1) }} /> :
        <Dialog title="Поручение" onClose={() => choose()}><p className="panel-foot" role={selected?.error ? 'alert' : 'status'}>{selected?.error ? apiMessage(selected.error) : 'Загружаем поручение…'}</p></Dialog> :
      workId && (task ? <WorkDetail key={task.id} api={api} open={task} isAssignee={assignee} showOrder={!!orders?.data?.some(row => row.id === task.order_id)} close={() => choose()}
        completed={id => { setReportId(id ?? ''); setRevision(n => n + 1); choose() }} /> :
        <Dialog title="Работа" onClose={() => choose()}><p className="panel-foot">{work?.error ? apiMessage(work.error) : !work ? 'Загружаем работу…' : 'Работа недоступна.'}</p></Dialog>)}
  </>
}
