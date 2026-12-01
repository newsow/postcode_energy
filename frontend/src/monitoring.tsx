import { ChevronRight, Search } from 'lucide-react'
import { lazy, Suspense, useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import type { Api, NamedRecord } from './backend'
import { apiMessage, localMonthBounds, officeUrl, useApiQuery } from './backend'
import { count, coverage, quantity, regionLabel, resources, rubles } from './format'
import { useDirectory } from './live-offices'
import { AnalysisFilters, useAnalysisFilters } from './office-analysis'
import { AppLink, Badge, Breadcrumbs, Empty, PageTitle, PanelHeading, Summary } from './ui'
import { needsReview, officeState, totalAmount, type MonitoringData, type RegionStats } from './monitoring-data'
import { matchesWords, usePages } from './list-search'
import { matchesOffice, StatusFilter } from './OfficePicker'

const NetworkMap = lazy(() => import('./NetworkMap'))
const regionUrl = (id: string) => '/regions/' + encodeURIComponent(id)

export function MonitoringView({ api, regionId, regional = false }: { api: Api; regionId?: string; regional?: boolean }) {
  const directory = useDirectory(api, regionId)
  const filters = useAnalysisFilters(api)
  const search = new URLSearchParams({ resource: filters.resource, ...localMonthBounds(filters.month), ...(regionId ? { region_id: regionId } : {}) })
  const path = '/monitoring?' + search
  const load = useCallback((signal: AbortSignal) => filters.pending ? Promise.resolve(null) : api<MonitoringData>(path, { signal }), [api, filters.pending, path])
  const result = useApiQuery(load)
  const data = result?.data
  const [offices, regions] = directory?.data ?? [[], []]
  const [highlighted, setHighlighted] = useState<string>()
  const officeCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const office of offices) counts.set(office.region_id, (counts.get(office.region_id) ?? 0) + 1)
    return counts
  }, [offices])
  const region = regionId ? regions.find((entry) => entry.id === regionId) : undefined
  const filterQuery = { resource: filters.resource, period: filters.month }
  const rows = data?.regions ?? []
  const potential = totalAmount(rows, 'potential')
  const positiveDeviation = totalAmount(rows, 'positive_deviation')
  const pricedOffices = rows.reduce((sum, row) => sum + (row.potential_offices ?? 0), 0)
  const officesInScope = rows.reduce((sum, row) => sum + row.offices, 0)
  const stats = useMemo(() => new Map(data?.regions.map(entry => [entry.id, entry])), [data])
  const statuses = useMemo(() => new Map(data?.offices.map(entry => [entry.id, entry])), [data])
  const assessed = rows.reduce((sum, row) => sum + row.assessed, 0)
  const attention = rows.filter((row) => row.deviations > 0)
  const ordered = regions.filter((entry) => officeCounts.has(entry.id)).sort((a, b) => {
    const av = stats.get(a.id), bv = stats.get(b.id)
    return Number(bv?.potential ?? -1) - Number(av?.potential ?? -1)
      || (bv?.deviations ?? 0) - (av?.deviations ?? 0)
      || (bv?.offices ?? 0) - (av?.offices ?? 0) || a.name.localeCompare(b.name, 'ru')
  })
  const [params, setParams] = useSearchParams()
  const [searchText, setSearchText] = useState('')
  const statusFilter = params.get('status') ?? ''
  const visible = regionId ? offices.filter(office => {
    const status = statuses.get(office.id)
    const state = officeState(status)
    return (!statusFilter || statusFilter === state) && matchesOffice(office, searchText)
  }).sort((a, b) => Number(needsReview(statuses.get(b.id))) - Number(needsReview(statuses.get(a.id)))) : []
  const officePage = usePages(visible, [regionId ?? '', searchText, statusFilter, filters.resource, filters.month], 12)
  const map = <Suspense fallback={<p role="status">Загружаем карту…</p>}><NetworkMap {...{ regions, offices, stats, statuses, region, highlighted }} filters={filterQuery} /></Suspense>
  return <>
    {regionId && !regional && <Breadcrumbs items={[{ label: 'Обзор сети', to: '/' }, { label: region ? regionLabel(region.name) : 'Регион' }]} />}
    <PageTitle title={region ? regionLabel(region.name) : regionId ? 'Мой регион' : 'Мониторинг сети'}>
      <AnalysisFilters filters={filters} />
    </PageTitle>
    {directory?.error && <p className="notice" role="alert">{apiMessage(directory.error)}</p>}
    {!!result?.error && <p className="notice" role="alert">{apiMessage(result.error)}</p>}
    <Summary metrics={[
      { label: 'Начисления', tone: totalAmount(rows, 'charge') != null ? 'info' : undefined, value: data ? rubles(totalAmount(rows, 'charge')) : '—',
        hint: directory?.data && rows.some((item) => item.charge != null) ? `Полный расчёт у ${count(rows.reduce((sum, item) => sum + item.billed, 0))} из ${count(offices.length)} отделений` : undefined },
      { label: 'Потенциальная экономия', tone: potential != null && potential > 0 ? 'positive' : undefined,
        value: data ? rubles(potential) : '—',
        hint: data ? 'Возможное снижение платежа при расходе на уровне прогноза.' +
          (positiveDeviation == null ? '' : ` Сверх прогноза за месяц: ${quantity(positiveDeviation)} ${resources[filters.resource].unit}.`) : undefined,
        note: potential != null && <dd className="metric-hint">Оценка в рублях для {count(pricedOffices)} из {count(officesInScope)} отделений</dd> },
      { tone: attention.length ? 'warning' : undefined, label: regionId ? 'Отделения с отклонениями' : 'Регионы с отклонениями',
        value: data && assessed ? count(regionId ? rows.reduce((sum, row) => sum + row.deviations, 0) : attention.length) : '—' },
      { label: 'Отделения с оценкой', tone: data ? 'info' : undefined, value: data && directory?.data ? coverage(assessed, offices.length) : '—',
        hint: data && offices.length ? `${count(assessed)} из ${count(offices.length)} отделений` : undefined },
    ]} />
    {regionId ? <div className="network-layout live-region-layout">
      {region && map}
      <section className="panel regional-directory"><PanelHeading title="Отделения региона" end={<span className="panel-context">{count(visible.length)} из {count(offices.length)}</span>} />
        <div className="region-search"><input aria-label="Найти отделение в регионе" type="search" placeholder="Название, адрес или индекс" value={searchText} onChange={e => setSearchText(e.target.value)} />
          <StatusFilter value={statusFilter} change={value => setParams(p => {
            const next = new URLSearchParams(p)
            if (value) next.set('status', value)
            else next.delete('status')
            return next
          }, { replace: true })} /></div>
        {!directory || !!statusFilter && !result ? <p className="panel-foot" role="status">Загружаем отделения…</p>
          : !offices.length ? <Empty title="Отделений пока нет" description="Проверьте выбранный регион." />
            : !visible.length ? <p className="panel-foot">По выбранным условиям отделений нет.</p> : <div className="table-scroll" tabIndex={0} aria-label="Список отделений региона"><table className="data-table"><thead><tr><th>Отделение</th><th>Статус за месяц</th></tr></thead>
              <tbody>{officePage.rows.map((office) => {
                  const row = statuses.get(office.id)
                  const persistent = row?.peer_status === 'persistently_above_peers'
                  const review = row?.status === 'review_required' || persistent
                  return <tr key={office.id}><td><AppLink to={officeUrl(office.id)} query={filterQuery}>{office.name}</AppLink><small className="table-address">{office.address}</small></td>
                    <td><Badge tone={review ? 'yellow' : row?.status === 'within_expected' ? 'green' : 'gray'}>{persistent ? 'Устойчиво выше аналогов'
                      : review ? 'Требуется проверка' : row?.status === 'within_expected' ? 'В ожидаемом диапазоне' : 'Нет оценки'}</Badge></td></tr>
                })}</tbody></table></div>}
        {officePage.controls}
      </section>
    </div> : <div className="network-layout live-network-layout">
      {map}
      <RegionRanking regions={ordered} stats={stats} counts={officeCounts} filters={filterQuery} highlight={setHighlighted}
        loading={!directory || !result || filters.pending} failed={!!directory?.error || !!result?.error} />
    </div>}
  </>
}

function RegionRanking({ regions, stats, counts, filters, loading, failed, highlight }: {
  regions: NamedRecord[]; stats: Map<string, RegionStats>; counts: Map<string, number>
  filters: Record<string, string>; loading: boolean; failed: boolean; highlight: (id?: string) => void
}) {
  const [query, setQuery] = useState('')
  const visible = regions.filter(region => matchesWords(query, region.name))
  const maxAmount = Number(stats.get(regions[0]?.id)?.potential ?? 0)
  const priced = regions.some(region => stats.get(region.id)?.potential != null)
  return <section className="panel region-ranking">
    <PanelHeading title={priced ? 'Потенциал снижения платежей' : 'Отделения по регионам'} />
    <label className="ranking-search"><Search size={16} aria-hidden="true" />
      <input type="search" aria-label="Найти регион" placeholder="Найти регион" value={query} onChange={event => setQuery(event.target.value)} />
    </label>
    {loading ? <p className="panel-foot" role="status">Загружаем регионы…</p>
      : !visible.length ? <p className="panel-foot" role="status">{failed ? 'Список недоступен.' : query ? 'Регион не найден.' : 'В реестре пока нет отделений.'}</p>
        : <ul className="ranking-list live-ranking">{visible.map(region => {
          const stat = stats.get(region.id)
          const amount = stat?.potential == null ? null : Number(stat.potential)
          return <li key={region.id}><AppLink className="live-rank-item" to={regionUrl(region.id)} query={filters}
            onMouseEnter={() => highlight(region.id)} onMouseLeave={() => highlight()} onFocus={() => highlight(region.id)} onBlur={() => highlight()}>
            <span className="rank-label"><strong>{regionLabel(region.name)}</strong><small>{stat ? `Отделений с оценкой · ${count(stat.assessed)} из ${count(counts.get(region.id) ?? 0)}` : `Отделений в реестре · ${count(counts.get(region.id) ?? 0)}`}</small></span>
            <span className="rank-value">{amount != null ? rubles(amount) : !priced && stat?.assessed ? `${count(stat.deviations)} с отклонениями` : failed ? 'Сводка недоступна' : 'Нет оценки'}
              {amount != null && maxAmount > 0 && <span className="amount-track" aria-hidden="true"><i style={{ width: `${amount / maxAmount * 100}%` }} /></span>}
            </span>
            <ChevronRight className="ranking-arrow" size={16} aria-hidden="true" />
          </AppLink></li>
        })}</ul>}
  </section>
}
