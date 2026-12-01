import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { Maximize, Minus, Plus } from 'lucide-react'
import boundaries from './data/region-boundaries.json'
import { officeUrl } from './backend'
import type { NamedRecord, OfficeDirectoryEntry } from './backend'
import { clipTilesToCountry, countryBounds, enableWheelZoom, fitPadding, limitCountryPan } from './map-navigation'
import { needsReview, type OfficeStatus, type RegionStats } from './monitoring-data'
import { AppLink, Dialog, PanelHeading } from './ui'

const shapes = boundaries as (NamedRecord & { polygons: L.LatLngTuple[][][] })[]
const normalize = (name: string) => name.toLowerCase().replaceAll('ё', 'е').replace(/республика/g, '').replace(/[^а-яa-z0-9]/g, '')
function shapeFor(region: NamedRecord) {
  return shapes.find(s => s.id === region.id.toUpperCase() || normalize(s.name) === normalize(region.name))
}
const textNode = (text: string) => Object.assign(document.createElement('span'), { textContent: text })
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

export default function NetworkMap({ regions, offices, stats, statuses, region, filters }: {
  regions: NamedRecord[]; offices: OfficeDirectoryEntry[]; stats: Map<string, RegionStats>; statuses: Map<string, OfficeStatus>
  region?: NamedRecord; filters: Record<string, string>
}) {
  const host = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<L.Map>()
  const [level, setLevel] = useState(0)
  const [minLevel, setMinLevel] = useState(1)
  const [group, setGroup] = useState<OfficeDirectoryEntry[] | null>(null)
  const [tilesFailed, setTilesFailed] = useState(false)
  const navigate = useNavigate()
  const search = new URLSearchParams(filters).toString()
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
    L.control.scale({ imperial: false }).addTo(m)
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
    const byId = new Map(regions.map(r => [shapeFor(r)?.id, r]))
    for (const shape of region ? (outline ? [outline] : []) : shapes) {
      const entry = byId.get(shape.id)
      const stat = entry && stats.get(entry.id)
      const fill = stat?.deviations ? '#ce8d34' : stat?.assessed ? '#5d997d' : '#a6b2bc'
      const detailed = level >= 8
      const polygon = L.polygon(shape.polygons, {
        className: 'geo-region', color: region ? '#527799' : '#6b8291', weight: detailed ? 1 : 0.8,
        fillColor: region ? '#96bbd3' : fill, fillOpacity: detailed ? 0.035 : region ? 0.13 : stat ? 0.56 : 0.20,
        interactive: !region && !!entry && !detailed,
      }).addTo(layer)
      if (entry && !region && !detailed) {
        const label = textNode(entry.name)
        if (stat) {
          label.append(document.createElement('br'), stat.assessed ? `С отклонениями: ${stat.deviations}. Оценено: ${stat.assessed} из ${stat.offices}.` : 'Нет оценки за месяц')
          if (stat.potential != null) label.append(document.createElement('br'), `Потенциал: ${Number(stat.potential).toLocaleString('ru-RU')} ₽`)
        }
        polygon.bindTooltip(label)
        polygon.on('click', () => navigate('/regions/' + encodeURIComponent(entry.id) + '?' + search))
      }
    }
    return () => { layer.remove() }
  }, [map, region, outline, regions, stats, level, navigate, search])

  useEffect(() => {
    if (!map || !level || (!region && level < 4)) return
    const layer = L.layerGroup().addTo(map)
    const points = positions.map(p => ({ ...p, ...map.project(p.location, level) }))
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
    return () => { layer.remove() }
  }, [map, level, region, positions, statuses, search, navigate])

  return <section className={'panel ' + (region ? 'live-region-map' : 'network-map')}>
    <PanelHeading title={region ? 'Карта отделений' : 'Карта регионов'} />
    <div className={region ? 'region-map-board' : 'map-viewport live-country-viewport'}>
      <div ref={host} className="geographic-map" data-zoom={level} aria-label={region ? 'Карта отделений, ' + region.name : 'Регионы России'} />
      <div className="map-controls" aria-label="Масштаб карты">
        <button aria-label="Приблизить" title="Приблизить" disabled={!map || level === 19} onClick={() => map?.zoomIn()}><Plus size={17} /></button>
        <button aria-label="Отдалить" title="Отдалить" disabled={!map || level <= minLevel} onClick={() => map?.zoomOut()}><Minus size={17} /></button>
        <button aria-label="Исходный масштаб" title="Исходный масштаб" onClick={() => map && reset(map)}><Maximize size={16} /></button>
      </div>
      {tilesFailed && <span className="tile-status" role="status">Подложка загружена не полностью</span>}
    </div>
    {region || level >= 4 ? <div className="map-legend office-legend"><span><i className="group-key">2</i>Группа отделений</span><span><i className="point-watch" />Требует проверки</span><span><i className="point-ok" />В диапазоне</span><span><i className="point-none" />Нет оценки</span></div>
      : <div className="map-legend"><span><i className="legend-swatch region-fill--watch" />Есть отклонения</span><span><i className="legend-swatch region-fill--ok" />В диапазоне</span><span><i className="legend-swatch region-fill--none" />Нет оценки</span></div>}
    {region && positions.length < offices.length && <p className="panel-foot">Отделения без координат доступны в списке ({offices.length - positions.length}).</p>}
    {group && <Dialog title="Отделения в этой точке" onClose={() => setGroup(null)}>
      <ul className="cluster-list">{group.map(office => <li key={office.id}><AppLink to={officeUrl(office.id)} query={filters}>{office.name}</AppLink><small>{office.address}</small></li>)}</ul>
    </Dialog>}
  </section>
}
