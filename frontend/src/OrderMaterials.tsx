import { useCallback, useEffect, useState } from 'react'
import { ClipboardList, FileText } from 'lucide-react'
import { Link } from 'react-router-dom'
import { apiMessage, asMonth, listAll, monthNow, useApiQuery, type AnalysisPeriod, type Api, type OfficeDirectoryEntry, type WorkTask } from './backend'
import { resources, type Resource } from './format'
import { AssignWork } from './live-offices'
import type { Order } from './ManagementOrders'
import { OfficePicker } from './OfficePicker'
import { CreateReport, Preview, type ReportEntry } from './Reports'
import { Dialog } from './ui'

function ArchivePicker({ api, order, close, choose, create }: { api: Api; order: Order; close: () => void; choose: (entry: ReportEntry) => void; create: () => void }) {
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const [attempt, retry] = useState(0)
  const rows = useApiQuery(useCallback((signal: AbortSignal) => {
    const search = new URLSearchParams({ region_id: order.region_id, q: query.trim(), limit: '11', offset: String(offset) })
    if (order.office_id) search.set('office_id', order.office_id)
    return api<ReportEntry[]>('/reports?' + search, { signal })
  }, [api, order.region_id, order.office_id, query, offset, attempt]), 30000)
  return <Dialog title="Приложить документ" onClose={close}><div className="form">
    <label>Поиск в архиве<input type="search" value={query} onChange={e => { setQuery(e.target.value); setOffset(0) }} placeholder="Название, отделение или индекс" /></label>
    {!rows ? <p role="status">Загружаем документы…</p> : rows.error ? <p role="alert">{apiMessage(rows.error)} <button className="button" onClick={() => retry(n => n + 1)}>Повторить</button></p> :
      !rows.data?.length ? <div className="archive-empty"><p>{query ? 'По этому запросу документов нет.' : 'В архиве по этому поручению пока нет документов.'}</p>
        <button type="button" className="button" onClick={create}>Создать отчёт по отделению</button></div> :
      <div className="picker-results">{rows.data.slice(0, 10).map(row => <button key={row.id} type="button" onClick={() => choose(row)}>
        <strong>{row.title}</strong><small>{row.office_name} · {new Date(row.created_at).toLocaleDateString('ru-RU')} · {row.author}</small>
      </button>)}</div>}
    {(offset > 0 || (rows?.data?.length ?? 0) > 10) && <div className="dialog-actions">
      <button className="button" disabled={!offset} onClick={() => setOffset(offset - 10)}>Назад</button>
      <button className="button" disabled={(rows?.data?.length ?? 0) <= 10} onClick={() => setOffset(offset + 10)}>Далее</button>
    </div>}
  </div></Dialog>
}

function ReportFields({ api, officeId, attach }: { api: Api; officeId: string; attach: (doc: ReportEntry) => void }) {
  const periods = useApiQuery(useCallback((signal: AbortSignal) =>
    api<AnalysisPeriod[]>('/analysis-periods?' + new URLSearchParams({ office_id: officeId }), { signal }), [api, officeId]), 30000)
  const [chosenKind, setKind] = useState<Resource | 'statement'>()
  const [chosenMonth, setMonth] = useState<string>()
  const rows = periods?.data ?? []
  const kind = chosenKind ?? (Object.keys(resources) as Resource[]).find(resource => rows.some(row => row.resource === resource)) ?? 'heat'
  const resource = kind === 'statement' ? 'heat' : kind
  const latest = rows.filter(row => row.resource === resource).map(asMonth).filter(month => month !== null).sort().at(-1)
  const month = chosenMonth ?? latest ?? monthNow()
  return <>
    <label>Документ<select value={kind} onChange={event => { setKind(event.target.value as typeof kind); setMonth(undefined) }}>
      {Object.entries(resources).map(([key, r]) => <option key={key} value={key}>Расход и начисления · {r.name}</option>)}
      <option value="statement">Сверка поставки тепла</option>
    </select></label>
    <label>Отчётный месяц<input type="month" value={month} onChange={event => setMonth(event.target.value)} required /></label>
    {!periods && !chosenMonth && <p role="status">Ищем последний месяц с данными…</p>}
    {!month ? <p>Выберите месяц для отчёта.</p> :
      <CreateReport api={api} officeId={officeId} month={month} resource={resource} heat={kind === 'statement'} onCreated={attach} />}
  </>
}

export function OrderMaterials({ api, order, attachments, select, onDocuments }: {
  api: Api; order: Order; attachments: ReportEntry[]; select: (docs: ReportEntry[]) => void; onDocuments: (has: boolean | undefined) => void
}) {
  const [mode, setMode] = useState<'work' | 'archive' | 'create' | null>(null)
  const [office, setOffice] = useState<OfficeDirectoryEntry | null>(null)
  const [revision, setRevision] = useState(0)
  const [preview, setPreview] = useState<ReportEntry>()
  const [notice, setNotice] = useState('')
  const files = useApiQuery(useCallback((signal: AbortSignal) =>
    listAll<ReportEntry>(api, '/management-orders/' + encodeURIComponent(order.id) + '/documents', signal),
    [api, order.id, order.completed_at, revision]), 30000)
  const tasks = useApiQuery(useCallback((signal: AbortSignal) =>
    listAll<WorkTask>(api, '/work-tasks?' + new URLSearchParams({ order_id: order.id }), signal),
    [api, order.id, revision]), 30000)
  useEffect(() => {
    const refresh = () => setRevision(n => n + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const documents = files?.data ?? []
  const work = tasks?.data ?? []
  const hasDocuments = files?.data && documents.length > 0
  useEffect(() => { onDocuments(hasDocuments) }, [hasDocuments, onDocuments])
  function attach(row: ReportEntry) {
    if (!documents.some(doc => doc.id === row.id) && !attachments.some(doc => doc.id === row.id)) {
      select([...attachments, row])
      setNotice('Документ добавлен. Нажмите «Завершить с ответом», чтобы отправить его постановщику.')
    } else {
      setNotice('Этот документ уже приложен.')
    }
    setMode(null)
  }
  const picked = order.office_id ? { id: order.office_id, name: order.office_name ?? 'Отделение', address: '' } : office
  return <section className="order-materials">
    <h3>Работы и документы</h3>
    {(!tasks || !files) && <p role="status">Загружаем материалы…</p>}
    {!!(files?.error || tasks?.error) && <p role="alert">{files?.error ? 'Не удалось загрузить документы.' : 'Не удалось загрузить работы.'} <button className="button" onClick={() => setRevision(n => n + 1)}>Повторить</button></p>}
    {work.map(task => <div className="material-row" key={task.id}><ClipboardList size={17} aria-hidden="true" />
      <div><Link to={'/tasks/calendar?work=' + encodeURIComponent(task.id)}>{task.title}</Link>
        <small>{task.result ? 'Выполнена' : 'Назначена'} · {task.assignee_name ?? task.assignee}</small></div>
    </div>)}
    {documents.map(doc => <div className="material-row" key={doc.id}><FileText size={17} aria-hidden="true" />
      <div><button className="calendar-task-link" onClick={() => setPreview(doc)}>{doc.title}</button><small>{doc.office_name}</small></div>
    </div>)}
    {hasDocuments === false && !attachments.length && !work.length && <p>Пока нет приложенных документов.</p>}
    {order.can_reply && <>
      {notice && <p className="notice" role="status">{notice}</p>}
      {attachments.map(doc => <div key={doc.id} className="material-row"><FileText size={17} aria-hidden="true" />
        <div><button className="calendar-task-link" onClick={() => setPreview(doc)}>{doc.title}</button><small>К отправке с ответом</small></div>
        <button className="text-button" onClick={() => { select(attachments.filter(row => row.id !== doc.id)); setNotice('Документ убран из ответа.') }}>Убрать из ответа</button>
      </div>)}
      <div className="material-actions">
        <button className="button" onClick={() => setMode('work')}>Назначить работу</button>
        <button className="button" onClick={() => setMode('archive')}>Приложить из архива</button>
        <button className="button" onClick={() => setMode('create')}>Создать отчёт</button>
      </div>
    </>}
    {mode === 'archive' && <ArchivePicker api={api} order={order} close={() => setMode(null)} choose={attach} create={() => setMode('create')} />}
    {mode === 'work' && picked ? <AssignWork api={api} office={picked} orderId={order.id}
      initial={{ title: order.title, reason: order.title, instructions: order.instruction }}
      close={() => setMode(null)} saved={() => { setRevision(n => n + 1); setMode(null) }} /> :
      (mode === 'work' || mode === 'create') && <Dialog title={mode === 'work' ? 'Где выполнить работу' : 'Создать отчёт'} onClose={() => setMode(null)}>
        <div className="form">{order.office_id ? <strong>{order.office_name}</strong> :
          <OfficePicker api={api} label="Отделение" lockedRegion={order.region_id} regions={[{ id: order.region_id, name: order.region_name }]} office={office} change={setOffice} />}
          {mode === 'create' && picked && <ReportFields key={picked.id} api={api} officeId={picked.id} attach={attach} />}
        </div></Dialog>}
    {preview && <Preview api={api} id={preview.id} label={preview.title} close={() => setPreview(undefined)} />}
  </section>
}
