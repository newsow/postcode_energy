import { useCallback, useState } from 'react'
import { ApiError, apiMessage, listAll, officeUrl, useApiQuery, type Api, type NamedRecord, type OfficeRecord } from './backend'
import { columns, readHeatCsv, type Kind } from './heat-import-csv'
import { OfficePicker } from './OfficePicker'
import { Empty, PageTitle, PanelHeading } from './ui'

interface Contract { id: string; valid_from: string; valid_to: string | null }
type JsonRow = Record<string, unknown>
const object = (value: unknown): value is JsonRow => !!value && typeof value === 'object' && !Array.isArray(value)
const fields: Record<string, string> = {
  points: 'Точки графика', rows: 'Дни ведомости', month: 'Месяц', date: 'Дата',
  valid_from: 'Действует с', valid_to: 'Окончание (исключительно)', tolerance_c: 'Допуск, °C',
  document_ref: 'Документ', delivery_point_id: 'Код точки', delivery_point_name: 'Название точки',
  weather_source: 'Источник погоды', supply_source: 'Источник подачи',
  outdoor_temperature_c: 'На улице, °C', expected_supply_temperature_c: 'По договору, °C', actual_supply_temperature_c: 'Факт, °C',
}
const display = (value: unknown) => typeof value === 'number' || typeof value === 'string' ? String(value) : '—'

function readImport(raw: string, kind: Kind, csv: boolean) {
  let doc: unknown
  if (csv) doc = readHeatCsv(raw, kind, fields)
  else {
    try { doc = JSON.parse(raw) } catch { throw new Error('Не удалось прочитать JSON. Проверьте синтаксис файла.') }
  }
  if (!object(doc)) throw new Error('Ожидается JSON-объект с параметрами документа.')
  const schedule = kind === 'temperature-schedules'
  const rows = doc[schedule ? 'points' : 'rows']
  if (!Array.isArray(rows) || !rows.length) throw new Error(schedule ? 'Добавьте точки в массив points.' : 'Добавьте дни в массив rows.')
  const seen = new Set<string>()
  const records = rows.map((row: unknown, i) => {
    const prefix = csv ? `Строка CSV ${i + 2}. ` : `Строка ${i + 1}. `
    if (!object(row)) throw new Error(prefix + 'Ожидается объект со значениями.')
    for (const key of columns[kind]) {
      if (!(key in row)) throw new Error(prefix + 'Отсутствует поле «' + fields[key] + '».')
    }
    const key = schedule ? String(Number(row.outdoor_temperature_c)) : String(row.date)
    if (seen.has(key)) throw new Error(prefix + (schedule ? 'Наружная температура повторяется.' : 'Дата повторяется.'))
    seen.add(key)
    if (!schedule && typeof doc.month === 'string' && typeof row.date === 'string' && row.date.slice(0, 7) !== doc.month.slice(0, 7)) {
      throw new Error(prefix + 'Дата находится за пределами месяца ведомости.')
    }
    return row
  })
  return { doc, records }
}

function importError(error: unknown) {
  if (!(error instanceof ApiError)) return apiMessage(error)
  if (error.status === 409) {
    if (error.detail === 'Statement dates must be within the contract period' || error.detail === 'Temperature schedule must be within the contract period') return 'Даты выходят за срок действия выбранного договора.'
    return 'Конфликт с сохранёнными данными. Проверьте договор, период графика и точку поставки. Существующая запись сохранена.'
  }
  if (error.status === 422 && Array.isArray(error.detail)) {
    return error.detail.map(item => {
      const loc: unknown[] = Array.isArray(item?.loc) ? item.loc : []
      const path = loc.filter(part => part !== 'body').map(part => typeof part === 'number' ? 'строка ' + (part + 1) : fields[String(part)] ?? String(part))
      return (path.join(' → ') || 'Документ') + ' — ' + (item.type === 'missing' ? 'обязательное поле.' : 'проверьте значение по формату файла.')
    }).join(' ')
  }
  return apiMessage(error)
}

function FileImport({ api, contract, kind }: { api: Api; contract: string; kind: Kind }) {
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const query = useApiQuery(useCallback(async () => {
    if (!file) return null
    const buffer = await file.arrayBuffer()
    let raw: string
    try { raw = new TextDecoder('utf-8', { fatal: true }).decode(buffer) }
    catch { throw new Error('Сохраните файл в кодировке UTF-8.') }
    return readImport(raw, kind, file.name.toLowerCase().endsWith('.csv'))
  }, [file, kind]))
  const preview = query?.data
  async function submit() {
    if (!preview || busy) return
    setBusy(true)
    setError('')
    try {
      const data = await api<{ id: string }>('/contracts/' + encodeURIComponent(contract) + '/' + kind, { method: 'POST', body: JSON.stringify(preview.doc) })
      setResult(data.id)
    } catch (err) { setError(importError(err)) } finally { setBusy(false) }
  }
  return <div className="heat-file">
    <div className="heat-file-select"><label className="field-control">Файл CSV или JSON<input type="file" accept=".csv,.json,text/csv,application/json" disabled={busy}
      onChange={e => { setFile(e.target.files?.[0] ?? null); setResult(''); setError('') }} /></label>
      <a href={'/examples/' + kind + '.csv'} download>Скачать шаблон CSV</a>
      <a href={'/examples/' + kind + '.json'} download>Скачать пример JSON</a></div>
    <p className="panel-foot">Сохраните CSV в UTF-8 и оставьте заголовки из шаблона. Общие параметры можно указать в первой строке данных.</p>
    {!!query?.error && <p role="alert" className="form-error">{query.error instanceof Error ? query.error.message : 'Ошибка чтения файла.'}</p>}
    {file && !query && <p role="status">Читаем файл…</p>}
    {preview && <>
      <h3>Предпросмотр</h3>
      <dl className="heat-import-meta">{Object.entries(preview.doc).filter(([k]) => k in fields && k !== 'points' && k !== 'rows').map(([k, v]) =>
        <div key={k}><dt>{fields[k]}</dt><dd>{display(v)}</dd></div>)}</dl>
      <div className="table-scroll heat-preview"><table className="data-table"><caption className="sr-only">Данные файла</caption><thead>
        <tr><th>Строка</th>{columns[kind].map(key => <th key={key}>{fields[key]}</th>)}</tr></thead><tbody>
        {preview.records.map((row, i) => <tr key={i}><td>{i + 1}</td>{columns[kind].map(key => <td key={key}>{display(row[key])}</td>)}</tr>)}
      </tbody></table></div>
      <div><button className="button button-primary" disabled={busy || !!result} onClick={submit}>{busy ? 'Загружаем…' : 'Загрузить в договор'}</button></div>
    </>}
    {error && <p role="alert" className="form-error">{error}</p>}
    {result && <p role="status" className="notice">Данные приняты. ID записи: {result}. Повтор того же файла сохраняет этот ID.</p>}
  </div>
}

function ContractImport({ api, officeId }: { api: Api; officeId: string }) {
  const [selected, setSelected] = useState('')
  const [kind, setKind] = useState<Kind>('temperature-schedules')
  const query = useApiQuery(useCallback(async (signal: AbortSignal) => {
    const services = await listAll<{ id: string; resource_id: string }>(api, '/office-resources?' + new URLSearchParams({ office_id: officeId }), signal)
    const heat = services.find(row => row.resource_id === 'heat')
    return heat ? listAll<Contract>(api, '/contracts?' + new URLSearchParams({ office_resource_id: heat.id }), signal) : []
  }, [api, officeId]))
  if (!query) return <p className="panel-foot" role="status">Загружаем договоры…</p>
  if (query.error) return <p className="panel-foot" role="alert">{apiMessage(query.error)}</p>
  const contracts = query.data ?? []
  if (!contracts.length) return <Empty title="Нет договора на тепло" description="Для загрузки нужен договор отопления выбранного отделения." />
  const contract = selected || (contracts.length === 1 ? contracts[0].id : '')
  return <div className="heat-import-controls"><div className="filters">
    <label className="field-control">Договор отопления<select value={contract} onChange={e => setSelected(e.target.value)}>
      <option value="" disabled>Выберите договор</option>{contracts.map(row => <option value={row.id} key={row.id}>{row.id} · с {row.valid_from}{row.valid_to ? ' до ' + row.valid_to : ''}</option>)}
    </select></label>
    <label className="field-control">Документ<select value={kind} onChange={e => setKind(e.target.value as Kind)}>
      <option value="temperature-schedules">Договорный график</option><option value="temperature-statements">Месячная ведомость</option></select></label>
    </div>{contract && <FileImport key={contract + kind} api={api} contract={contract} kind={kind} />}</div>
}

function OfficeSelection({ api }: { api: Api }) {
  const [office, setOffice] = useState<OfficeRecord | null>(null)
  const regions = useApiQuery(useCallback((signal: AbortSignal) => listAll<NamedRecord>(api, '/regions', signal), [api]))
  if (!regions) return <p role="status">Загружаем регионы…</p>
  if (regions.error) return <p role="alert">{apiMessage(regions.error)}</p>
  return <>
    <OfficePicker api={api} office={office} change={setOffice} label="Отделение" regions={regions.data ?? []} />
    {office && <ContractImport key={office.id} api={api} officeId={office.id} />}
  </>
}

function AssignedOffice({ api, officeId }: { api: Api; officeId: string }) {
  const office = useApiQuery(useCallback((signal: AbortSignal) => api<OfficeRecord>(officeUrl(officeId), { signal }), [api, officeId]))
  if (!office) return <p role="status">Загружаем отделение…</p>
  if (!office.data) return <p role="alert">{apiMessage(office.error)}</p>
  return <>
    <p>{office.data.name} · {office.data.address}</p>
    <ContractImport key={officeId} api={api} officeId={officeId} />
  </>
}

export function HeatImport({ api, officeId }: { api: Api; officeId?: string }) {
  return <><PageTitle title="Импорт поставки тепла" /><section className="panel heat-import">
    <PanelHeading title="Документы по договору" subtitle="Загрузите договорный график или ведомость суточных измерений." />
    <div className="panel-body">{officeId ? <AssignedOffice api={api} officeId={officeId} /> : <OfficeSelection api={api} />}</div>
  </section></>
}
