import { useCallback, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { apiMessage, listAll, monthLabel, officeUrl, useApiQuery, type Api, type NamedRecord, type OfficeRecord } from './backend'
import type { SupplyReport } from './heat-report'
import { matchesOffice } from './OfficePicker'
import { MonthFields, useAnalysisFilters } from './office-analysis'
import { AppLink, Badge, Breadcrumbs, Empty, PageTitle, PanelHeading, Summary } from './ui'
import { usePages } from './list-search'

type Connection = { resource_id: string; office_id: string }
type Counts = Pick<SupplyReport, 'checked_days' | 'insufficient_data_days' | 'below_tolerance_days' | 'above_tolerance_days'>
type Row = { office: OfficeRecord; counts?: Counts }
const flagged = ({ counts }: Row) => !!counts && counts.below_tolerance_days + counts.above_tolerance_days > 0

async function loadChecks(api: Api, offices: OfficeRecord[], month: string, signal: AbortSignal, progress: (done: number) => void) {
  const rows: Row[] = []
  // The API serves one full statement per office. Keep only the counters and bound concurrency.
  for (let i = 0; i < offices.length; i += 6) {
    signal.throwIfAborted()
    const batch = offices.slice(i, i + 6)
    const results = await Promise.allSettled(batch.map(office =>
      api<SupplyReport>(officeUrl(office.id) + '/heat-supply?month=' + month + '-01', { signal })))
    signal.throwIfAborted()
    results.forEach((result, j) => {
      const office = batch[j]
      if (result.status === 'rejected') { rows.push({ office }); return }
      const { checked_days, insufficient_data_days, below_tolerance_days, above_tolerance_days } = result.value
      rows.push({ office, counts: { checked_days, insufficient_data_days, below_tolerance_days, above_tolerance_days } })
    })
    progress(rows.length)
  }
  return rows
}

export function SupplierOverview({ api, ownRegion }: { api: Api; ownRegion?: string }) {
  const [params] = useSearchParams()
  const region = ownRegion ?? params.get('region') ?? ''
  const { month, update } = useAnalysisFilters(api, undefined, false)
  const [retry, setRetry] = useState(0)
  const catalog = useApiQuery(useCallback(async (signal: AbortSignal) => {
    const [regions, offices, connections] = await Promise.all([
      listAll<NamedRecord>(api, '/regions', signal),
      listAll<OfficeRecord>(api, ownRegion ? '/offices?' + new URLSearchParams({ region_id: ownRegion }) : '/offices', signal),
      listAll<Connection>(api, '/office-resources', signal),
    ])
    const heated = new Set(connections.filter(c => c.resource_id === 'heat').map(c => c.office_id))
    return { regions, offices: offices.filter(o => heated.has(o.id)) }
  }, [api, ownRegion, retry]))
  const offices = catalog?.data?.offices
  const [loaded, setLoaded] = useState(0)
  const checks = useApiQuery(useCallback((signal: AbortSignal) => {
    setLoaded(0)
    return offices ? loadChecks(api, offices, month, signal, setLoaded) : Promise.resolve([])
  }, [api, offices, month]))
  const names = new Map(catalog?.data?.regions.map(r => [r.id, r.name]))
  const rows = checks?.data?.filter(row => !region || row.office.region_id === region) ?? []
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const id = row.office.region_id
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id)!.push(row)
  }
  const regions = [...groups].sort(([, a], [, b]) => b.filter(flagged).length - a.filter(flagged).length)
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const visible = rows.filter(row => matchesOffice(row.office, search) &&
    (filter === 'all' || (filter === 'flagged' ? flagged(row) : filter === 'failed' ? !row.counts : !!row.counts?.insufficient_data_days)))
    .sort((a, b) => Number(flagged(b)) - Number(flagged(a)) || a.office.name.localeCompare(b.office.name, 'ru', { numeric: true }))
  const page = usePages(visible, [region, filter, search, month])
  const failed = rows.filter(row => !row.counts).length
  const known = rows.length > failed
  const error = catalog?.error ?? checks?.error
  const retryButton = <button className="button" onClick={() => setRetry(n => n + 1)}>Повторить загрузку</button>
  const regionName = names.get(region) ?? 'Регион'
  return <>
    <Breadcrumbs items={[
      { label: ownRegion ? 'Мой регион' : 'Обзор сети', to: ownRegion ? '/my-region' : '/' },
      ...(!ownRegion && region ? [{ label: 'Контроль поставщиков', to: '/suppliers' }, { label: regionName }] : [{ label: 'Контроль поставщиков' }]),
    ]} />
    <PageTitle title="Контроль поставщиков" context={'Поставка тепла · ' + (region ? regionName : 'Вся сеть')}>
      <div className="filters live-filters"><MonthFields month={month} onChange={m => update('period', m)} /></div>
    </PageTitle>
    {error ? <section className="panel"><Empty title="Не удалось загрузить сводку" description={apiMessage(error)}>{retryButton}</Empty></section>
      : !offices || !checks?.data ? <p className="panel-foot" role="status">Загружаем сверки поставки за {monthLabel(month)}{offices?.length ? ` · ${loaded} из ${offices.length}` : '…'}</p> : <>
        <Summary metrics={[
          { label: 'Отделения с отоплением', value: rows.length, tone: 'info' },
          { label: 'С выходами за допуск', value: known ? rows.filter(flagged).length : '—', tone: rows.some(flagged) ? 'warning' : undefined },
          { label: 'С пропусками данных', value: known ? rows.filter(r => r.counts?.insufficient_data_days).length : '—', tone: 'muted' },
        ]} />
        {failed > 0 && <p className="notice" role="alert">Не удалось загрузить сверки для {failed} из {rows.length} отделений. Показаны доступные результаты. {retryButton}</p>}
        <section className="panel"><PanelHeading title={region ? 'Отделения региона' : 'Регионы сети'} subtitle={monthLabel(month)} />
          {!rows.length ? <Empty title="Нет отделений с отоплением" description="В реестре выбранной области нет отделений с подключённым отоплением." />
            : region ? <>
              <div className="supplier-filters"><label className="field-control">Результат сверки<select value={filter} onChange={e => setFilter(e.target.value)}>
                <option value="all">Все отделения</option><option value="flagged">Есть выходы за допуск</option>
                <option value="missing">Есть пропуски данных</option><option value="failed">Ошибка загрузки</option>
              </select></label><label className="field-control">Поиск отделения<input type="search" placeholder="Название, адрес или индекс" value={search} onChange={e => setSearch(e.target.value)} /></label></div>
              {visible.length ? <ul className="supply-list">{page.rows.map(({ office, counts }) =>
                <li key={office.id}><AppLink to={officeUrl(office.id)} query={{ tab: 'heat-supply', period: month, from: 'suppliers' }}>
                  <span><strong>{office.name}</strong><small>{office.address}</small></span>
                  {counts ? <span><Badge tone={flagged({ office, counts }) ? 'yellow' : counts.checked_days ? 'green' : 'gray'}>
                    {flagged({ office, counts }) ? 'За допуском дней: ' + (counts.below_tolerance_days + counts.above_tolerance_days) :
                      counts.checked_days ? 'В допуске за проверенные дни' : 'Недостаточно данных'}</Badge>
                    <small>Проверено дней: {counts.checked_days} · Пропуски: {counts.insufficient_data_days}</small></span> :
                    <Badge tone="gray">Ошибка загрузки</Badge>}
                </AppLink></li>)}</ul> : <p className="panel-foot">По выбранным условиям отделений нет.</p>}
              {page.controls}
            </> : <div className="table-scroll"><table className="data-table supplier-regions"><thead><tr>
              <th>Регион</th><th>С отоплением</th><th>С выходами за допуск</th><th>С пропусками</th><th>Сверок загружено</th>
            </tr></thead><tbody>{regions.map(([id, group]) => {
              const loaded = group.filter(row => row.counts)
              const deviations = group.filter(flagged).length
              return <tr key={id}><td><AppLink to="/suppliers" query={{ region: id, period: month }}>{names.get(id) ?? id}</AppLink></td>
                <td>{group.length}</td><td><Badge tone={deviations ? 'yellow' : 'gray'}>{loaded.length ? deviations : '—'}</Badge></td>
                <td>{loaded.length ? loaded.filter(r => r.counts?.insufficient_data_days).length : '—'}</td><td>{loaded.length} из {group.length}</td></tr>
            })}</tbody></table></div>}
        </section>
      </>}
  </>
}
