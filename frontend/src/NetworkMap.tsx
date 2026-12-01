import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Expand, Minus, Plus, Scan, Shrink } from 'lucide-react'
import boundaries from './data/region-boundaries.json'
import { officeUrl } from './backend'
import type { NamedRecord, OfficeDirectoryEntry } from './backend'
import { clipTilesToCountry, countryBounds, enableWheelZoom, fitPadding, limitCountryPan } from './map-navigation'
import { needsReview, type OfficeStatus, type RegionStats } from './monitoring-data'
import { count, regionLabel, rubles } from './format'
import { AppLink, Dialog } from './ui'

const shapes = boundaries as (NamedRecord & { polygons: L.LatLngTuple[][][] })[]
const normalize = (name: string) => name.toLowerCase().replaceAll('ё', 'е').replace(/республика/g, '').replace(/[^а-яa-z0-9]/g, '')
const shapeById = new Map(shapes.map(shape => [shape.id, shape]))
const shapeByName = new Map(shapes.map(shape => [normalize(shape.name), shape]))
const alternateNames: Record<string, string> = {
  чеченская: 'Чечня', удмуртская: 'Удмуртия', хантымансийскийюграавтономныйокруг: 'Ханты-Мансийский автономный округ — Югра',
}
function shapeFor(region: NamedRecord) {
  const name = normalize(region.name)
  return shapeById.get(region.id.toUpperCase()) ?? shapeByName.get(normalize(alternateNames[name] ?? name))
}
const textNode = (text: string) => Object.assign(document.createElement('span'), { textContent: text })
// Natural Earth 1:50m populated places, v5.1.2.
const overviewCities: [string, L.LatLngTuple][] = [
  ['Москва', [55.7541, 37.6136]], ['Новосибирск', [55.0319, 82.9581]],
  ['Якутск', [62.035, 129.735]], ['Владивосток', [43.13, 131.91]],
  ['Мурманск', [68.97, 33.1]], ['Норильск', [69.34, 88.225]],
  ['Магадан', [59.575, 150.81]], ['Екатеринбург', [56.852, 60.598]],
]
type MapPoint = { x: number; y: number; office: OfficeDirectoryEntry; location: L.LatLngTuple }

function clusterPoints(points: MapPoint[], radius: number) {
  // Index anchors by cell, also checking neighbours at the cell edges.
  const cells = new Map<string, MapPoint[][]>()
  const groups: MapPoint[][] = []
  for (const point of points) {
    const cx = Math.floor(point.x / radius), cy = Math.floor(point.y / radius)
    let nearest: MapPoint[] | undefined
    let distance = radius
    for (let x = cx - 1; x <= cx + 1; x++) {
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (const group of cells.get(`${x},${y}`) ?? []) {
          const d = Math.hypot(group[0].x - point.x, group[0].y - point.y)
          if (d < distance) { nearest = group; distance = d }
        }
      }
    }
    if (nearest) nearest.push(point)
    else {
      const group = [point]
      const key = `${cx},${cy}`
      const cell = cells.get(key) ?? []
      cell.push(group)
      cells.set(key, cell)
      groups.push(group)
    }
  }
  return groups
}

export default function NetworkMap({ regions, offices, stats, statuses, region, filters, highlighted }: {
  regions: NamedRecord[]; offices: OfficeDirectoryEntry[]; stats: Map<string, RegionStats>; statuses: Map<string, OfficeStatus>
  region?: NamedRecord; highlighted?: string; filters: Record<string, string>
}) {
  const host = useRef<HTMLDivElement>(null)
  const polygons = useRef(new Map<string, L.Polygon>())
  const panel = useRef<HTMLElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [regionChoices, setRegionChoices] = useState<NamedRecord[]>([])
  const [map, setMap] = useState<L.Map>()
  const [level, setLevel] = useState(0)
  const [minLevel, setMinLevel] = useState(1)
  const [group, setGroup] = useState<OfficeDirectoryEntry[] | null>(null)
  const [tilesFailed, setTilesFailed] = useState(false)
  const navigate = useNavigate()
  const search = new URLSearchParams(filters).toString()
  useEffect(() => {
    const changed = () => setExpanded(document.fullscreenElement === panel.current)
    document.addEventListener('fullscreenchange', changed)
    return () => document.removeEventListener('fullscreenchange', changed)
  }, [])
  const positions = useMemo(() => offices.flatMap(office => {
    if (office.latitude == null || office.longitude == null) return []
    const lon = Number(office.longitude)
    const location: L.LatLngTuple = [Number(office.latitude), lon < 0 ? lon + 360 : lon]
    return [{ office, location }]
  }), [offices])
  const outline = region && shapeFor(region)
  const bounds = useMemo(() => {
    const area = L.latLngBounds([])
    if (outline) for (const polygon of outline.polygons) for (const ring of polygon) area.extend(L.latLngBounds(ring))
    if (!region) area.extend(countryBounds)
    for (const point of positions) area.extend(point.location)
    return area.isValid() ? area : countryBounds
  }, [outline, region, positions])
  const reset = useCallback((m: L.Map) => m.fitBounds(bounds, { padding: fitPadding, maxZoom: region ? 14 : 4, animate: false }), [bounds, region])
  useEffect(() => {
    const m = L.map(host.current!, {
      zoomControl: false, scrollWheelZoom: false, zoomSnap: 0.25, minZoom: 1, maxZoom: 19,
      maxBoundsViscosity: 1, zoomAnimation: false, markerZoomAnimation: false, fadeAnimation: false,
    })
    m.createPane('overviewBase').style.zIndex = '190'
    const removeWheelZoom = enableWheelZoom(m)
    const fitCountryToScreen = () => {
      m.setMinZoom(1)
      const minimum = m.getBoundsZoom(countryBounds, false, fitPadding.multiplyBy(2))
      m.setMinZoom(minimum)
      setMinLevel(minimum)
    }
    fitCountryToScreen()
    m.on('resize', fitCountryToScreen)
    m.on('zoomend resize', () => limitCountryPan(m))
    m.attributionControl.setPrefix(false)
    const scale = L.control.scale({ imperial: false }).addTo(m)
    const translateScale = () => {
      const label = scale.getContainer()?.firstElementChild
      if (label?.textContent) label.textContent = label.textContent.replace('km', 'км').replace(/ m$/, ' м')
    }
    m.on('move zoomend', translateScale)
    const tile = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
      maxZoom: 19, updateWhenIdle: true, keepBuffer: 1,
    })
    let failed = false
    tile.on('loading', () => { failed = false })
    tile.on('tileerror', () => { failed = true; setTilesFailed(true) })
    tile.on('load', () => setTilesFailed(failed))
    tile.addTo(m)
    const observer = new ResizeObserver(() => m.invalidateSize({ pan: false }))
    observer.observe(host.current!)
    m.on('zoomend', () => setLevel(m.getZoom()))
    setMap(m)
    return () => { observer.disconnect(); removeWheelZoom(); tile.off(); m.remove() }
  }, [])
  useEffect(() => { if (map) reset(map) }, [map, reset])
  useEffect(() => { if (map) return clipTilesToCountry(map) }, [map])

  useEffect(() => {
    if (!map) return
    const layer = L.layerGroup().addTo(map)
    if (level && level < 5) L.imageOverlay('/overview-basemap.svg', [[-85.05112878, -105], [85.05112878, 290]],
      { pane: 'overviewBase', interactive: false, alt: '' }).addTo(layer)
    if (!region && level && level < 4) {
      // Orientation labels above the thematic polygons; units are independent of zoom.
      const occupied: L.Bounds[] = []
      for (const [name, location] of overviewCities) {
        const point = map.project(location, level)
        const box = L.bounds(point.subtract([4, 8]), point.add([name.length * 7 + 10, 8]))
        if (occupied.some(other => other.intersects(box))) continue
        occupied.push(box)
        const icon = L.divIcon({ className: 'overview-city', html: textNode(name), iconSize: [1, 1], iconAnchor: [0, 0] })
        L.marker(location, { icon, interactive: false, keyboard: false }).addTo(layer)
      }
    }
    const byShape = new Map<string, NamedRecord[]>()
    for (const entry of regions) {
      const id = shapeFor(entry)?.id
      if (id) byShape.set(id, [...byShape.get(id) ?? [], entry])
    }
    for (const shape of region ? (outline ? [outline] : []) : shapes) {
      const entries = byShape.get(shape.id) ?? []
      const rows = entries.map(entry => stats.get(entry.id))
      const fill = rows.some(row => row?.deviations) ? '#e5b760' : rows.some(row => row?.assessed) ? '#7cbda1' : '#c1cbd2'
      const detailed = level >= 8
      const polygon = L.polygon(shape.polygons, {
        className: 'geo-region', color: region ? '#4b78b1' : '#889698', weight: detailed ? 1 : 0.8,
        fillColor: region ? '#a4bbdb' : fill, fillOpacity: detailed ? 0.035 : region ? 0.12 : 0.62,
        interactive: !region && !!entries.length && !detailed,
      }).addTo(layer)
      for (const entry of entries) polygons.current.set(entry.id, polygon)
      if (entries.length && !region && !detailed) {
        const label = textNode(regionLabel(shape.name))
        const stat = rows[0]
        if (entries.length > 1) label.append(document.createElement('br'), 'Выберите регион из реестра')
        else if (stat) {
          label.append(document.createElement('br'), stat.assessed ? `С отклонениями: ${count(stat.deviations)}. Оценено: ${count(stat.assessed)} из ${count(stat.offices)}.` : 'Нет оценки за месяц')
          if (stat.potential != null) label.append(document.createElement('br'), `Потенциал: ${rubles(Number(stat.potential))}`)
        }
        polygon.bindTooltip(label)
        polygon.on('mouseover', () => polygon.setStyle({ color: '#244bef', weight: 2 }))
        polygon.on('mouseout', () => polygon.setStyle({ color: '#889698', weight: 0.8 }))
        polygon.on('click', () => entries.length > 1 ? setRegionChoices(entries) : navigate('/regions/' + encodeURIComponent(entries[0].id) + '?' + search))
      }
    }
    return () => { layer.remove(); polygons.current.clear() }
  }, [map, region, outline, regions, stats, level, navigate, search])

  useEffect(() => {
    const element = highlighted && polygons.current.get(highlighted)?.getElement()
    if (!element) return
    element.classList.add('geo-highlighted')
    return () => element.classList.remove('geo-highlighted')
  }, [highlighted, map, level, regions, stats, region, search])

  useEffect(() => {
    if (!map || !level || (!region && level < 4)) return
    const layer = L.layerGroup().addTo(map)
    const renderMarkers = () => {
      layer.clearLayers()
      const viewport = map.getBounds().pad(0.35)
      const visible = level < 7 ? positions : positions.filter(p => viewport.contains(p.location))
      const points = visible.map(p => ({ ...p, ...map.project(p.location, level) }))
      for (const members of clusterPoints(points, 39)) {
        const { office, location } = members[0]
        const n = members.length
        const status = statuses.get(office.id)
        const tone = needsReview(status) ? 'watch' : status?.status === 'within_expected' ? 'ok' : 'none'
        const title = n > 1 ? 'Отделения в группе: ' + n : office.name
        const icon = L.divIcon({ className: n > 1 ? 'office-cluster' : 'office-marker marker-' + tone,
          html: n > 1 ? String(n) : '', iconSize: [32, 32], iconAnchor: [16, 16] })
        const marker = L.marker(location, { icon, title, keyboard: true }).addTo(layer)
        const element = marker.getElement()
        element?.setAttribute('aria-label', title)
        element?.addEventListener('keydown', event => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopPropagation()
          marker.fire('click')
        })
        if (n === 1) marker.bindTooltip(textNode(office.name), { direction: 'top', permanent: level >= 15, offset: [0, -10] })
        marker.on('click', () => {
          if (n === 1) { navigate(officeUrl(office.id) + '?' + search); return }
          const area = L.latLngBounds(members.map(p => p.location))
          if (area.getNorthEast().equals(area.getSouthWest()) || level >= map.getMaxZoom()) setGroup(members.map(p => p.office))
          else map.setView(area.getCenter(), Math.min(19, Math.max(level + 1, map.getBoundsZoom(area, false, L.point(80, 80)))), { animate: false })
        })
      }
    }
    renderMarkers()
    if (level >= 7) map.on('moveend', renderMarkers)
    return () => { map.off('moveend', renderMarkers); layer.remove() }
  }, [map, level, region, positions, statuses, search, navigate])

  return <section ref={panel} className={'panel map-panel ' + (region ? 'live-region-map' : 'network-map')}>
    <div className={region ? 'region-map-board' : 'map-viewport live-country-viewport'}>
      <div ref={host} className="geographic-map" data-zoom={level} data-overview={level < 5} aria-label={region ? 'Карта отделений, ' + region.name : 'Регионы России'} />
      <h2 className="map-title">{region ? 'Карта отделений' : 'Карта регионов'}</h2>
      {document.fullscreenEnabled && <button className="map-expand" aria-label={expanded ? 'Свернуть карту' : 'Развернуть карту'} title={expanded ? 'Свернуть карту' : 'Развернуть карту'}
        onClick={() => { if (expanded) void document.exitFullscreen(); else void panel.current?.requestFullscreen() }}>
        {expanded ? <Shrink size={17} /> : <Expand size={17} />}
      </button>}
      <div className="map-controls" aria-label="Масштаб карты">
        <button aria-label="Приблизить" title="Приблизить" disabled={!map || level === 19} onClick={() => map?.zoomIn()}><Plus size={17} /></button>
        <button aria-label="Отдалить" title="Отдалить" disabled={!map || level <= minLevel} onClick={() => map?.zoomOut()}><Minus size={17} /></button>
        <button aria-label="Исходный масштаб" title="Исходный масштаб" onClick={() => map && reset(map)}><Scan size={16} /></button>
      </div>
      {tilesFailed && <span className="tile-status" role="status">Подложка загружена не полностью</span>}
    </div>
    {region || level >= 4 ? <div className="map-legend office-legend"><span><i className="group-key">2</i>Группа отделений</span><span><i className="point-watch" />Требует проверки</span><span><i className="point-ok" />В диапазоне</span><span><i className="point-none" />Нет оценки</span></div>
      : <div className="map-legend"><span><i className="legend-swatch region-fill--watch" />Есть отклонения</span><span><i className="legend-swatch region-fill--ok" />В диапазоне</span><span><i className="legend-swatch region-fill--none" />Нет оценки</span></div>}
    {region && positions.length < offices.length && <p className="panel-foot">Отделения без координат доступны в списке ({offices.length - positions.length}).</p>}
    {regionChoices.length > 0 && <Dialog title="Регион в реестре" onClose={() => setRegionChoices([])}>
      <ul className="cluster-list">{regionChoices.map(entry => <li key={entry.id}><AppLink to={'/regions/' + encodeURIComponent(entry.id)} query={filters}>{entry.name}</AppLink>
        <small>{stats.has(entry.id) ? `Отделений: ${count(stats.get(entry.id)!.offices)}` : 'Нет оценки за месяц'}</small></li>)}</ul>
    </Dialog>}
    {group && <Dialog title="Отделения в этой точке" onClose={() => setGroup(null)}>
      <ul className="cluster-list">{group.map(office => <li key={office.id}><AppLink to={officeUrl(office.id)} query={filters}>{office.name}</AppLink><small>{office.address}</small></li>)}</ul>
    </Dialog>}
  </section>
}
