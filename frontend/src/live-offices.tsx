import { OfficeEmployees } from './OfficeEmployees'
import { CreateReport } from './Reports'
import { useCallback, useState } from 'react'
import type { FormEvent } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { apiMessage, decimalText, listAll, localMonthBounds, monthLabel, officeUrl, useApiQuery, workKinds } from './backend'
import type { Api, FieldDefinition, FieldValues, NamedRecord, OfficeDirectoryEntry, OfficeRecord, Session } from './backend'
import { AnalysisFilters, AnalyticsPanel, loadPeriod, MonthFields, PeriodComparison, useAnalysisFilters } from './office-analysis'
import { ComparisonHistory } from './ComparisonHistory'
import { HeatSupply } from './HeatSupply'
import { matchesOffice, OfficeFilters, OfficePicker, StatusFilter } from './OfficePicker'
import { officeState, type MonitoringData } from './monitoring-data'
import { usePages } from './list-search'
import { AppLink, Breadcrumbs, Dialog, Empty, PageTitle, PanelHeading } from './ui'

export function useDirectory(api: Api, region?: string) {
  const load = useCallback((signal: AbortSignal) => Promise.all([
    api<OfficeDirectoryEntry[]>(region ? `/office-directory?${new URLSearchParams({ region_id: region })}` : '/office-directory', { signal }),
    listAll<NamedRecord>(api, '/regions', signal),
  ]), [api, region])
  return useApiQuery(load)
}

export function OfficeRegistry({ api, session }: { api: Api; session: Session }) {
  const [region, setRegion] = useState(session.region_id ?? '')
  const [search, setSearch] = useState('')
  const [type, setType] = useState('')
  const [status, setStatus] = useState('')
  const filters = useAnalysisFilters(api)
  const { resource, month, pending } = filters
  const loadStatus = !!status && !pending
  const assessment = useApiQuery(useCallback(async (signal: AbortSignal) => {
    if (!loadStatus) return null
    const params = new URLSearchParams({ resource, ...localMonthBounds(month), ...(region ? { region_id: region } : {}) })
    return api<MonitoringData>('/monitoring?' + params, { signal })
  }, [api, loadStatus, region, resource, month]))
  const states = new Map(assessment?.data?.offices.map(row => [row.id, officeState(row)]))
  const typeQuery = useApiQuery(useCallback((signal: AbortSignal) => listAll<NamedRecord>(api, '/office-types', signal), [api]))
  const result = useDirectory(api, region || undefined)
  const [offices, regions] = result?.data ?? [[], []]
  const names = new Map(regions.map((item) => [item.id, item.name]))
  const needle = search.trim().toLocaleLowerCase('ru')
  const visible = offices.filter((office) => (!region || region === office.region_id) &&
    (!type || office.office_type_id === type) && matchesOffice(office, needle) && (!status || status === (states.get(office.id) ?? 'unknown')))
  const page = usePages(visible, [region, type, search, status, resource, month])
  const scoped = session.role === 'regional_manager'
  return <>
    <PageTitle title="Отделения" context={scoped ? names.get(session.region_id ?? '') ?? 'Ваш регион' : undefined}>{status && <AnalysisFilters filters={filters} />}</PageTitle>
    <section className="panel directory">
      <OfficeFilters {...{ regions, region, type, search, setRegion, setType, setSearch }} types={typeQuery?.data ?? []} locked={scoped}
        extra={<label className="field-control">Статус за месяц<StatusFilter value={status} change={setStatus} /></label>}
        clearExtra={status ? () => setStatus('') : undefined} />
      {!!typeQuery?.error && <p role="alert" className="panel-foot">{apiMessage(typeQuery.error)}</p>}
      <div className="directory-list" aria-label="Список отделений" tabIndex={0}>
        {!result || !!status && (pending || !assessment) ? <p className="panel-foot" role="status">Загружаем отделения…</p>
          : result.error || status && assessment?.error ? <p className="panel-foot" role="alert">{apiMessage(result.error ?? assessment?.error)}</p>
          : !offices.length ? <Empty title="Отделений пока нет" description="Проверьте выбранный регион." />
          : !visible.length ? <Empty title="Отделения не найдены" description="Измените фильтры или строку поиска." />
          : <table className="data-table"><thead><tr><th>Отделение</th><th>Регион</th><th>Адрес</th></tr></thead><tbody>
            {page.rows.map((office) => <tr key={office.id}><td><AppLink to={officeUrl(office.id)} query={status ? { period: month, resource } : undefined}>{office.name}</AppLink></td><td>{names.get(office.region_id) ?? '—'}</td><td>{office.address}</td></tr>)}
          </tbody></table>}
      </div>
      {(!status || assessment?.data) && page.controls}
    </section>
  </>
}

type WorkDraft = { reason: string; instructions: string; title?: string; assigneeRole?: 'operator' | 'engineer' }
export function AssignWork({ api, office, initial, orderId, close, saved }: {
  api: Api; office: Pick<OfficeRecord, 'id' | 'name' | 'address'>; initial: WorkDraft; orderId?: string; close: () => void; saved: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const localCheck = initial.assigneeRole === 'operator'
  const load = useCallback((signal: AbortSignal) => api<{ id: string; login: string; full_name: string | null }[]>(
    officeUrl(office.id) + (localCheck ? '/available-operators' : '/available-engineers'), { signal }), [api, office.id, localCheck])
  const query = useApiQuery(load)
  const engineers = query?.data ?? []

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const body = Object.fromEntries(new FormData(event.currentTarget))
    setBusy(true)
    setError('')
    try {
      await api('/work-tasks', { method: 'POST', body: JSON.stringify({ ...body, office_id: office.id, order_id: orderId }) })
      saved()
    } catch (error) { setError(apiMessage(error)) } finally { setBusy(false) }
  }

  return <Dialog title="Назначить работу" onClose={close}>
    {!query ? <p role="status" className="panel-foot">Загружаем исполнителей…</p> : query.error ? <p role="alert" className="panel-foot">{apiMessage(query.error)}</p> : !engineers.length
      ? <Empty title={localCheck ? 'Нет сотрудника по учёту' : 'Нет доступных инженеров'} description={localCheck
        ? 'Попросите администратора добавить оператора для этого отделения.' : 'Попросите администратора добавить учётную запись инженера для этого региона.'} />
      : <form className="form" onSubmit={submit}>
        <p>{[office.name, office.address].filter(Boolean).join(' · ')}</p>
        <label>Вид работы<select name="kind">{Object.entries(workKinds).filter(([key]) => !localCheck || key === 'meter_check')
          .map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label>
        <label>Название<input name="title" defaultValue={initial.title ?? (initial.instructions ? 'Проверка по аналитике' : '')} maxLength={200} required /></label>
        <label>{localCheck ? 'Сотрудник отделения' : 'Инженер'}<select name="assignee_id" defaultValue={engineers.length === 1 ? engineers[0].id : ''} required>
          <option value="" disabled>Выберите исполнителя</option>{engineers.map((person) => <option key={person.id} value={person.id}>{person.full_name ? person.full_name + ' · ' + person.login : person.login}</option>)}</select></label>
        <label>Дата и время в отделении<input name="due_at" type="datetime-local" required /></label>
        <label>Причина<input name="reason" defaultValue={initial.reason} maxLength={1000} required /></label>
        <label>Что проверить<textarea name="instructions" defaultValue={initial.instructions} maxLength={1000} rows={3} required /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions"><button type="button" className="button" onClick={close}>Отмена</button><button className="button button-primary" disabled={busy}>Назначить</button></div>
      </form>}
  </Dialog>
}

function WorkSchedule({ value }: { value: string }) {
  // Published schedules often join all weekdays with spaces, including prose about lunch breaks.
  const lines = value.trim().split(/(?:[;\n]+|\s+(?=(?:пн|вт|ср|чт|пт|сб|вс)\s*,))/iu).filter(Boolean)
  return <ul className="office-hours">{lines.map((line, i) => {
    const day = /^(пн|вт|ср|чт|пт|сб|вс)\s*,\s*(?:открыто:\s*)?(.+)$/iu.exec(line.trim())
    return <li key={i}>{day ? <><b>{day[1]}</b><span>{day[2]}</span></> : line.trim()}</li>
  })}</ul>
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
    ['Этажность', office.floors], ['Режим работы', office.work_schedule ? <WorkSchedule value={office.work_schedule} /> : null], ['Часовой пояс', office.timezone],
    ['Размещение', ({ detached: 'Отдельно стоящее', embedded: 'Встроенное помещение' }[office.placement_type ?? ''] ?? office.placement_type)],
    ...definitions.map((field) => [field.name, values[field.id]]),
  ] as const
  return <><section className="panel"><PanelHeading title="Сведения об отделении" />
    {!!query?.error && <p className="panel-foot" role="alert">Дополнительные поля не удалось загрузить.</p>}
    <dl className="passport-fields">{fields.map(([label, value], index) => <div key={index}><dt>{label}</dt><dd>{value ?? 'Не заполнено'}</dd></div>)}</dl>
  </section><OfficeEmployees api={api} officeId={office.id} /></>
}

export function LiveOffice({ api, session }: { api: Api; session: Session }) {
  const { officeId = '' } = useParams()
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') ?? 'analysis'
  const [action, setAction] = useState<WorkDraft | null>(null)
  const [assigned, setAssigned] = useState(false)
  const filters = useAnalysisFilters(api, officeId, tab !== 'heat-supply')
  function setTab(nextTab: string) {
    const next = new URLSearchParams(params)
    if (nextTab === 'analysis') next.delete('tab')
    else next.set('tab', nextTab)
    if (nextTab === 'heat-supply') next.set('period', filters.month)
    setParams(next)
    setAssigned(false)
  }
  const latest = filters.availableMonths.at(-1)
  const load = useCallback((signal: AbortSignal) => api<OfficeRecord>(officeUrl(officeId), { signal }), [api, officeId])
  const query = useApiQuery(load)
  const office = query?.data
  const canAssign = session.role === 'network_manager' || session.role === 'regional_manager' && session.region_id === office?.region_id || session.role === 'office_manager' && session.office_id === officeId

  const regionId = office?.region_id
  const regionName = useApiQuery(useCallback(async (signal: AbortSignal) => {
    if (!regionId || session.role === 'office_manager') return null
    const regions = await listAll<NamedRecord>(api, '/regions', signal)
    return regions.find(row => row.id === regionId)?.name
  }, [api, regionId, session.role]))
  if (!query) return <p role="status">Загружаем карточку отделения…</p>
  if (!office) return <section className="panel"><Empty title="Карточка недоступна" description={apiMessage(query.error)} /></section>
  return <>
    <Breadcrumbs items={[
      ...(session.role === 'network_manager' ? [{ label: 'Обзор сети', to: '/' }] : []),
      ...(params.get('from') === 'suppliers' && session.role !== 'office_manager' ? [
        { label: 'Контроль поставщиков', to: '/suppliers' },
        ...(session.role === 'network_manager' ? [{ label: regionName?.data ?? 'Регион отделения', to: '/suppliers', query: { region: office.region_id } }] : []),
      ] : session.role !== 'office_manager' ? [{ label: regionName?.data ?? 'Регион отделения', to: '/regions/' + encodeURIComponent(office.region_id) }] : []),
      { label: office.name },
    ]} />
    <PageTitle title={office.name} context={office.address}>
      {tab === 'analysis' && <AnalysisFilters filters={filters} />}
      {tab === 'heat-supply' && <div className="filters live-filters"><MonthFields month={filters.month} onChange={v => filters.update('period', v)} /></div>}
      {(tab === 'heat-supply' || tab === 'analysis' && !filters.pending) && <CreateReport key={[tab, filters.month, filters.resource].join('/')} api={api}
        officeId={officeId} month={filters.month} resource={filters.resource} heat={tab === 'heat-supply'} />}
      {canAssign && tab !== 'heat-supply' && <button className="button button-primary" onClick={() => setAction({ reason: '', instructions: '' })}>Назначить инженера</button>}
    </PageTitle>
    <div className="section-tabs" aria-label="Раздел карточки">
      <button aria-pressed={tab === 'analysis'} onClick={() => setTab('analysis')}>Аналитика</button>
      <button aria-pressed={tab === 'heat-supply'} onClick={() => setTab('heat-supply')}>Поставка тепла</button>
      <button aria-pressed={tab === 'passport'} onClick={() => setTab('passport')}>Паспорт отделения</button>
    </div>
    {tab === 'analysis' && latest && !filters.availableMonths.includes(filters.month) &&
      <p className="notice">Доступный период — {monthLabel(latest)} <button className="button" onClick={() => filters.update('period', latest)}>Открыть</button></p>}
    {assigned && <p className="notice" role="status">Работа назначена. Исполнитель увидит её в календаре. <AppLink to="/tasks/calendar">Открыть календарь</AppLink></p>}
    {tab === 'heat-supply' ? <HeatSupply api={api} office={office} month={filters.month}
      assign={canAssign ? (reason, instructions) => setAction({ title: 'Проверка поставки тепла', reason, instructions }) : undefined} />
      : tab === 'passport' ? <OfficePassport api={api} office={office} /> : filters.pending ? <p role="status">Загружаем периоды расчёта…</p>
      : <AnalyticsPanel api={api} id={office.id} resource={filters.resource} month={filters.month} availableMonths={filters.availableMonths}
        assign={canAssign ? (reason, instructions, assigneeRole) => setAction({ reason, instructions, assigneeRole }) : undefined} />}
    {action && <AssignWork api={api} office={office} initial={action} close={() => setAction(null)} saved={() => { setAction(null); setAssigned(true) }} />}
  </>
}

export function LiveComparison({ api, regionId }: { api: Api; regionId?: string }) {
  const registry = useApiQuery(useCallback((signal: AbortSignal) => listAll<NamedRecord>(api, '/regions', signal), [api]))
  const [firstRecord, setFirst] = useState<OfficeDirectoryEntry | null>(null)
  const [secondRecord, setSecond] = useState<OfficeDirectoryEntry | null>(null)
  const first = firstRecord?.id ?? ''
  const second = secondRecord?.id ?? ''
  const filters = useAnalysisFilters(api, first || undefined)
  const regions = registry?.data ?? []
  const active = !!first && !!second && first !== second && !filters.pending
  const load = useCallback((signal: AbortSignal) => active ? Promise.all([
    loadPeriod(api, first, filters.resource, filters.month, signal),
    loadPeriod(api, second, filters.resource, filters.month, signal),
  ]) : Promise.resolve(null), [active, api, first, second, filters.resource, filters.month])
  const comparison = useApiQuery(load)

  return <>
    <PageTitle title="Сравнение отделений" />
    <section className="panel panel-body comparison-controls">
      {registry?.error ? <p role="alert">{apiMessage(registry.error)}</p> : !registry ? <p role="status">Загружаем отделения…</p>
        : !regions.length ? <p>В реестре пока нет регионов.</p>
          : <><div className="compare-pickers"><OfficePicker api={api} label="Первое отделение" regions={regions}
              lockedRegion={regionId} office={firstRecord} change={setFirst} />
            <OfficePicker api={api} label="Второе отделение" regions={regions}
              lockedRegion={regionId} office={secondRecord} change={setSecond} /></div>
          <AnalysisFilters filters={filters} />
          {first && first === second && <p>Выберите два разных отделения.</p>}</>}
    </section>
    {active && firstRecord && secondRecord && <ComparisonHistory {...{ api, first: firstRecord, second: secondRecord, resource: filters.resource, month: filters.month }} />}
    {active && (comparison?.data ? <PeriodComparison results={comparison.data} labels={[firstRecord!.name, secondRecord!.name]}
      resource={filters.resource} title="Показатели отделений" /> : <p role="status">Загружаем показатели…</p>)}
  </>
}
