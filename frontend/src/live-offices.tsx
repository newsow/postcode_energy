import { useCallback, useState } from 'react'
import type { FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import { apiMessage, decimalText, listAll, monthLabel, officeUrl, useApiQuery, workKinds } from './backend'
import type { Api, FieldDefinition, FieldValues, NamedRecord, OfficeRecord, Session } from './backend'
import { AnalysisFilters, AnalyticsPanel, loadPeriod, MonthFields, PeriodComparison, useAnalysisFilters } from './office-analysis'
import { AppLink, Dialog, Empty, PageTitle, PanelHeading } from './ui'

export function useDirectory(api: Api, region?: string) {
  const load = useCallback((signal: AbortSignal) => Promise.all([
    listAll<OfficeRecord>(api, region ? `/offices?${new URLSearchParams({ region_id: region })}` : '/offices', signal),
    listAll<NamedRecord>(api, '/regions', signal),
  ]), [api, region])
  return useApiQuery(load)
}

export function OfficeRegistry({ api, session }: { api: Api; session: Session }) {
  const [region, setRegion] = useState(session.region_id ?? '')
  const [search, setSearch] = useState('')
  const result = useDirectory(api)
  const [offices, regions] = result?.data ?? [[], []]
  const names = new Map(regions.map((item) => [item.id, item.name]))
  const needle = search.trim().toLocaleLowerCase('ru')
  const visible = offices.filter((office) => (!region || region === office.region_id) &&
    [office.name, office.address, office.postal_code].some((value) => value?.toLocaleLowerCase('ru').includes(needle)))
  const scoped = session.role === 'regional_manager'
  return <>
    <PageTitle title="Отделения" context={scoped ? names.get(session.region_id ?? '') ?? 'Ваш регион' : 'Реестр почтовых отделений'} />
    <section className="panel directory">
      <div className="directory-filters live-directory-filters">
        {!scoped && <label className="field-control">Регион<select value={region} onChange={(event) => setRegion(event.target.value)}>
          <option value="">Все регионы</option>{regions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>}
        <label className="field-control">Поиск отделения<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Название, адрес или индекс" /></label>
      </div>
      <div className="directory-list" aria-label="Список отделений" tabIndex={0}>
        {!result ? <p className="panel-foot" role="status">Загружаем отделения…</p> : result.error ? <p className="panel-foot" role="alert">{apiMessage(result.error)}</p>
          : !offices.length ? <Empty title="Отделений пока нет" description="Отделения появятся здесь, когда администратор добавит их в реестр." />
          : !visible.length ? <Empty title="Отделения не найдены" description="Проверьте выбранный регион или строку поиска." />
          : <table className="data-table"><thead><tr><th>Отделение</th><th>Регион</th><th>Адрес</th></tr></thead><tbody>
            {visible.map((office) => <tr key={office.id}><td><AppLink to={officeUrl(office.id)}>{office.name}</AppLink></td><td>{names.get(office.region_id) ?? '—'}</td><td>{office.address}</td></tr>)}
          </tbody></table>}
      </div>
    </section>
  </>
}

function AssignWork({ api, office, initial, close, saved }: {
  api: Api; office: OfficeRecord; initial: { reason: string; instructions: string }; close: () => void; saved: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const load = useCallback((signal: AbortSignal) => api<{ id: string; login: string }[]>(officeUrl(office.id) + '/available-engineers', { signal }), [api, office.id])
  const query = useApiQuery(load)
  const engineers = query?.data ?? []

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError('')
    try {
      await api('/work-tasks', { method: 'POST', body: JSON.stringify({ ...body, office_id: office.id }) })
      saved()
    } catch (error) { setError(apiMessage(error)) } finally { setBusy(false) }
  }

  return <Dialog title="Назначить работу" onClose={close}>
    {!query ? <p role="status" className="panel-foot">Загружаем список инженеров…</p> : query.error ? <p role="alert" className="panel-foot">{apiMessage(query.error)}</p> : !engineers.length
      ? <Empty title="Нет доступных инженеров" description="Попросите администратора добавить учётную запись инженера для этого региона." />
      : <form className="form" onSubmit={submit}>
        <p>{office.name} · {office.address}</p>
        <label>Вид работы<select name="kind">{Object.entries(workKinds).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label>
        <label>Название<input name="title" defaultValue={initial.instructions ? 'Проверка по аналитике' : ''} maxLength={200} required /></label>
        <label>Инженер<select name="assignee_id" required>{engineers.map((person) => <option key={person.id} value={person.id}>{person.login}</option>)}</select></label>
        <label>Дата и время в отделении<input name="due_at" type="datetime-local" required /></label>
        <label>Причина<input name="reason" defaultValue={initial.reason} maxLength={1000} required /></label>
        <label>Что проверить<textarea name="instructions" defaultValue={initial.instructions} maxLength={1000} rows={3} required /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions"><button type="button" className="button" onClick={close}>Отмена</button><button className="button button-primary" disabled={busy}>Назначить</button></div>
      </form>}
  </Dialog>
}

function OfficePassport({ office, api }: { office: OfficeRecord; api: Api }) {
  const load = useCallback((signal: AbortSignal) => Promise.all([
    listAll<FieldDefinition>(api, '/office-fields', signal),
    api<FieldValues>(officeUrl(office.id) + '/field-values', { signal }),
  ]), [api, office.id])
  const query = useApiQuery(load)
  const [definitions, values] = query?.data ?? [[], {} as FieldValues]
  const fields = [
    ['Индекс', office.postal_code], ['Адрес', office.address],
    ['Общая площадь', office.area_m2 == null ? null : `${decimalText(office.area_m2)} м²`],
    ['Отапливаемая площадь', office.heated_area_m2 == null ? null : `${decimalText(office.heated_area_m2)} м²`],
    ['Этажность', office.floors], ['Режим работы', office.work_schedule], ['Часовой пояс', office.timezone],
    ['Размещение', ({ detached: 'Отдельно стоящее', embedded: 'Встроенное помещение' }[office.placement_type ?? ''] ?? office.placement_type)],
    ...definitions.map((field) => [field.name, values[field.id]]),
  ] as const
  return <section className="panel"><PanelHeading title="Сведения об отделении" />
    {!!query?.error && <p className="panel-foot" role="alert">Дополнительные поля не удалось загрузить.</p>}
    <dl className="passport-fields">{fields.map(([label, value], index) => <div key={index}><dt>{label}</dt><dd>{value ?? 'Не заполнено'}</dd></div>)}</dl>
  </section>
}

export function LiveOffice({ api, session }: { api: Api; session: Session }) {
  const { officeId = '' } = useParams()
  const [tab, setTab] = useState<'analysis' | 'passport'>('analysis')
  const [action, setAction] = useState<{ reason: string; instructions: string } | null>(null)
  const [assigned, setAssigned] = useState(false)
  const filters = useAnalysisFilters(api, officeId)
  const latest = filters.availableMonths.at(-1)
  const load = useCallback((signal: AbortSignal) => api<OfficeRecord>(officeUrl(officeId), { signal }), [api, officeId])
  const query = useApiQuery(load)
  const office = query?.data
  const canAssign = session.role === 'regional_manager' || session.role === 'office_manager' && session.office_id === officeId

  if (!query) return <p role="status">Загружаем карточку отделения…</p>
  if (!office) return <section className="panel"><Empty title="Карточка недоступна" description={apiMessage(query.error)} /></section>
  return <>
    {(session.role === 'network_manager' || session.role === 'regional_manager') && <div className="breadcrumbs">
      <AppLink to="/offices">Отделения</AppLink><span>/</span><AppLink to={`/regions/${encodeURIComponent(office.region_id)}`}>Регион отделения</AppLink></div>}
    <PageTitle title={office.name} context={office.address}>
      {tab === 'analysis' && <AnalysisFilters filters={filters} />}
    </PageTitle>
    <div className="section-tabs" aria-label="Раздел карточки">
      <button aria-pressed={tab === 'analysis'} onClick={() => setTab('analysis')}>Аналитика</button>
      <button aria-pressed={tab === 'passport'} onClick={() => setTab('passport')}>Паспорт отделения</button>
      {canAssign && <button className="button button-primary assign-work" onClick={() => setAction({ reason: '', instructions: '' })}>Назначить работу</button>}
    </div>
    {tab === 'analysis' && latest && !filters.availableMonths.includes(filters.month) &&
      <p className="notice">Доступный период — {monthLabel(latest)} <button className="button" onClick={() => filters.update('period', latest)}>Открыть</button></p>}
    {assigned && <p className="notice" role="status">Работа назначена. Инженер увидит её в календаре. <AppLink to="/calendar">Открыть календарь</AppLink></p>}
    {tab === 'passport' ? <OfficePassport api={api} office={office} /> : filters.pending ? <p role="status">Загружаем периоды расчёта…</p>
      : <AnalyticsPanel api={api} id={office.id} resource={filters.resource} month={filters.month} availableMonths={filters.availableMonths}
        assign={canAssign ? (reason, instructions) => setAction({ reason, instructions }) : undefined} />}
    {action && <AssignWork api={api} office={office} initial={action} close={() => setAction(null)} saved={() => { setAction(null); setAssigned(true) }} />}
  </>
}

export function LiveComparison({ api }: { api: Api }) {
  const registry = useDirectory(api)
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const [mode, setMode] = useState<'offices' | 'months'>('offices')
  const [selectedOtherMonth, setOtherMonth] = useState('')
  const filters = useAnalysisFilters(api, first || undefined)
  const [offices] = registry?.data ?? [[]]
  const earlier = filters.availableMonths.filter((month) => month < filters.month).at(-1)
  const otherMonth = selectedOtherMonth || earlier || filters.availableMonths.find((month) => month > filters.month) || filters.month
  const secondOffice = mode === 'months' ? first : second
  const secondMonth = mode === 'months' ? otherMonth : filters.month
  const same = first === secondOffice && filters.month === secondMonth
  const active = !!first && !!secondOffice && !same && !filters.pending
  const load = useCallback((signal: AbortSignal) => active ? Promise.all([
    loadPeriod(api, first, filters.resource, filters.month, signal),
    loadPeriod(api, secondOffice, filters.resource, secondMonth, signal),
  ]) : Promise.resolve(null), [active, api, first, filters.resource, filters.month, secondOffice, secondMonth])
  const comparison = useApiQuery(load)
  const officeSelect = (label: string, id: string, change: (value: string) => void) => <label className="field-control">{label}
    <select aria-label={label} value={id} onChange={(event) => change(event.target.value)}><option value="">Выберите отделение</option>
      {offices.map((office) => <option key={office.id} value={office.id}>{office.name}{office.postal_code ? ` · ${office.postal_code}` : ''}</option>)}</select></label>
  const names = new Map(offices.map((office) => [office.id, office.name]))
  const backwards = mode === 'months' && secondMonth < filters.month

  return <>
    <PageTitle title="Сравнение" context="Сравните два отделения за один месяц или два месяца одного отделения." />
    <div className="section-tabs" aria-label="Вид сравнения">
      <button aria-pressed={mode === 'offices'} onClick={() => setMode('offices')}>По отделениям</button>
      <button aria-pressed={mode === 'months'} onClick={() => setMode('months')}>По месяцам</button>
    </div>
    <section className="panel panel-body comparison-controls">
      {registry?.error ? <p role="alert">{apiMessage(registry.error)}</p> : !registry ? <p role="status">Загружаем отделения…</p>
        : !offices.length ? <Empty title="Отделений пока нет" description="Сравнение станет доступно после добавления отделений в реестр." />
          : <><div className="filters live-filters">{officeSelect(mode === 'offices' ? 'Первое отделение' : 'Отделение', first, setFirst)}
            {mode === 'offices' && officeSelect('Второе отделение', second, setSecond)}</div>
          <AnalysisFilters filters={filters} />
          {mode === 'months' && <div className="filters live-filters"><MonthFields month={otherMonth} onChange={setOtherMonth} label="сравнения" /></div>}
          {first && secondOffice && same && <p>Выберите разные {mode === 'months' ? 'месяцы' : 'отделения'}.</p>}</>}
    </section>
    {active && (comparison?.data ? <PeriodComparison results={backwards ? [...comparison.data].reverse() : comparison.data} chronological={mode === 'months'} labels={mode === 'months'
      ? (backwards ? [secondMonth, filters.month] : [filters.month, secondMonth]).map(monthLabel) : [names.get(first) ?? '', names.get(secondOffice) ?? '']}
      resource={filters.resource} title="Показатели рядом" /> : <p role="status">Загружаем данные для сравнения…</p>)}
  </>
}
