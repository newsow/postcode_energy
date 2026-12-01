import { useCallback, useEffect, useState } from 'react'
import { ClipboardList, FileText } from 'lucide-react'
import { Link } from 'react-router-dom'
import { apiMessage, listAll, monthNow, useApiQuery, type Api, type OfficeDirectoryEntry, type WorkTask } from './backend'
import { resources, type Resource } from './format'
import { AssignWork } from './live-offices'
import type { Order } from './ManagementOrders'
import { OfficePicker } from './OfficePicker'
import { CreateReport, Preview, type ReportEntry } from './Reports'
import { Dialog } from './ui'

function ArchivePicker({ api, order, close, choose }: { api: Api; order: Order; close: () => void; choose: (entry: ReportEntry) => void }) {
  const [query, setQuery] = useState('')
  const [offset, setOffset] = useState(0)
  const rows = useApiQuery(useCallback((signal: AbortSignal) => {
    const search = new URLSearchParams({ region_id: order.region_id, q: query.trim(), limit: '11', offset: String(offset) })
    if (order.office_id) search.set('office_id', order.office_id)
    return api<ReportEntry[]>('/reports?' + search, { signal })
  }, [api, order.region_id, order.office_id, query, offset]))
  return <Dialog title="Приложить документ" onClose={close}><div className="form">
    <label>Поиск в архиве<input type="search" value={query} onChange={e => { setQuery(e.target.value); setOffset(0) }} placeholder="Название, отделение или индекс" /></label>
    {!rows ? <p role="status">Загружаем документы…</p> : rows.error ? <p role="alert">{apiMessage(rows.error)}</p> :
      !rows.data?.length ? <p>Документов по выбранным условиям нет.</p> :
      <div className="picker-results">{rows.data.slice(0, 10).map(row => <button key={row.id} type="button" onClick={() => choose(row)}>
        <strong>{row.title}</strong><small>{row.office_name} · {new Date(row.created_at).toLocaleDateString('ru-RU')} · {row.author}</small>
      </button>)}</div>}
    {(offset > 0 || (rows?.data?.length ?? 0) > 10) && <div className="dialog-actions">
      <button className="button" disabled={!offset} onClick={() => setOffset(offset - 10)}>Назад</button>
      <button className="button" disabled={(rows?.data?.length ?? 0) <= 10} onClick={() => setOffset(offset + 10)}>Далее</button>
    </div>}
  </div></Dialog>
}

export function OrderMaterials({ api, order, reportIds, select, onDocuments }: {
  api: Api; order: Order; reportIds: string[]; select: (ids: string[]) => void; onDocuments: (has: boolean) => void
}) {
  const [mode, setMode] = useState<'work' | 'archive' | 'create' | null>(null)
  const [office, setOffice] = useState<OfficeDirectoryEntry | null>(null)
  const [revision, setRevision] = useState(0)
  const [month, setMonth] = useState(monthNow)
  const [kind, setKind] = useState<Resource | 'statement'>('heat')
  const [preview, setPreview] = useState<ReportEntry>()
  const [drafts, setDrafts] = useState<ReportEntry[]>([])
  const materials = useApiQuery(useCallback((signal: AbortSignal) => Promise.all([
    listAll<ReportEntry>(api, '/management-orders/' + encodeURIComponent(order.id) + '/documents', signal),
    listAll<WorkTask>(api, '/work-tasks?' + new URLSearchParams({ order_id: order.id }), signal),
  ]), [api, order.id, order.completed_at, revision]))
  useEffect(() => {
    const refresh = () => setRevision(n => n + 1)
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [])
  const [documents = [], work = []] = materials?.data ?? []
  const hasDocuments = documents.length > 0
  useEffect(() => { onDocuments(hasDocuments) }, [hasDocuments, onDocuments])
  function attach(row: ReportEntry) {
    if (!documents.some(doc => doc.id === row.id) && !reportIds.includes(row.id)) {
      select([...reportIds, row.id])
      setDrafts([...drafts.filter(doc => doc.id !== row.id), row])
    }
    setMode(null)
  }
  const picked = order.office_id ? { id: order.office_id, name: order.office_name ?? 'Отделение', address: '' } : office
  return <section className="order-materials">
    <h3>Работы и документы</h3>
    {!materials ? <p role="status">Загружаем материалы…</p> : materials.error ? <p role="alert">{apiMessage(materials.error)} <button className="button" onClick={() => setRevision(n => n + 1)}>Повторить</button></p> : <>
      {work.map(task => <div className="material-row" key={task.id}><ClipboardList size={17} aria-hidden="true" />
        <div><Link to={'/tasks/calendar?work=' + encodeURIComponent(task.id)}>{task.title}</Link>
          <small>{task.result ? 'Выполнена' : 'Назначена'} · {task.assignee_name ?? task.assignee}</small></div>
      </div>)}
      {documents.map(doc => <div className="material-row" key={doc.id}><FileText size={17} aria-hidden="true" />
        <div><button className="calendar-task-link" onClick={() => setPreview(doc)}>{doc.title}</button><small>{doc.office_name}</small></div>
      </div>)}
      {!work.length && !documents.length && !reportIds.length && <p>Пока нет работ и документов.</p>}
    </>}
    {order.can_reply && <>
      {order.requires_document && <p>Для завершения нужен акт работы или отчёт.</p>}
      {drafts.filter(doc => reportIds.includes(doc.id)).map(doc => <div key={doc.id} className="material-row"><FileText size={17} aria-hidden="true" />
        <div><button className="calendar-task-link" onClick={() => setPreview(doc)}>{doc.title}</button><small>К отправке с ответом</small></div>
        <button className="text-button" onClick={() => select(reportIds.filter(id => id !== doc.id))}>Убрать из ответа</button>
      </div>)}
      <div className="material-actions">
        <button className="button" onClick={() => setMode('work')}>Назначить работу</button>
        <button className="button" onClick={() => setMode('archive')}>Приложить из архива</button>
        <button className="button" onClick={() => setMode('create')}>Создать отчёт</button>
      </div>
    </>}
    {mode === 'archive' && <ArchivePicker api={api} order={order} close={() => setMode(null)} choose={attach} />}
    {mode === 'work' && picked ? <AssignWork api={api} office={picked} orderId={order.id}
      initial={{ title: order.title, reason: order.title, instructions: order.instruction }}
      close={() => setMode(null)} saved={() => { setRevision(n => n + 1); setMode(null) }} /> :
      (mode === 'work' || mode === 'create') && <Dialog title={mode === 'work' ? 'Где выполнить работу' : 'Создать отчёт'} onClose={() => setMode(null)}>
        <div className="form">{order.office_id ? <strong>{order.office_name}</strong> :
          <OfficePicker api={api} label="Отделение" lockedRegion={order.region_id} regions={[{ id: order.region_id, name: order.region_name }]} office={office} change={setOffice} />}
          {mode === 'create' && picked && <>
            <label>Документ<select value={kind} onChange={e => setKind(e.target.value as typeof kind)}>
              {Object.entries(resources).map(([key, r]) => <option key={key} value={key}>Расход и начисления · {r.name}</option>)}
              <option value="statement">Сверка поставки тепла</option>
            </select></label>
            <label>Отчётный месяц<input type="month" value={month} onChange={e => setMonth(e.target.value)} required /></label>
            {month && <CreateReport api={api} officeId={picked.id} month={month} resource={kind === 'statement' ? 'heat' : kind} heat={kind === 'statement'} onCreated={attach} />}
          </>}
        </div></Dialog>}
    {preview && <Preview api={api} id={preview.id} label={preview.title} close={() => setPreview(undefined)} />}
  </section>
}
