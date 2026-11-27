import L from 'leaflet'
import outline from './data/country-outline.json'

const rings = outline as L.LatLngTuple[][]
export const countryBounds = L.latLngBounds(rings.flat())
export const fitPadding = L.point(18, 18)

export function clipTilesToCountry(map: L.Map) {
  // The path and the tiles share Leaflet layer coordinates, including during a drag.
  const renderer = L.svg({ padding: 1 })
  const land = L.polygon(rings, { renderer, stroke: false, fillOpacity: 0, interactive: false, smoothFactor: 0.5 }).addTo(map)
  const path = land.getElement() as SVGPathElement
  const id = 'country-' + L.Util.stamp(map)
  path.id = id
  const defs = L.SVG.create('defs')
  const clip = L.SVG.create('clipPath')
  clip.id = id + '-tiles'
  const use = L.SVG.create('use')
  use.setAttribute('href', '#' + id)
  use.setAttribute('clip-rule', 'evenodd')
  clip.appendChild(use)
  defs.appendChild(clip)
  path.ownerSVGElement!.appendChild(defs)
  const tiles = map.getPane('tilePane')!
  tiles.style.clipPath = 'url(#' + clip.id + ')'
  return () => {
    tiles.style.clipPath = ''
    defs.remove()
    land.remove()
    renderer.remove()
  }
}

export function limitCountryPan(map: L.Map) {
  // Leave room to drag the overview and to centre an office near the border.
  const margin = map.getSize().multiplyBy(0.4)
  const nw = map.project(countryBounds.getNorthWest()).subtract(margin)
  const se = map.project(countryBounds.getSouthEast()).add(margin)
  map.setMaxBounds(L.latLngBounds(map.unproject(nw), map.unproject(se)))
}

export function enableWheelZoom(map: L.Map) {
  const element = map.getContainer()
  let accumulated = 0
  let lastEvent = -Infinity
  let lastStep = -Infinity
  function wheel(event: WheelEvent) {
    if (!event.deltaY) return
    event.preventDefault()
    const now = performance.now()
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 24
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? element.clientHeight : 1
    const delta = event.deltaY * unit
    if (now - lastEvent > 180 || Math.sign(delta) !== Math.sign(accumulated)) accumulated = 0
    lastEvent = now
    if (now - lastStep < 250) return
    accumulated += delta
    if (Math.abs(accumulated) < 64) return
    const zoom = map.getZoom() - Math.sign(accumulated) * 0.5
    accumulated = 0
    lastStep = now
    if (zoom >= map.getMinZoom() && zoom <= map.getMaxZoom()) {
      map.setZoomAround(map.mouseEventToContainerPoint(event), zoom, { animate: false })
    }
  }
  element.addEventListener('wheel', wheel, { passive: false })
  return () => element.removeEventListener('wheel', wheel)
}
