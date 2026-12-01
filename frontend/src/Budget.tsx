import { matchesWords, usePages } from './list-search'
import { useCallback, useState } from 'react'
import type { Api, NamedRecord, OfficeRecord, Session } from './backend'
import { ApiError, apiMessage, listAll, localMonthBounds, monthLabel, officeUrl, previousMonth, useApiQuery } from './backend'
import { count, quantity, resources, rubles, type Resource } from './format'
import { AnalysisFilters, loadPeriod, useAnalysisFilters } from './office-analysis'
import { needsReview, totalAmount, type MonitoringData } from './monitoring-data'
import { AppLink, PageTitle, PanelHeading, Summary } from './ui'

type MonthReport = {
  charge: number | null; potential: number | null; assessed: number; billed: number; total: number
  potentialOffices: number
  deviations: number | null; actual?: number | null; expected?: number | null; payment?: string | null
  monitoring?: MonitoringData; errors: string[]
}
const numeric = (value: string | number | null | undefined) => value == null ? null : Number(value)

async function readMonth(api: Api, session: Session, resource: Resource, month: string, signal: AbortSignal): Promise<MonthReport> {
  if (session.role === 'office_manager' && session.office_id) {
    const { bill, analysis } = await loadPeriod(api, session.office_id, resource, month, signal)
    const billing = bill.status === 'fulfilled' ? bill.value : null
    const model = analysis.status === 'fulfilled' && analysis.value.freshness_status !== 'stale' ? analysis.value : null
    const errors = []
    if (bill.status === 'rejected') errors.push('Начисление: ' + apiMessage(bill.reason))
    if (analysis.status === 'rejected' && !(analysis.reason instanceof ApiError && analysis.reason.status === 404)) errors.push('Аналитика: ' + apiMessage(analysis.reason))
    return {
      charge: numeric(billing?.charge_rub ?? billing?.known_charge_rub), billed: Number(billing?.billing_status === 'complete'),
      total: 1, potential: numeric(model?.potential_payment_savings_rub),
      potentialOffices: Number(model?.potential_payment_savings_rub != null), payment: billing?.payment_type,
      actual: numeric(model?.actual_consumption ?? billing?.consumption), expected: numeric(model?.expected_consumption),
      assessed: Number(!!model && ['within_expected', 'review_required'].includes(model.analysis_status)), deviations: null, errors,
    }
  }
  const params = new URLSearchParams({ resource, ...localMonthBounds(month) })
  if (session.region_id) params.set('region_id', session.region_id)
  const monitoring = await api<MonitoringData>('/monitoring?' + params, { signal })
  const { regions } = monitoring
  const assessed = regions.reduce((sum, row) => sum + row.assessed, 0)
  return {
    monitoring, charge: totalAmount(regions, 'charge'), potential: totalAmount(regions, 'potential'), assessed,
    potentialOffices: regions.reduce((sum, row) => sum + (row.potential_offices ?? 0), 0),
    billed: regions.reduce((sum, row) => sum + row.billed, 0), total: regions.reduce((sum, row) => sum + row.offices, 0),
    deviations: assessed ? regions.reduce((sum, row) => sum + row.deviations, 0) : null, errors: [],
  }
}

function HistoryChart({ title, months, values, expected, unit, notes, empty }: {
  title: string; months: string[]; values: (number | null)[]; expected?: (number | null)[]; unit: string; notes?: string[]; empty: string
}) {
  const max = Math.max(0, ...[...values, ...(expected ?? [])].map(v => v ?? 0))
  return <section className="panel budget-chart"><PanelHeading title={title} end={<span className="panel-context">{unit}</span>} />
    {values.every(v => v == null) && !expected?.some(v => v != null) ? <p className="budget-empty">{empty}</p> : <>
      {expected && <div className="history-legend"><span>Факт</span><span>Ожидание</span></div>}
      <dl>{months.map((month, i) => <div key={month} className="budget-chart-row"><dt>{monthLabel(month)}</dt><dd>
        {(expected ? [values[i], expected[i]] : [values[i]]).map((v, j) => <div className="budget-bar" key={j}>
          <span><i style={{ width: max > 0 && v != null ? 100 * v / max + '%' : '0%' }} /></span>
          <b>{expected && <span className="sr-only">{j ? 'Ожидание' : 'Факт'} </span>}{v == null ? 'Нет данных' : quantity(v)}</b>
        </div>)}
        {notes?.[i] && <small>{notes[i]}</small>}
      </dd></div>)}</dl></>}
  </section>
}

export function BudgetView({ api, session }: { api: Api; session: Session }) {
  const office = session.role === 'office_manager'
  const network = session.role === 'network_manager'
  const filters = useAnalysisFilters(api, session.office_id ?? undefined)
  const { month, resource, pending } = filters
  const [retry, setRetry] = useState(0)
  const [search, setSearch] = useState('')
  const load = useCallback(async (signal: AbortSignal) => {
    void retry
    if (pending) return null
    const prev = previousMonth(month)
    const months = [previousMonth(prev), prev, month]
    const results = await Promise.allSettled(months.map(m => readMonth(api, session, resource, m, signal)))
    return { months, results }
  }, [api, session, month, resource, pending, retry])
  const response = useApiQuery(load)
  const names = useApiQuery(useCallback(async (signal: AbortSignal): Promise<NamedRecord[]> => {
    if (session.office_id) return [await api<OfficeRecord>(officeUrl(session.office_id), { signal })]
    if (network) return listAll<NamedRecord>(api, '/regions', signal)
    return api<NamedRecord[]>('/office-directory?' + new URLSearchParams({ region_id: session.region_id! }), { signal })
  }, [api, session, network]))
  const rows = response?.data?.results.map(r => r.status === 'fulfilled' ? r.value : null) ?? []
  const now = rows.at(-1)
  const months = response?.data?.months ?? []
  const failed = response?.data?.results.flatMap((r, i) => (r.status === 'fulfilled' ? r.value.errors : [apiMessage(r.reason)]).map(msg => monthLabel(months[i]) + ' — ' + msg)) ?? []
  const query = { period: month, resource }
  const labels = new Map(names?.data?.map(r => [r.id, r.name]))
  const regions = [...(now?.monitoring?.regions ?? [])].sort((a, b) => Number(b.potential ?? -1) - Number(a.potential ?? -1) || b.deviations - a.deviations)
  const anyCharges = rows.some(r => r?.charge != null)
  const hasPotential = regions.some(r => r.potential != null)
  const share = (row: typeof regions[number]) => row.assessed ? row.deviations / row.assessed : -1
  const ranked = [...regions].sort((a, b) => share(b) - share(a))
  const showRegionChart = network && !anyCharges && !hasPotential && ranked.some(r => r.assessed > 0)
  const issues = now?.monitoring?.offices.filter(needsReview) ?? []
  const regionPage = usePages((showRegionChart ? ranked : regions).filter(r => matchesWords(search, labels.get(r.id))), [search, month, resource], 6)
  const officePage = usePages(issues.filter(r => matchesWords(search, labels.get(r.id))), [search, month, resource], 6)
  const searchField = <input type="search" className="budget-search" aria-label={network ? 'Поиск региона' : 'Поиск отделения'} placeholder={network ? 'Найти регион' : 'Найти отделение'}
    value={search} onChange={e => setSearch(e.target.value)} />
  return <>
    <PageTitle title={office ? 'Бюджет отделения' : network ? 'Бюджет сети' : 'Бюджет региона'} context={office ? names?.data?.[0]?.name : undefined}>
      <AnalysisFilters filters={filters} />
    </PageTitle>
    {!response?.data ? <p role="status">Загружаем начисления и оценки…</p> : <>
      {!!names?.error && <p className="notice" role="alert">{apiMessage(names.error)}</p>}
      {!!failed.length && <div className="notice" role="alert">{failed.map(msg => <p key={msg}>{msg}</p>)}<button className="button" onClick={() => setRetry(n => n + 1)}>Повторить</button></div>}
      <Summary metrics={[
        { label: 'Известные начисления', tone: now?.charge != null ? 'info' : undefined, value: now?.charge == null ? 'Нет данных' : rubles(now.charge),
          hint: now && (!office || now.charge != null) ? `Полный расчёт: ${now.billed} из ${now.total}` : undefined },
        { label: 'Потенциальная экономия', tone: (now?.potential ?? 0) > 0 ? 'positive' : undefined,
          value: rubles(now?.potential ?? null), hint: 'На сколько может снизиться платёж, если расход вернётся к прогнозу за месяц.',
          note: now?.potential != null && <dd className="metric-hint">Расчёт в ₽ у {count(now.potentialOffices)} из {count(now.total)} отделений</dd> },
        office ? { label: 'Тип оплаты', value: ({ fixed: 'Фиксированная', metered: 'По счётчику', mixed: 'Смешанная' }[now?.payment ?? ''] ?? 'Нет данных') }
          : { label: 'Отделения с отклонениями', tone: now?.deviations ? 'warning' : undefined, value: now?.deviations == null ? 'Нет оценки' : count(now.deviations), hint: now ? `Оценено: ${now.assessed} из ${now.total}` : undefined },
      ]} />
      {!anyCharges && !failed.length && <p className="budget-data-note">За {monthLabel(months[0])} — {monthLabel(month)} в отчётах нет сумм начислений по выбранному ресурсу.</p>}
      <div className="budget-history" data-single={!anyCharges && !showRegionChart}>
        {showRegionChart && <section className="panel"><PanelHeading title="Доля отделений с отклонениями" subtitle={'Среди оценённых отделений, ' + monthLabel(month)} end={searchField} />
          <ol className="budget-region-bars">{regionPage.rows.map(r => <li key={r.id}>
            <AppLink to={'/regions/' + encodeURIComponent(r.id)} query={{ ...query, ...(r.deviations ? { status: 'review' } : {}) }}>
              <span>{labels.get(r.id) ?? 'Открыть регион'}</span>
              <span className="region-bar-track" aria-hidden="true"><i style={{ width: (100 * Math.max(0, share(r))) + '%' }} /></span>
              <span>{r.assessed ? `${r.deviations} из ${r.assessed}` : 'Нет оценки'}</span>
            </AppLink>
          </li>)}</ol>{regionPage.controls}{!regionPage.rows.length && <p className="panel-foot">Регион не найден.</p>}</section>}
        {anyCharges && <HistoryChart title="Начисления по месяцам" unit="₽" months={months} values={rows.map(r => r?.charge ?? null)}
          notes={rows.map(r => r ? `Полный расчёт: ${r.billed} из ${r.total}` : '')}
          empty="За эти три месяца нет данных о начислениях." />}
        {office ? <HistoryChart title="Расход и ожидание" months={months} values={rows.map(r => r?.actual ?? null)} expected={rows.map(r => r?.expected ?? null)}
          unit={resources[resource].unit} empty="За выбранные месяцы нет расхода и прогноза." /> :
          <HistoryChart title="Отделения с отклонениями" months={months} values={rows.map(r => r?.deviations ?? null)} unit="отделений"
            notes={rows.map(r => r ? `Оценено: ${r.assessed} из ${r.total}` : '')} empty="За выбранные месяцы нет оценённых отделений." />}
      </div>
      {office ? <section className="panel"><PanelHeading title="Проверка расхода" end={<AppLink className="button button-primary" to={officeUrl(session.office_id!)} query={query}>Открыть аналитику отделения</AppLink>} />
        <p className="panel-foot">{now?.payment === 'fixed' ? 'При фиксированном платеже сумма зависит от условий договора.' : 'В карточке можно посмотреть показания и назначить проверку.'}</p></section> :
        !showRegionChart && <section className="panel"><PanelHeading title={network ? 'Регионы за выбранный месяц' : 'Отделения для проверки'} end={searchField} />
          {!now ? <p className="panel-foot">Сводка за месяц недоступна.</p> : !names ? <p className="panel-foot" role="status">Загружаем названия…</p> : network ?
            regionPage.rows.length ? <><div className="table-scroll"><table className="data-table"><thead><tr><th>Регион</th><th>Оценено</th><th>С отклонениями</th><th>Начисления, ₽</th><th>Потенциал, ₽</th></tr></thead>
              <tbody>{regionPage.rows.map(r => <tr key={r.id}><td><AppLink to={'/regions/' + encodeURIComponent(r.id)} query={{ ...query, ...(r.deviations ? { status: 'review' } : {}) }}>{labels.get(r.id) ?? 'Открыть регион'}</AppLink></td>
                <td>{r.assessed} из {r.offices}</td><td>{r.assessed ? r.deviations : 'Нет оценки'}</td><td>{r.charge == null ? 'Нет данных' : quantity(Number(r.charge))}</td><td>{r.potential == null ? 'Нет оценки' : quantity(Number(r.potential))}</td></tr>)}</tbody></table></div>{regionPage.controls}</> : <p className="panel-foot">{search ? 'Регион не найден.' : 'Нет регионов за этот период.'}</p> :
            officePage.rows.length ? <><ul className="budget-issues">{officePage.rows.map(r => <li key={r.id}><AppLink to={officeUrl(r.id)} query={query}>{labels.get(r.id) ?? 'Открыть отделение'}</AppLink>
              <span>{r.peer_status === 'persistently_above_peers' ? 'Выше аналогов' : 'Отклонение от ожидания'}</span></li>)}</ul>{officePage.controls}</> :
              <p className="panel-foot">{search ? 'Отделение не найдено.' : now.assessed ? 'Среди оценённых отделений отклонений нет.' : 'За месяц нет оценённых отделений.'} <AppLink to="/my-region" query={query}>Открыть регион</AppLink></p>}
        </section>}
    </>}
  </>
}
