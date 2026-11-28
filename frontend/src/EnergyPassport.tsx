import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { ApiError, apiMessage, monthNow, officeUrl, useApiQuery, type Api, type OfficeRecord } from './backend'
import { AppLink, Badge, PanelHeading } from './ui'

const kinds = {
  external_walls: 'Наружная стена', windows: 'Окно', doors: 'Дверь',
  upper_boundary: 'Верхнее перекрытие', lower_boundary: 'Нижнее перекрытие', adjacent_walls: 'Смежная стена',
}
const environments = {
  outdoor: 'Наружный воздух', ground: 'Грунт', unheated_basement: 'Неотапливаемый подвал',
  heated_adjacent: 'Соседнее помещение с той же температурой', other: 'Другая среда',
}
const sources = { observed: 'Паспорт или проект здания', estimated: 'Расчётная оценка', synthetic: 'Демонстрационные данные' }
const fieldLabels: Record<string, string> = {
  boundary: 'граница отапливаемого объёма', closed_envelope: 'подтверждение замкнутой оболочки',
  heated_volume_m3: 'отапливаемый объём', fragments: 'фрагменты оболочки',
  upper_boundary: 'верхняя граница оболочки', lower_boundary: 'нижняя граница оболочки',
  vertical_boundary: 'вертикальные ограждения',
  area_m2: 'площадь', resistance_m2_c_w: 'сопротивление теплопередаче',
  environment: 'среда за ограждением', temperature_factor: 'температурный коэффициент',
}

type Fragment = {
  kind: keyof typeof kinds
  label: string | null
  area_m2: string | null
  resistance_m2_c_w: string | null
  environment: keyof typeof environments | null
  temperature_factor: string | null
}
type Passport = {
  source: keyof typeof sources
  document_reference: string | null
  boundary: 'office' | 'building' | null
  closed_envelope: boolean
  heated_volume_m3: string | null
  cooling: boolean | null
  electric_heating: boolean | null
  fragments: Fragment[]
}
type Activity = {
  working_days: number | null
  open_hours: string | null
  staff_days: number | null
  visitors: number | null
}
type Version = { version: number; author: string | null; updated_at: string | null; can_edit: boolean }
type PassportResult = Version & {
  passport: Passport; ready: boolean; missing_fields: string[]; recalculate_months: string[]
  available_operators: { id: string; login: string }[]; can_request_completion: boolean
  completion_request: { assignee_id: string; assignee: string; requested_at: string } | null
}
type ActivityResult = Version & { activity: Activity }

const blank = (value: string) => value.trim() || null
const emptyFragment: Fragment = { kind: 'external_walls', label: null, area_m2: null, resistance_m2_c_w: null, environment: null, temperature_factor: null }

function inputError(error: unknown) {
  return error instanceof ApiError && error.status === 409
    ? 'Версия изменилась или действие недоступно для выбранного месяца. Обновите страницу.'
    : apiMessage(error)
}

function VersionNote({ item }: { item: Version }) {
  if (!item.version) return <p>Версия ещё не сохранена. Если есть готовые данные, они показаны в форме.</p>
  const updated = item.updated_at ? new Date(item.updated_at).toLocaleString('ru-RU') : null
  return <p>Версия {item.version}{updated && ` · ${updated}`}{item.author && ` · ${item.author}`}</p>
}

function FlagField({ label, value, onChange }: { label: string; value: boolean | null; onChange: (value: boolean | null) => void }) {
  return <label>{label}<select value={value == null ? '' : String(value)}
    onChange={event => onChange(event.target.value ? event.target.value === 'true' : null)}>
    <option value="">Неизвестно</option><option value="true">Есть</option><option value="false">Нет</option>
  </select></label>
}

const detailsFields = {
  area_m2: 'Общая площадь, м²', heated_area_m2: 'Отапливаемая площадь, м²', floors: 'Этажность',
  work_schedule: 'Режим работы', timezone: 'Часовой пояс', placement_type: 'Размещение',
}
const detailsKeys = Object.keys(detailsFields) as (keyof typeof detailsFields)[]
const placements = { detached: 'Отдельно стоящее', embedded: 'Встроенное помещение' }

function OfficeDetailsForm({ api, url, office, canEdit }: { api: Api; url: string; office: OfficeRecord; canEdit: boolean }) {
  const [saved, setSaved] = useState(office)
  const [draft, setDraft] = useState<Partial<Record<keyof typeof detailsFields, string>>>({})
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState({ message: '', error: false })
  const placement = draft.placement_type ?? saved.placement_type ?? ''
  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const updates = Object.fromEntries(Object.entries(draft).map(([key, value]) => [key, blank(value)]))
      const response = await api<OfficeRecord>(url + '/passport-details', { method: 'PATCH', body: JSON.stringify(updates) })
      setSaved(response)
      setDraft({})
      setFeedback({ message: 'Характеристики отделения сохранены.', error: false })
    } catch (error) {
      setFeedback({ message: error instanceof ApiError && error.status === 422
        ? 'Проверьте площади и часовой пояс. Отапливаемая площадь не может превышать общую.' : apiMessage(error), error: true })
    } finally { setBusy(false) }
  }
  return <section className="panel"><PanelHeading title="Характеристики отделения" />
    <form className="form panel-body" onSubmit={save}>
      <fieldset className="energy-fields" disabled={!canEdit || busy}><div className="energy-grid">
        {detailsKeys.map(key => {
          const value = draft[key] ?? saved[key] ?? ''
          const update = (text: string) => setDraft(old => ({ ...old, [key]: text }))
          const numeric = key === 'area_m2' || key === 'heated_area_m2' || key === 'floors'
          return <label key={key}>{detailsFields[key]}
            {key === 'placement_type' ? <select value={placement} onChange={event => update(event.target.value)}>
              <option value="">Неизвестно</option>
              {Object.entries(placements).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              {saved.placement_type && !(saved.placement_type in placements) && <option>{saved.placement_type}</option>}
            </select> : <input type={numeric ? 'number' : 'text'} min={key === 'floors' ? 1 : numeric ? 0 : undefined}
              step={key === 'floors' ? 1 : 'any'} required={key === 'timezone'} maxLength={key === 'work_schedule' ? 2000 : 80}
              placeholder={key === 'timezone' ? 'Europe/Moscow' : undefined}
              value={value} onChange={event => update(event.target.value)} />}
          </label>
        })}
      </div>{canEdit && <div className="dialog-actions">
        <button className="button button-primary" type="submit" disabled={!Object.keys(draft).length}>Сохранить характеристики</button>
      </div>}</fieldset>
      {feedback.message && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
    </form></section>
}

export function PassportRequestNotice({ api, officeId }: { api: Api; officeId: string }) {
  const [poll, setPoll] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setPoll(value => value + 1), 20000)
    return () => window.clearInterval(timer)
  }, [])
  const query = useApiQuery(useCallback((signal: AbortSignal) =>
    api<PassportResult>(officeUrl(officeId) + '/thermal-passport', { signal }), [api, officeId, poll]))
  if (!query?.data?.completion_request) return null
  return <p className="notice" role="status">Руководитель просит заполнить недостающие поля. <AppLink to="/passport">Открыть паспорт</AppLink></p>
}

function PassportForm({ api, url, initial, initialMonth }: { api: Api; url: string; initial: PassportResult; initialMonth?: string }) {
  const [current, setCurrent] = useState(initial)
  const [draft, setDraft] = useState(initial.passport)
  const [month, setMonth] = useState(initialMonth || initial.recalculate_months.at(-1)?.slice(0, 7) || monthNow())
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState({ message: '', error: false })
  const [assignee, setAssignee] = useState(initial.completion_request?.assignee_id ?? initial.available_operators?.[0]?.id ?? '')
  const [requestFeedback, setRequestFeedback] = useState({ message: '', error: false })
  async function requestCompletion(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      setCurrent(await api<PassportResult>(url + '/thermal-passport/completion-request', {
        method: 'POST', body: JSON.stringify({ assignee_id: assignee }),
      }))
      setRequestFeedback({ message: 'Запрос отправлен сотруднику.', error: false })
    } catch (error) { setRequestFeedback({ message: inputError(error), error: true }) }
    finally { setBusy(false) }
  }
  function update<K extends keyof Passport>(key: K, value: Passport[K]) {
    setDraft(old => ({ ...old, [key]: value }))
  }
  function updateFragment(index: number, value: Partial<Fragment>) {
    setDraft(old => ({ ...old, fragments: old.fragments.map((part, position) => position === index ? { ...part, ...value } : part) }))
  }
  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const response = await api<PassportResult>(url + '/thermal-passport', {
        method: 'PUT', body: JSON.stringify({ base_version: current.version, passport: draft }),
      })
      setCurrent(response)
      setDraft(response.passport)
      setRequestFeedback({ message: '', error: false })
      setFeedback({ message: 'Паспорт сохранён.', error: false })
    } catch (error) { setFeedback({ message: inputError(error), error: true }) }
    finally { setBusy(false) }
  }
  async function recalculate() {
    setBusy(true)
    try {
      await api(url + '/analytics/recalculate', { method: 'POST', body: JSON.stringify({ month: month + '-01' }) })
      setFeedback({ message: 'Расчёт за выбранный месяц обновлён.', error: false })
    } catch (error) { setFeedback({ message: inputError(error), error: true }) }
    finally { setBusy(false) }
  }
  return <>
    <section className="panel energy-passport">
      <PanelHeading title="Теплотехнический паспорт" end={<div className="energy-passport-actions">
        {current.can_request_completion && !current.ready && current.available_operators.length > 0 &&
          <form className="form energy-passport-request" onSubmit={requestCompletion}>
            <select aria-label="Кому отправить запрос" value={assignee} onChange={e => setAssignee(e.target.value)}>
              {current.available_operators.map(operator => <option key={operator.id} value={operator.id}>{operator.login}</option>)}
            </select>
            <button className="button" type="submit" disabled={busy || !assignee || assignee === current.completion_request?.assignee_id}>
              Попросить заполнить паспорт
            </button>
          </form>}
        <Badge tone={current.ready ? 'green' : 'gray'}>
          {current.ready ? 'Паспорт готов к расчёту' : 'Паспорт требует уточнения'}
        </Badge>
      </div>} />
      {current.can_request_completion && !current.ready && !current.available_operators.length &&
        <p className="panel-foot">К отделению ещё не привязана учётная запись сотрудника.</p>}
      {requestFeedback.message && <p className="panel-foot" role={requestFeedback.error ? 'alert' : 'status'}>{requestFeedback.message}</p>}
      {current.completion_request && <p className="panel-foot" role="status">{current.can_request_completion
        ? `Запрос на заполнение у сотрудника ${current.completion_request.assignee}`
        : 'Руководитель просит заполнить недостающие поля.'}</p>}
      <form className="form panel-body" onSubmit={save}>
        <VersionNote item={current} />
        <p>Источник сохранённых данных · {sources[current.passport.source]}</p>
        {!!current.missing_fields.length && <div>
          <p id="passport-missing-label">Уточнить в сохранённом паспорте:</p>
          <ol className="energy-missing" aria-labelledby="passport-missing-label">
            {current.missing_fields.map(field => {
              const [, index, partField] = field.split('.')
              return <li key={field}>{partField ? `Фрагмент ${Number(index) + 1} - ${fieldLabels[partField]}` : fieldLabels[field]}</li>
            })}
          </ol>
        </div>}
        <fieldset className="energy-fields" disabled={!current.can_edit || busy}>
          <div className="energy-grid">
            <label>Источник<select value={draft.source} onChange={e => update('source', e.target.value as Passport['source'])}>
              {Object.entries(sources).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
            </select></label>
            <label>Реквизиты документа<input value={draft.document_reference ?? ''} maxLength={500}
              onChange={e => update('document_reference', e.target.value || null)} /></label>
            <label>Отапливаемый объём, м³<input type="number" min="0.000001" step="any" value={draft.heated_volume_m3 ?? ''}
              onChange={e => update('heated_volume_m3', blank(e.target.value))} /></label>
            <label>Граница объёма<select value={draft.boundary ?? ''} onChange={e => update('boundary', (e.target.value || null) as Passport['boundary'])}>
              <option value="">Неизвестно</option><option value="office">Отделение</option><option value="building">Здание целиком</option>
            </select></label>
            <FlagField label="Кондиционер" value={draft.cooling} onChange={value => update('cooling', value)} />
            <FlagField label="Штатное электроотопление" value={draft.electric_heating} onChange={value => update('electric_heating', value)} />
          </div>
          <label className="energy-check"><input type="checkbox" checked={draft.closed_envelope}
            onChange={e => update('closed_envelope', e.target.checked)} />Перечислены все фрагменты замкнутой оболочки</label>
          {draft.fragments.map((part, index) => (
            <fieldset className="energy-fragment" key={index}>
              <legend>Фрагмент {index + 1}</legend>
              <div className="energy-grid">
                <label>Тип фрагмента<select value={part.kind} onChange={e => updateFragment(index, { kind: e.target.value as Fragment['kind'] })}>
                  {Object.entries(kinds).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
                </select></label>
                <label>Название фрагмента<input value={part.label ?? ''} maxLength={120} onChange={e => updateFragment(index, { label: e.target.value || null })} /></label>
                <label>Площадь, м²<input type="number" min="0.000001" step="any" value={part.area_m2 ?? ''}
                  onChange={e => updateFragment(index, { area_m2: blank(e.target.value) })} /></label>
                <label>Приведённое сопротивление, м²·°C/Вт<input type="number" min="0.000001" step="any" value={part.resistance_m2_c_w ?? ''}
                  onChange={e => updateFragment(index, { resistance_m2_c_w: blank(e.target.value) })} /></label>
                <label>Среда за ограждением<select value={part.environment ?? ''}
                  onChange={e => updateFragment(index, { environment: (e.target.value || null) as Fragment['environment'] })}>
                  <option value="">Неизвестно</option>{Object.entries(environments).map(([key, text]) => <option key={key} value={key}>{text}</option>)}
                </select></label>
                <label>Температурный коэффициент<input type="number" min="0" step="any" value={part.temperature_factor ?? ''}
                  placeholder="Из теплотехнического расчёта" onChange={e => updateFragment(index, { temperature_factor: blank(e.target.value) })} /></label>
              </div>
              {current.can_edit && <button type="button" className="button" onClick={() => update('fragments', draft.fragments.filter((_, position) => index !== position))}>Убрать фрагмент {index + 1}</button>}
            </fieldset>
          ))}
          {current.can_edit && <div className="dialog-actions">
            <button type="button" className="button" disabled={draft.fragments.length >= 100} onClick={() => update('fragments', [...draft.fragments, emptyFragment])}>Добавить фрагмент</button>
            <button className="button button-primary" type="submit">Сохранить паспорт</button>
          </div>}
        </fieldset>
      </form>
    </section>
    <ActivityPanel api={api} url={url} month={month} setMonth={setMonth} />
    {current.can_edit && current.recalculate_months.includes(month + '-01') &&
      <section className="panel"><div className="panel-body"><button className="button button-primary" type="button" disabled={busy}
        onClick={recalculate}>Пересчитать выбранный месяц</button></div></section>}
    {feedback.message && <p className="notice" role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
  </>
}

function ActivityPanel({ api, url, month, setMonth }: { api: Api; url: string; month: string; setMonth: (value: string) => void }) {
  const path = url + '/analytics-activity?month=' + month + '-01'
  const query = useApiQuery(useCallback((signal: AbortSignal) => api<ActivityResult>(path, { signal }), [api, path]))
  return <section className="panel">
    <PanelHeading title="Активность за месяц" />
    <div className="form panel-body">
      <label>Месяц активности<input type="month" value={month} onChange={e => { if (e.target.value) setMonth(e.target.value) }} /></label>
      {query?.error ? <p role="alert">{apiMessage(query.error)}</p>
        : query?.data ? <ActivityForm key={month} api={api} path={path} initial={query.data} />
          : <p role="status">Загружаем активность…</p>}
    </div>
  </section>
}

function ActivityForm({ api, path, initial }: { api: Api; path: string; initial: ActivityResult }) {
  const [current, setCurrent] = useState(initial)
  const [draft, setDraft] = useState(initial.activity)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState({ message: '', error: false })
  async function save(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    try {
      const response = await api<ActivityResult>(path, {
        method: 'PUT', body: JSON.stringify({ base_version: current.version, activity: draft }),
      })
      setCurrent(response)
      setDraft(response.activity)
      setFeedback({ message: 'Активность сохранена.', error: false })
    } catch (error) { setFeedback({ message: inputError(error), error: true }) }
    finally { setBusy(false) }
  }
  const fields = { working_days: 'Рабочие дни', open_hours: 'Часы работы', staff_days: 'Человеко-дни сотрудников', visitors: 'Посетители' } as const
  return <form className="form" onSubmit={save}>
    <VersionNote item={current} />
    <fieldset className="energy-fields" disabled={!current.can_edit || busy}>
      <div className="energy-grid">{(Object.keys(fields) as (keyof Activity)[]).map(key => (
        <label key={key}>{fields[key]}<input type="number" min="0" step={key === 'open_hours' ? 'any' : '1'}
          value={draft[key] ?? ''} onChange={e => {
            const value = blank(e.target.value)
            setDraft(old => ({ ...old, [key]: value === null || key === 'open_hours' ? value : Number(value) }))
          }} /></label>
      ))}</div>
      {current.can_edit && <div className="dialog-actions"><button className="button button-primary" type="submit">Сохранить активность</button></div>}
    </fieldset>
    {feedback.message && <p role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
  </form>
}

export function EnergyPassportPanel({ api, officeId, initialMonth }: { api: Api; officeId: string; initialMonth?: string }) {
  const url = officeUrl(officeId)
  const query = useApiQuery(useCallback((signal: AbortSignal) => api<PassportResult>(url + '/thermal-passport', { signal }), [api, url]))
  const office = useApiQuery(useCallback((signal: AbortSignal) => api<OfficeRecord>(url, { signal }), [api, url]))
  if (query?.error) return <p className="notice" role="alert">Теплотехнический паспорт недоступен.</p>
  if (!query?.data) return <p role="status">Загружаем теплотехнический паспорт…</p>
  return <>
    {office?.data ? <OfficeDetailsForm key={officeId} api={api} url={url} office={office.data} canEdit={query.data.can_edit} />
      : <p role={office?.error ? 'alert' : 'status'}>{office?.error ? 'Характеристики отделения недоступны.' : 'Загружаем характеристики…'}</p>}
    <PassportForm key={officeId} api={api} url={url} initial={query.data} initialMonth={initialMonth} />
  </>
}
