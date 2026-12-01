import { lastSixMonths, MonthlyLines } from './MonthlyLines'
import { useCallback } from 'react'
import { apiMessage, asMonth, localMonthBounds, monthLabel, officeUrl, useApiQuery } from './backend'
import type { AnalysisPeriod, AnalyticsResult, Api, OfficeDirectoryEntry } from './backend'
import { resources } from './format'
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
  api: Api; first: OfficeDirectoryEntry; second: OfficeDirectoryEntry; resource: Resource; month: string
}) {
  const load = useCallback(async (signal: AbortSignal) => {
    const months = lastSixMonths(month)
    const series = await Promise.allSettled([first, second].map(office => history(api, office.id, resource, months, signal)))
    return { months, series }
  }, [api, first, second, resource, month])
  const query = useApiQuery(load)
  if (!query?.data) return <p role="status">Загружаем историю расхода…</p>
  const { months, series } = query.data
  const unit = resources[resource].unit
  return <section className="panel"><PanelHeading title="Фактический расход по месяцам" subtitle={monthLabel(months[0]) + ' — ' + monthLabel(month) + ', ' + unit} />
    <MonthlyLines title="Сравнение отделений" months={months} unit={unit} series={series.map((rows, i) => ({
      name: [first, second][i].name,
      points: rows.status === 'fulfilled' ? rows.value : months.map(() => ({ value: null, label: 'Ошибка загрузки' })),
    }))} />
    {series.map((rows, i) => rows.status === 'rejected' && <p key={i} className="panel-foot" role="alert">{[first, second][i].name} — {apiMessage(rows.reason)}</p>)}
  </section>
}
