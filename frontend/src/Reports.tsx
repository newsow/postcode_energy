import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Download, FileText, ZoomIn, ZoomOut } from 'lucide-react'
import { ApiError, apiMessage, officeUrl, useApiQuery, type Api } from './backend'
import { type Resource } from './format'
import { Dialog, PanelHeading } from './ui'

type Kind = 'work' | 'energy' | 'heat'
export type ReportEntry = { id: string; kind: Kind; title: string; office_name: string; created_at: string; author: string }
const kinds: Record<Kind, string> = { work: 'Акты работ', energy: 'Расход и начисления', heat: 'Сверки тепла' }
const pageSize = 12

export function CreateReport({ api, officeId, month, resource, heat, onCreated }: {
  api: Api; officeId: string; month: string; resource: Resource; heat: boolean; onCreated?: (report: ReportEntry) => void
}) {
  const navigate = useNavigate()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function create() {
    setBusy(true)
    setError('')
    try {
      const row = await api<ReportEntry>(officeUrl(officeId) + '/reports', { method: 'POST', signal: AbortSignal.timeout(30000),
        body: JSON.stringify({ month: month + '-01', kind: heat ? 'heat' : 'energy', resource: heat ? 'heat' : resource }) })
      if (onCreated) onCreated(row)
      else navigate('/tasks/documents?document=' + encodeURIComponent(row.id))
    } catch (e) { setError(e instanceof ApiError && e.status === 404 ? 'Для этого отделения нет данных по выбранному отчёту. Проверьте ресурс и отчётный месяц.' : apiMessage(e)) }
    finally { setBusy(false) }
  }
  return <div className="create-report"><button className="button" disabled={busy} onClick={create}>
    <FileText size={15} />{busy ? 'Готовим отчёт…' : onCreated ? 'Сформировать и приложить' : 'Сформировать отчёт'}</button>
    {error && <span role="alert" className="form-error">{error}</span>}</div>
}

export function Preview({ api, id, label, close }: { api: Api; id: string; label: string; close: () => void }) {
  const [retry, setRetry] = useState(0)
  const path = '/reports/' + encodeURIComponent(id)
  const pages = useApiQuery(useCallback((signal: AbortSignal) =>
    api<string[]>(path + '/preview', { signal }), [api, path, retry]))
  const [page, setPage] = useState(0)
  const [zoomed, setZoomed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [downloadError, setDownloadError] = useState('')
  const downloadRequest = useRef<AbortController | null>(null)
  useEffect(() => () => downloadRequest.current?.abort(), [])
  async function download() {
    const controller = new AbortController()
    downloadRequest.current = controller
    setBusy(true)
    setDownloadError('')
    try {
      const file = await api<Blob>(path + '/pdf', { signal: controller.signal })
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = label + '-' + id.slice(0, 8) + '.pdf'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (e) {
      if (!controller.signal.aborted) setDownloadError(apiMessage(e))
    } finally { if (!controller.signal.aborted) setBusy(false) }
  }
  return <Dialog title={label} onClose={close}><div className="report-preview">
    <div className="preview-toolbar">
      {pages?.data && pages.data.length > 1 && <nav aria-label="Страницы документа">
        <button className="button" disabled={!page} onClick={() => setPage(n => n - 1)}>Назад</button>
        <span aria-live="polite">{page + 1} из {pages.data.length}</span>
        <button className="button" disabled={page === pages.data.length - 1} onClick={() => setPage(n => n + 1)}>Далее</button>
      </nav>}
      {pages?.data && <button className="button" aria-pressed={zoomed} onClick={() => setZoomed(v => !v)}>
        {zoomed ? <ZoomOut size={15} /> : <ZoomIn size={15} />}{zoomed ? 'Целиком' : 'Крупнее'}</button>}
      <button className="button button-primary" disabled={busy} onClick={download}><Download size={16} />{busy ? 'Готовим PDF…' : 'Скачать PDF'}</button>
    </div>
    {downloadError && <p role="alert">{downloadError}</p>}
    {pages?.error ? <p role="alert">{apiMessage(pages.error)} <button className="button" onClick={() => setRetry(n => n + 1)}>Повторить</button></p>
      : pages?.data?.[page] ? <div key={page} className="report-paper" data-zoomed={zoomed} tabIndex={0} aria-label="Предпросмотр отчёта">
        <img alt={label + ', страница ' + (page + 1)} src={'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(pages.data[page])} />
      </div> : <p role="status">Готовим предпросмотр…</p>}
  </div></Dialog>
}

export function Reports({ api, assignee }: { api: Api; assignee: boolean }) {
  const [params, setParams] = useSearchParams()
  const selected = params.get('document')
  const [kind, setKind] = useState('')
  const [searchText, setSearchText] = useState('')
  const [offset, setOffset] = useState(0)
  const [retry, setRetry] = useState(0)
  const query = useApiQuery(useCallback((signal: AbortSignal) => {
    const search = new URLSearchParams({ limit: String(pageSize + 1), offset: String(offset) })
    if (searchText.trim()) search.set('q', searchText.trim())
    if (kind) search.set('kind', kind)
    return api<ReportEntry[]>('/reports?' + search, { signal })
  }, [api, searchText, kind, offset, retry]))
  const rows = query?.data
  function select(id?: string) {
    setParams(id ? { document: id } : {}, { replace: true })
  }
  return <>
    <section className="panel"><PanelHeading title="Архив документов" end={<div className="filters report-filters">
      <label className="field-control">Поиск<input type="search" maxLength={200} placeholder="Отчёт, отделение или индекс" value={searchText}
        onChange={e => { setSearchText(e.target.value); setOffset(0) }} /></label><label className="field-control">Тип отчёта
      <select value={kind} onChange={e => { setKind(e.target.value); setOffset(0) }}><option value="">Все отчёты</option>
        {Object.entries(kinds).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label></div>} />
      {query?.error ? <p role="alert" className="panel-foot">{apiMessage(query.error)} <button className="button" onClick={() => setRetry(n => n + 1)}>Повторить</button></p>
        : !rows ? <p role="status" className="panel-foot">Загружаем отчёты…</p> : rows.length ? <div className="table-scroll"><table className="data-table">
          <thead><tr><th>Отчёт</th><th>Отделение</th><th>Автор</th><th>Дата</th></tr></thead>
          <tbody>{rows.slice(0, pageSize).map(row => <tr key={row.id}><td><button className="calendar-task-link" onClick={() => select(row.id)}>{row.title}</button></td>
            <td>{row.office_name}</td><td>{row.author}</td><td>{new Date(row.created_at).toLocaleDateString('ru-RU')}</td></tr>)}</tbody>
        </table></div> : <p className="panel-foot">{searchText ? 'По вашему запросу отчётов нет.' : kind ? 'Отчётов этого типа пока нет.' : assignee ? 'После завершения работы здесь появится акт.' :
          'Сформируйте отчёт в карточке отделения. Акты появляются после завершения работ.'}</p>}
      {rows && (offset > 0 || rows.length > pageSize) && <nav className="list-pager" aria-label="Страницы архива">
        <span>Страница {1 + offset / pageSize}</span><button className="button" disabled={!offset} onClick={() => setOffset(offset - pageSize)}>Назад</button>
        <button className="button" disabled={rows.length <= pageSize} onClick={() => setOffset(offset + pageSize)}>Далее</button></nav>}
    </section>
    {selected && <Preview key={selected} api={api} id={selected} label={rows?.find(r => r.id === selected)?.title ?? 'Отчёт'} close={() => select()} />}
  </>
}
