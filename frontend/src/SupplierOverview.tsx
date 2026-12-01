import { useCallback, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { apiMessage, monthLabel, officeUrl, useApiQuery, type Api } from './backend'
import type { SupplyReport } from './heat-report'
import { matchesOffice } from './OfficePicker'
import { MonthFields, useAnalysisFilters } from './office-analysis'
import { AppLink, Badge, Breadcrumbs, Empty, PageTitle, PanelHeading, Summary } from './ui'
import { matchesWords, usePages } from './list-search'

type Counts = Pick<SupplyReport, 'checked_days' | 'insufficient_data_days' | 'below_tolerance_days' | 'above_tolerance_days'>
type SupplyOffice = Counts & { id: string; name: string; address: string; postal_code: string | null }
type SupplyRegion = { id: string; name: string; offices: number; flagged: number; incomplete: number; checked: number }
type Overview = { regions: SupplyRegion[]; offices: SupplyOffice[] }
const flagged = (office: Counts) => office.below_tolerance_days + office.above_tolerance_days > 0

export function SupplierOverview({ api, ownRegion }: { api: Api; ownRegion?: string }) {
  const [params] = useSearchParams()
  const region = ownRegion ?? params.get('region') ?? ''
  const { month, update } = useAnalysisFilters(api, undefined, false)
  const [retry, setRetry] = useState(0)
  const query = useApiQuery(useCallback((signal: AbortSignal) => {
    const search = new URLSearchParams({ month: month + '-01', ...(region ? { region_id: region } : {}) })
    return api<Overview>('/heat-supply-overview?' + search, { signal })
  }, [api, region, month, retry]))
  const summary = query?.data
  const groups = [...(summary?.regions ?? [])].sort((a, b) => b.flagged - a.flagged || a.name.localeCompare(b.name, 'ru'))
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const visible = (summary?.offices ?? []).filter(office => matchesOffice(office, search) &&
    (filter === 'all' || (filter === 'flagged' ? flagged(office) : office.insufficient_data_days > 0)))
    .sort((a, b) => Number(flagged(b)) - Number(flagged(a)) || a.name.localeCompare(b.name, 'ru', { numeric: true }))
  const page = usePages(visible, [region, filter, search, month])
  const [regionSearch, setRegionSearch] = useState('')
  const regionPage = usePages(groups.filter(group => matchesWords(regionSearch, group.name)), [month, regionSearch], 8)
  const totals = groups.reduce((total, row) => ({
    offices: total.offices + row.offices, flagged: total.flagged + row.flagged, incomplete: total.incomplete + row.incomplete,
  }), { offices: 0, flagged: 0, incomplete: 0 })
  const regionName = groups.find(row => row.id === region)?.name ?? 'Регион'
  return <>
    {region && !ownRegion && <Breadcrumbs items={[
      { label: 'Обзор сети', to: '/' }, { label: 'Контроль поставщиков', to: '/suppliers' }, { label: regionName },
    ]} />}
    <PageTitle title="Контроль поставщиков" context={'Поставка тепла · ' + (region ? regionName : 'Вся сеть')}>
      <div className="filters live-filters"><MonthFields month={month} onChange={m => update('period', m)} /></div>
    </PageTitle>
    {query?.error ? <section className="panel"><Empty title="Не удалось загрузить сводку" description={apiMessage(query.error)}>
      <button className="button" onClick={() => setRetry(n => n + 1)}>Повторить загрузку</button>
    </Empty></section>
      : !summary ? <p className="panel-foot" role="status">Загружаем сверки поставки за {monthLabel(month)}…</p> : <>
        <Summary metrics={[
          { label: 'Отделения с отоплением', value: totals.offices, tone: 'info' },
          { label: 'С выходами за допуск', hint: 'Хотя бы в один день температура подачи вышла за пределы, указанные в договоре.', value: totals.flagged, tone: totals.flagged ? 'warning' : undefined },
          { label: 'С пропусками данных', hint: 'У отделения есть хотя бы один день, за который нельзя проверить поставку.', value: totals.incomplete, tone: 'muted' },
        ]} />
        <section className="panel"><PanelHeading title={region ? 'Отделения региона' : 'Регионы сети'} subtitle={monthLabel(month)} end={!region && <input type="search" className="budget-search" aria-label="Найти регион" placeholder="Найти регион" value={regionSearch} onChange={event => setRegionSearch(event.target.value)} />} />
          {!totals.offices ? <Empty title="Нет отделений с отоплением" description="В реестре выбранной области нет отделений с подключённым отоплением." />
            : region ? <>
              <div className="supplier-filters"><label className="field-control">Результат сверки<select value={filter} onChange={e => setFilter(e.target.value)}>
                <option value="all">Все отделения</option><option value="flagged">Есть выходы за допуск</option>
                <option value="missing">Есть пропуски данных</option>
              </select></label><label className="field-control">Поиск отделения<input type="search" placeholder="Название, адрес или индекс" value={search} onChange={e => setSearch(e.target.value)} /></label></div>
              {visible.length ? <ul className="supply-list">{page.rows.map(office =>
                <li key={office.id}><AppLink to={officeUrl(office.id)} query={{ tab: 'heat-supply', period: month, from: 'suppliers' }}>
                  <span><strong>{office.name}</strong><small>{office.address}</small></span>
                  <span><Badge tone={flagged(office) ? 'yellow' : office.checked_days ? 'green' : 'gray'}>
                    {flagged(office) ? 'За допуском дней: ' + (office.below_tolerance_days + office.above_tolerance_days) :
                      office.checked_days ? 'В допуске за проверенные дни' : 'Недостаточно данных'}</Badge>
                    <small>Проверено дней: {office.checked_days} · Пропуски: {office.insufficient_data_days}</small></span>
                </AppLink></li>)}</ul> : <p className="panel-foot">По выбранным условиям отделений нет.</p>}
              {page.controls}
            </> : <><div className="table-scroll"><table className="data-table supplier-regions"><thead><tr>
              <th>Регион</th><th>С отоплением</th><th>С выходами за допуск</th><th>С пропусками</th><th>С проверенными днями</th>
            </tr></thead><tbody>{regionPage.rows.map(group =>
              <tr key={group.id}><td><AppLink to="/suppliers" query={{ region: group.id, period: month }}>{group.name}</AppLink></td>
                <td>{group.offices}</td><td><Badge tone={group.flagged ? 'yellow' : 'gray'}>{group.flagged}</Badge></td>
                <td>{group.incomplete}</td><td>{group.checked} из {group.offices}</td></tr>
            )}</tbody></table></div>{!regionPage.rows.length && <p className="panel-foot" role="status">Регион не найден.</p>}{regionPage.controls}</>}
        </section>
      </>}
  </>
}
