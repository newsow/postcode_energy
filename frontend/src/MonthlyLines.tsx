import { useEffect, useRef, useState } from 'react'
import { monthLabel, previousMonth } from './backend'
import { quantity } from './format'

export function lastSixMonths(month: string) {
  const months = [month]
  while (months.length < 6) months.unshift(previousMonth(months[0]))
  return months
}

export type ChartPoint = { value: number | null; label?: string }
type Series = { name: string; points: ChartPoint[] }

export function MonthlyLines({ months, series, unit, title }: {
  months: string[]; series: Series[]; unit: string; title: string
}) {
  const [picked, pick] = useState('')
  const selected = months.includes(picked) ? months.indexOf(picked) : months.length - 1
  const ref = useRef<HTMLElement>(null)
  const [width, resize] = useState(700)
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => resize(Math.max(240, entry.contentRect.width)))
    observer.observe(ref.current!)
    return () => observer.disconnect()
  }, [])
  const maximum = Math.max(0, ...series.flatMap(s => s.points.map(p => p.value ?? 0)))
  const rough = (maximum || 1) / 4
  const scale = 10 ** Math.floor(Math.log10(rough))
  const step = ([1, 2, 2.5, 5, 10].find(n => n * scale >= rough) ?? 10) * scale
  const ceiling = Math.max(1, Math.ceil((maximum || 1) / step)) * step
  const top = 14, bottom = 156, left = width < 420 ? 52 : 72
  const gap = (width - left - 12) / months.length
  const x = (i: number) => left + (i + 0.5) * gap
  const y = (v: number) => bottom - (v / ceiling) * (bottom - top)
  const axis = new Intl.NumberFormat('ru-RU', { notation: 'compact', maximumSignificantDigits: 3 })
  const anyValue = series.some(s => s.points.some(p => p.value != null))

  return <figure className="monthly-lines" aria-label={title} ref={ref}>
    <figcaption className="series-legend">{series.map((s, i) => <span key={i} data-series={i}>{s.name}</span>)}</figcaption>
    {anyValue ? <svg viewBox={`0 0 ${width} 195`} role="group" aria-label={`${title}, ${unit}`}>
      {Array.from({ length: Math.round(ceiling / step) + 1 }, (_, i) => <g key={i}>
        <line className="heat-grid" x1={left} x2={width - 8} y1={y(i * step)} y2={y(i * step)} />
        <text x={left - 8} y={y(i * step) + 4} textAnchor="end">{axis.format(i * step)}</text>
      </g>)}
      <line className="heat-crosshair" x1={x(selected)} x2={x(selected)} y1={top} y2={bottom} />
      {series.map((s, index) => {
        const path = s.points.map(({ value }, i) => value == null ? '' :
          `${i && s.points[i - 1].value != null ? 'L' : 'M'} ${x(i)} ${y(value)}`).join(' ')
        return <g key={index} data-series={index}><path d={path} className="series-line" />
          {s.points.map(({ value }, i) => value == null ? null : index === 0
            ? <circle key={i} className="series-dot" cx={x(i)} cy={y(value)} r={4} />
            : <rect key={i} className="series-dot" x={x(i) - 3} y={y(value) - 3} width={6} height={6} />)}
        </g>
      })}
      {months.map((month, i) => <g key={month}>
        <text x={x(i)} y={178} textAnchor="middle">{monthLabel(month).slice(0, 3)}</text>
        <rect className="heat-day-hit" x={x(i) - gap / 2} y={top} width={gap} height={173}
          role="button" tabIndex={0} aria-pressed={i === selected} aria-label={monthLabel(month)}
          onPointerEnter={e => { if (e.pointerType === 'mouse') pick(month) }}
          onClick={() => pick(month)} onFocus={() => pick(month)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(month) } }} />
      </g>)}
    </svg> : <p className="panel-foot">За выбранные шесть месяцев нет значений для графика.</p>}
    <div className="chart-readout" aria-live="polite"><strong>{monthLabel(months[selected])}</strong>
      {series.map((s, i) => {
        const point = s.points[selected]
        return <span key={i} data-series={i}><b>{s.name}</b> <span className={point.value == null ? undefined : 'series-value'}>{point.value == null ? point.label ?? 'Нет данных' : quantity(point.value) + ' ' + unit}</span></span>
      })}
    </div>
  </figure>
}
