import { useCallback } from 'react'
import { apiMessage, asMonth, localMonthBounds, monthLabel, officeUrl, previousMonth, useApiQuery } from './backend'
import type { AnalysisPeriod, AnalyticsResult, Api, OfficeRecord } from './backend'
import { quantity, resources } from './format'
import type { Resource } from './format'
import { PanelHeading } from './ui'

async function history(api: Api, id: string, resource: Resource, months: string[], signal: AbortSignal) {
  const periods = await api<AnalysisPeriod[]>('/analysis-periods?' + new URLSearchParams({ office_id: id }), { signal })
  const available = new Set(periods.filter(row => row.resource === resource).map(asMonth))
  return Promise.all(months.map(async month => {
    if (!available.has(month)) return { value: null, label: 'Нет данных' }
    try {
      const params = new URLSearchParams({ resource, ...localMonthBounds(month) })
      const row = await api<AnalyticsResult>(officeUrl(id) + '/analytics?' + params, { signal })
      if (row.freshness_status === 'stale') return { value: null, label: 'Устарело' }
      return { value: row.actual_consumption == null ? null : Number(row.actual_consumption), label: 'Нет данных' }
    } catch (error) {
      signal.throwIfAborted()
      return { value: null, label: 'Ошибка загрузки' }
    }
  }))
}

export function ComparisonHistory({ api, first, second, resource, month }: {
  api: Api; first: OfficeRecord; second: OfficeRecord; resource: Resource; month: string
}) {
  const load = useCallback(async (signal: AbortSignal) => {
    const months = [month]
    while (months.length < 6) months.unshift(previousMonth(months[0]))
    const series = await Promise.allSettled([first, second].map(office => history(api, office.id, resource, months, signal)))
    return { months, series }
  }, [api, first, second, resource, month])
  const query = useApiQuery(load)
  if (!query?.data) return <p role="status">Загружаем историю расхода…</p>
  const { months, series } = query.data
  const max = Math.max(0, ...series.flatMap(s => s.status === 'fulfilled' ? s.value.map(p => p.value ?? 0) : []))
  const unit = resources[resource].unit
  return <section className="panel"><PanelHeading title="Фактический расход по месяцам" subtitle={`${monthLabel(months[0])} — ${monthLabel(month)}, ${unit}`} />
    <div className="comparison-charts">{series.map((rows, index) => <figure key={index}>
      <figcaption>{[first, second][index].name}</figcaption>
      {rows.status === 'rejected' ? <p role="alert">{apiMessage(rows.reason)}</p> :
        <dl className="monthly-chart">{rows.value.map(({ value, label }, i) => <div key={months[i]} className="chart-column">
          <dt><abbr title={monthLabel(months[i])}>{monthLabel(months[i]).slice(0, 3)}</abbr></dt>
          <dd>{value == null ? <span className="chart-missing">{label}</span> : <>
            <span className="chart-amount">{quantity(value)}<span className="sr-only"> {unit}</span></span>
            <i style={{ height: `${max > 0 ? 100 * value / max : 0}px` }} />
          </>}</dd>
        </div>)}</dl>}
    </figure>)}</div>
  </section>
}
