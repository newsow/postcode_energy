import { useEffect, useRef, useState } from 'react'
import { dayLabel, degrees, outside, statusLabels, type SupplyDay } from './heat-report'

// Separate missing days and changes of contract version into distinct chart segments.
function segments(days: SupplyDay[], available: (day: SupplyDay) => boolean) {
  const groups: number[][] = []
  days.forEach((day, i) => {
    if (!available(day)) return
    const last = groups.at(-1)
    if (last && last.at(-1) === i - 1 && days[i - 1].schedule_id === day.schedule_id) last.push(i)
    else groups.push([i])
  })
  return groups
}

export function HeatChart({ days, selected, select }: { days: SupplyDay[]; selected: string; select: (day: SupplyDay) => void }) {
  const schedule = segments(days, d => d.expected_supply_temperature_c != null)
  const readings = segments(days, d => d.actual_supply_temperature_c != null && d.status !== 'insufficient_data')
  const hasSeries = !!(schedule.length || readings.length)
  const container = useRef<HTMLDivElement>(null)
  const [chartWidth, setChartWidth] = useState(758)
  useEffect(() => {
    if (!container.current) return
    const observer = new ResizeObserver(([entry]) => setChartWidth(Math.max(210, Math.round(entry.contentRect.width))))
    observer.observe(container.current)
    return () => observer.disconnect()
  }, [hasSeries])
  if (!hasSeries) return <p className="heat-chart-empty">За этот месяц нет сопоставимых температур. Причины указаны в суточной ведомости.</p>
  const actual = (i: number) => Number(days[i].actual_supply_temperature_c)
  const expected = (i: number) => Number(days[i].expected_supply_temperature_c)
  const values = [...schedule.flat().map(expected), ...readings.flat().map(actual)]
  const lo = Math.min(...values), hi = Math.max(...values)
  const roughStep = Math.max(1, (hi - lo) / 4)
  const power = 10 ** Math.floor(Math.log10(roughStep))
  const step = ([1, 2, 5, 10].find(n => n * power >= roughStep) ?? 10) * power
  const min = Math.floor((lo - step / 5) / step) * step
  const max = Math.ceil((hi + step / 5) / step) * step
  const left = 43, right = chartWidth - 12, top = 16, bottom = 208
  const width = (right - left) / days.length
  const x = (i: number) => left + (i + 0.5) * width
  const y = (v: number) => bottom - (v - min) / (max - min) * (bottom - top)
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => min + i * step)
  const selectedIndex = days.findIndex(day => day.date === selected)

  const day = days[selectedIndex]
  return <figure className="heat-chart" aria-label="Температура подачи по дням">
    <figcaption><span className="heat-line-key">Факт</span><span className="heat-schedule-key">По договору</span><span className="heat-alert-key">За допуском</span></figcaption>
    <div ref={container}><svg viewBox={'0 0 ' + chartWidth + ' 242'} role="group" aria-label="Температура подачи по дням, °C">
      {ticks.map(tick => <g key={tick}><line className="heat-grid" x1={left} x2={right} y1={y(tick)} y2={y(tick)} />
        <text x={left - 9} y={y(tick) + 4} textAnchor="end">{tick}°</text></g>)}
      {schedule.map(run => run.length === 1
        ? <circle key={run[0]} className="heat-schedule-point" cx={x(run[0])} cy={y(expected(run[0]))} r={3} />
        : <polyline key={run[0]} className="heat-schedule" points={run.map(i => x(i) + ',' + y(expected(i))).join(' ')} />)}
      {selectedIndex >= 0 && <line className="heat-crosshair" x1={x(selectedIndex)} x2={x(selectedIndex)} y1={top} y2={bottom} />}
      {readings.map(run => <g key={run[0]}>
        <polyline className="heat-line" points={run.map(i => x(i) + ',' + y(actual(i))).join(' ')} />
        {run.map(i => <circle key={i} className={outside(days[i]) ? 'heat-point outside' : 'heat-point'} cx={x(i)} cy={y(actual(i))} r={outside(days[i]) ? 5 : 3} />)}
      </g>)}
      {days.map((day, i) => <g key={day.date}>
        {(i === 0 || i === days.length - 1 || (i + 1) % 5 === 0 && i < days.length - 3) && <text x={x(i)} y={231} textAnchor="middle">{i + 1}</text>}
        <rect className="heat-day-hit" x={x(i) - width / 2} y={top} width={width} height={bottom - top}
          role="button" tabIndex={0} aria-pressed={selected === day.date} aria-label={dayLabel(day.date) + ', ' + statusLabels[day.status]}
          onClick={() => select(day)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(day) } }}>
          <title>{dayLabel(day.date)} · факт {degrees(day.actual_supply_temperature_c)}, по договору {degrees(day.expected_supply_temperature_c)} · {statusLabels[day.status]}</title>
        </rect></g>)}
    </svg></div>
    {day && <div className="heat-chart-day"><strong>{dayLabel(day.date)}</strong>
      <span>Факт <b>{degrees(day.actual_supply_temperature_c)}</b></span>
      <span>По договору <b>{degrees(day.expected_supply_temperature_c)}</b></span>
      <span>Допуск <b>{day.tolerance_c == null ? '—' : '±' + degrees(day.tolerance_c)}</b></span>
    </div>}
  </figure>
}
