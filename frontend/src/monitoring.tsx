import { useCallback, useState } from 'react'
import { apiMessage, localMonthBounds, monthLabel, officeUrl, useApiQuery } from './backend'
import type { Api, NamedRecord, OfficeRecord } from './backend'
import { count, coverage, regionsGeometry, resources, rubles } from './format'
import { useDirectory } from './live-offices'
import { AnalysisFilters, useAnalysisFilters } from './office-analysis'
import { AppLink, Badge, Empty, PageTitle, PanelHeading, Summary } from './ui'

interface RegionStats { id: string; offices: number; assessed: number; deviations: number; charge: string | null; billed: number; potential: string | null }
interface OfficeStatus { id: string; status: string; peer_status: string | null }
interface MonitoringData { regions: RegionStats[]; offices: OfficeStatus[] }
type Geometry = (typeof regionsGeometry)[number]

const regionUrl = (id: string) => `/regions/${encodeURIComponent(id)}`
const normalize = (name: string) => name.toLowerCase().replaceAll('ё', 'е').replace(/[^а-яa-z0-9]/g, '')
const aliases: Record<string, string> = { 'татарстан': 'TA', 'адыгея': 'AD', 'бурятия': 'BU', 'якутия': 'SA', 'саха': 'SA' }

function shapeFor(region: NamedRecord) {
  const name = normalize(region.name)
  return regionsGeometry.find((shape) => shape.id === region.id.toUpperCase() || shape.id === aliases[name] || normalize(shape.name) === name)
}

function mapTone(stat?: RegionStats) {
  if (stat?.deviations) return 'watch'
  return stat?.assessed ? 'ok' : 'none'
}

function statusText(stat?: RegionStats) {
  return stat?.deviations ? 'Требует внимания' : stat?.assessed ? 'Оценено, отклонений нет' : 'Недостаточно данных'
}

function CountryMap({ regions, stats, filters }: { regions: NamedRecord[]; stats: Map<string, RegionStats>; filters: Record<string, string> }) {
  const [hover, setHover] = useState<string | null>(null)
  const byShape = new Map(regions.flatMap((entry) => {
    const shape = shapeFor(entry)
    return shape ? [[shape.id, entry] as const] : []
  }))
  const active = hover && (byShape.get(hover) ?? regionsGeometry.find((entry) => entry.id === hover))
  const activeStats = active ? stats.get(active.id) : undefined
  return <section className="panel network-map" aria-label="Карта регионов">
    <PanelHeading title="Карта регионов" />
    <div className="map-viewport live-country-viewport">
      <svg className="country-map" viewBox="0 0 884 540" aria-label="Регионы России">
        {regionsGeometry.map((shape) => {
          const region = byShape.get(shape.id) ?? shape
          const stat = region ? stats.get(region.id) : undefined
          const path = <path className={`region-fill region-fill--${mapTone(stat)}`} d={shape.path} transform={`translate(${shape.x} ${shape.y})`}>
            <title>{shape.name} · {statusText(stat)}</title>
          </path>
          return <AppLink className="map-region" key={shape.id} to={regionUrl(region.id)} query={filters}
            aria-label={`${region.name} · ${statusText(stat)}`}
            onPointerEnter={() => setHover(shape.id)} onPointerLeave={() => setHover(null)}
            onFocus={() => setHover(shape.id)} onBlur={() => setHover(null)}>{path}</AppLink>
        })}
      </svg>
      {active && <div className="map-tooltip live-map-tooltip" role="tooltip"><strong>{active.name}</strong>
        <span>{statusText(activeStats)}</span>
        <span>Покрытие · {coverage(activeStats?.assessed ?? 0, activeStats?.offices ?? 0)}</span>
        <span>Потенциал · {rubles(activeStats?.potential == null ? null : Number(activeStats.potential))}</span>
      </div>}
    </div>
    <div className="map-legend">
      <span><i className="legend-swatch region-fill--watch" />Требует внимания</span>
      <span><i className="legend-swatch region-fill--ok" />Оценено, отклонений нет</span>
      <span><i className="legend-swatch region-fill--none" />Недостаточно данных</span>
    </div>
  </section>
}

const radians = Math.PI / 180
const coneLatitude = (latitude: number) => Math.tan(Math.PI / 4 + latitude / 2)
const stdParallel1 = 49 * radians
const stdParallel2 = 70 * radians
const cone = Math.log(Math.cos(stdParallel1) / Math.cos(stdParallel2)) /
  Math.log(coneLatitude(stdParallel2) / coneLatitude(stdParallel1))
const coneFactor = Math.cos(stdParallel1) * coneLatitude(stdParallel1) ** cone / cone
const originRadius = coneFactor / coneLatitude(61 * radians) ** cone

// The bundled region paths use a Lambert conformal conic projection fitted to an 884 × 540 canvas.
function projectedPoint(latitude: number, longitude: number) {
  const angle = cone * (((longitude - 100 + 540) % 360 - 180) * radians)
  const radius = coneFactor / coneLatitude(latitude * radians) ** cone
  return {
    x: 477.958184 + 664.648395 * radius * Math.sin(angle),
    y: 345.471861 + 664.648395 * (radius * Math.cos(angle) - originRadius),
  }
}

function RegionMap({ region, offices, statuses, filters }: {
  region: NamedRecord; offices: OfficeRecord[]; statuses: Map<string, OfficeStatus>; filters: Record<string, string>
}) {
  const shape: Geometry | undefined = shapeFor(region)
  const [zoom, setZoom] = useState(false)
  const points = offices.flatMap((office) => office.latitude == null || office.longitude == null ? [] : [
    { office, ...projectedPoint(Number(office.latitude), Number(office.longitude)) },
  ])
  const boundary = shape ? [...shape.path.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)]
    .map((match) => ({ x: shape.x + Number(match[1]), y: shape.y + Number(match[2]) })) : []
  const bounds = zoom && points.length ? points : [...boundary, ...points]
  const minX = Math.min(...bounds.map(({ x }) => x)), maxX = Math.max(...bounds.map(({ x }) => x))
  const minY = Math.min(...bounds.map(({ y }) => y)), maxY = Math.max(...bounds.map(({ y }) => y))
  const scale = Math.min(444 / Math.max(maxX - minX, 2), 250 / Math.max(maxY - minY, 2))
  const left = 260 - (minX + maxX) / 2 * scale
  const top = 160 - (minY + maxY) / 2 * scale
  const positions = new Map<string, number>()
  return <section className="panel live-region-map">
    <PanelHeading title="Карта отделений" subtitle={region.name} end={shape && points.length > 0 && <button
      className="button" aria-pressed={zoom} onClick={() => setZoom((value) => !value)}>{zoom ? 'Весь регион' : 'К отделениям'}</button>} />
    {!bounds.length ? <Empty title="Точек на карте пока нет" description="Когда в паспорте отделения появятся координаты, оно будет видно на карте." />
      : <div className="region-map-board">
        <svg viewBox="0 0 520 320" aria-label={`Местоположение отделений — ${region.name}`}>
          {shape && <path d={shape.path} transform={`translate(${left + shape.x * scale} ${top + shape.y * scale}) scale(${scale})`} className="region-outline" />}
          {points.map(({ office, x: mx, y: my }, index) => {
            const x = left + mx * scale
            const y = top + my * scale
            const key = `${Math.round(x / 24)}:${Math.round(y / 24)}`
            const stack = positions.get(key) ?? 0
            positions.set(key, stack + 1)
            const offset = stack ? 27 * Math.ceil(stack / 2) * (stack % 2 ? 1 : -1) : 0
            const status = statuses.get(office.id)
            const attention = status?.status === 'review_required' || status?.peer_status === 'persistently_above_peers'
            return <AppLink className="office-pin live-office-pin" key={office.id} to={officeUrl(office.id)} query={filters}
              aria-label={office.name}>
              {!!offset && <line x1={x} y1={y} x2={x + offset} y2={y - 13} className="pin-guide" />}
              <g transform={`translate(${x + offset} ${y + (offset ? -13 : 0)})`}>
                <circle className="pin-halo" r="15" />
                <circle className={`pin-center ${attention ? 'pin--red' : 'live-pin-blue'}`} r="10" />
                <text className="pin-index" textAnchor="middle" dy=".35em">{index + 1}</text>
                <title>{office.name} · {office.address}</title>
              </g>
            </AppLink>
          })}
        </svg>
      </div>}
    {offices.length > points.length && <p className="panel-foot">Без координат: {count(offices.length - points.length)}. Их можно открыть из списка.</p>}
  </section>
}

const totalAmount = (rows: RegionStats[], key: 'charge' | 'potential') =>
  rows.some((row) => row[key] != null) ? rows.reduce((sum, row) => sum + Number(row[key] ?? 0), 0) : null

export function MonitoringView({ api, regionId }: { api: Api; regionId?: string }) {
  const directory = useDirectory(api, regionId)
  const filters = useAnalysisFilters(api)
  const search = new URLSearchParams({ resource: filters.resource, ...localMonthBounds(filters.month), ...(regionId ? { region_id: regionId } : {}) })
  const path = '/monitoring?' + search
  const load = useCallback((signal: AbortSignal) => filters.pending ? Promise.resolve(null) : api<MonitoringData>(path, { signal }), [api, filters.pending, path])
  const result = useApiQuery(load)
  const data = result?.data
  const [offices, regions] = directory?.data ?? [[], []]
  const officeCounts = new Map<string, number>()
  for (const office of offices) officeCounts.set(office.region_id, (officeCounts.get(office.region_id) ?? 0) + 1)
  const region = regionId ? regions.find((entry) => entry.id === regionId) ?? regionsGeometry.find((entry) => entry.id === regionId) : undefined
  const filterQuery = { resource: filters.resource, period: filters.month }
  const rows = data?.regions ?? []
  const stats = new Map(rows.map((entry) => [entry.id, entry]))
  const statuses = new Map(data?.offices.map((entry) => [entry.id, entry]))
  const assessed = rows.reduce((sum, row) => sum + row.assessed, 0)
  const attention = rows.filter((row) => row.deviations > 0)
  const ordered = regions.filter((entry) => officeCounts.has(entry.id)).sort((a, b) => {
    const av = stats.get(a.id), bv = stats.get(b.id)
    return Number(bv?.potential ?? -1) - Number(av?.potential ?? -1)
      || (bv?.deviations ?? 0) - (av?.deviations ?? 0)
      || (bv?.offices ?? 0) - (av?.offices ?? 0) || a.name.localeCompare(b.name, 'ru')
  })
  const withPotential = ordered.filter((row) => stats.get(row.id)?.potential != null)
  const ranked = withPotential.length ? withPotential.slice(0, 5) : ordered
  return <>
    <PageTitle title={regionId ? region?.name ?? 'Мой регион' : 'Мониторинг сети'} context={`${resources[filters.resource].name} · ${monthLabel(filters.month)}`}>
      <AnalysisFilters filters={filters} />
    </PageTitle>
    {directory?.error && <p className="notice" role="alert">{apiMessage(directory.error)}</p>}
    {!!result?.error && <p className="notice" role="alert">{apiMessage(result.error)}</p>}
    <Summary metrics={[
      { label: 'Начисления', value: data ? rubles(totalAmount(rows, 'charge')) : '—',
        hint: rows.some((item) => item.charge != null) ? `Полный расчёт у ${count(rows.reduce((sum, item) => sum + item.billed, 0))} из ${count(offices.length)} отделений` : undefined },
      { label: 'Потенциал снижения платежей', value: data ? rubles(totalAmount(rows, 'potential')) : '—' },
      { label: regionId ? 'Отделений требуют внимания' : 'Регионов требуют внимания',
        value: data && assessed ? count(regionId ? rows.reduce((sum, row) => sum + row.deviations, 0) : attention.length) : '—' },
      { label: 'Покрытие оценкой', value: data ? coverage(assessed, offices.length) : '—',
        hint: data && offices.length ? `${count(assessed)} из ${count(offices.length)} отделений` : undefined },
    ]} />
    {regionId ? <div className="network-layout live-region-layout">
      {region && <RegionMap region={region} offices={offices} statuses={statuses} filters={filterQuery} />}
      <section className="panel"><PanelHeading title="Отделения региона" />
        {!directory ? <p className="panel-foot" role="status">Загружаем отделения…</p>
          : !offices.length ? <Empty title="Отделений пока нет" description="Когда администратор добавит отделения, здесь появятся их карточки." />
            : <div className="table-scroll"><table className="data-table"><thead><tr><th>Отделение</th><th>Статус за месяц</th></tr></thead>
              <tbody>{[...offices].sort((a, b) => Number(statuses.get(b.id)?.status === 'review_required') - Number(statuses.get(a.id)?.status === 'review_required'))
                .map((office) => {
                  const row = statuses.get(office.id)
                  const persistent = row?.peer_status === 'persistently_above_peers'
                  const review = row?.status === 'review_required' || persistent
                  return <tr key={office.id}><td><AppLink to={officeUrl(office.id)} query={filterQuery}>{office.name}</AppLink><small className="table-address">{office.address}</small></td>
                    <td><Badge tone={review ? 'yellow' : row?.status === 'within_expected' ? 'green' : 'gray'}>{persistent ? 'Устойчиво выше аналогов'
                      : review ? 'Требуется проверка' : row?.status === 'within_expected' ? 'В ожидаемом диапазоне' : 'Нет оценки'}</Badge></td></tr>
                })}</tbody></table></div>}
      </section>
    </div> : <div className="network-layout live-network-layout">
      <CountryMap regions={regions} stats={stats} filters={filterQuery} />
      <section className="panel region-ranking">
        <PanelHeading title={withPotential.length ? 'Регионы с наибольшим потенциалом снижения платежей' : 'Регионы'} subtitle={!withPotential.length && assessed ? 'Потенциал снижения платежей пока не рассчитан.' : undefined} />
        {!directory ? <p className="panel-foot" role="status">Загружаем регионы…</p> : !ranked.length
          ? <Empty title="Сеть пока не заполнена" description="Когда администратор добавит регионы и отделения, здесь появится обзор сети." />
          : <ul className="ranking-list live-ranking">{ranked.map((item) => {
            const stat = stats.get(item.id)
            return <li key={item.id}><AppLink className="live-rank-item" to={regionUrl(item.id)} query={filterQuery}>
              <span><strong>{item.name}</strong><small>{count(officeCounts.get(item.id) ?? 0)} отделений{stat?.assessed ? ` · ${count(stat.deviations)} с отклонениями · оценка у ${coverage(stat.assessed, stat.offices)}` : ''}</small></span>
              <span>{stat?.potential != null ? rubles(Number(stat.potential)) : statusText(stat)}</span>
            </AppLink></li>
          })}</ul>}
      </section>
    </div>}
  </>
}
