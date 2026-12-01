import { lastSixMonths, MonthlyLines } from './MonthlyLines'
import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  ApiError, apiMessage, asMonth, decimalText, localMonthBounds, monthLabel, monthNow, officeUrl,
  previousMonth, unitLabel, useApiQuery,
} from './backend'
import type { AnalysisPeriod, AnalyticsResult, Api, Consumption, HeatingHypothesis } from './backend'
import { count, resources } from './format'
import type { Resource } from './format'
import { Badge, Empty, PanelHeading, Summary } from './ui'
import type { Metric } from './ui'

const reasons: Record<string, string> = {
  measurement_scope_not_office: 'Счётчик учитывает всё здание. Уточните, есть ли отдельный учёт отделения.',
  resource_absent: 'Этот ресурс не подключён к отделению.',
  no_exact_interval: 'Нет показаний, из которых можно получить расход за выбранный период.',
  heat_load_type_not_heating: 'Уточните, выделен ли расход на отопление отдельно от горячей воды.',
  heated_area_missing: 'Уточните отапливаемую площадь отделения.',
  weather_missing: 'За этот период не хватает погодных данных.',
}
const statuses = {
  review_required: { text: 'Требуется проверка', tone: 'red' },
  within_expected: { text: 'В ожидаемом диапазоне', tone: 'green' },
  insufficient_data: { text: 'Недостаточно данных', tone: 'gray' },
  not_applicable: { text: 'Ресурс отсутствует', tone: 'gray' },
} as const
const peerStatuses = {
  within_peer_limit: { text: 'В пределах ориентира', tone: 'green' },
  above_peers: { text: 'Выше аналогов', tone: 'yellow' },
  persistently_above_peers: { text: 'Устойчиво выше аналогов', tone: 'red' },
  unavailable: { text: 'Недостаточно аналогов', tone: 'gray' },
} as const
const months = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь']
const validMonth = (value: string | null): value is string => !!value && /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value)
const percentFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1, signDisplay: 'exceptZero' })
const percent = (value: string | number | null) => value == null ? '—' : `${percentFormat.format(Number(value))}%`
const amount = (value: string | number | null | undefined, unit: string) =>
  value == null ? '—' : `${Number(value) === 0 ? '0' : decimalText(value)} ${unit}`

export function useAnalysisFilters(api: Api, officeId?: string, enabled = true) {
  const [params, setParams] = useSearchParams()
  const [fallbackMonth, setFallbackMonth] = useState(monthNow)
  const load = useCallback((signal: AbortSignal) => enabled ? api<AnalysisPeriod[]>(officeId
    ? `/analysis-periods?${new URLSearchParams({ office_id: officeId })}` : '/analysis-periods', { signal }) : Promise.resolve([]), [api, officeId, enabled])
  const periods = useApiQuery(load)
  const choices = periods?.data ?? []
  const requested = params.get('resource')
  const activeResources = Object.keys(resources) as Resource[]
  const resource = activeResources.find((key) => key === requested)
    ?? activeResources.find((key) => choices.some((row) => row.resource === key)) ?? 'heat'
  const availableMonths = [...new Set(choices.filter((row) => row.resource === resource).map(asMonth).filter((row) => row != null))].sort()
  const requestedMonth = params.get('period')
  const month = validMonth(requestedMonth) ? requestedMonth : availableMonths.at(-1) ?? fallbackMonth

  function update(key: 'period' | 'resource', value: string) {
    setParams((current) => {
      const next = new URLSearchParams(current)
      next.set(key, value)
      return next
    }, { replace: true })
    if (key === 'period') setFallbackMonth(value)
  }

  return { month, resource, availableMonths, update, pending: !periods && !validMonth(requestedMonth) }
}

export function MonthFields({ month, onChange, label = '' }: { month: string; onChange: (month: string) => void; label?: string }) {
  const [year, monthNumber] = month.split('-')
  const present = Number(monthNow().slice(0, 4))
  const years = [...new Set([Number(year), ...Array.from({ length: 12 }, (_, index) => present + 1 - index)])].sort((a, b) => b - a)
  return <>
    <label className="field-control">{label ? `Месяц ${label}` : 'Месяц'}<select value={monthNumber} onChange={(event) => onChange(`${year}-${event.target.value}`)}>
      {months.map((name, index) => <option key={name} value={String(index + 1).padStart(2, '0')}>{name}</option>)}
    </select></label>
    <label className="field-control year-field">{label ? `Год ${label}` : 'Год'}<select value={year} onChange={(event) => onChange(`${event.target.value}-${monthNumber}`)}>
      {years.map((value) => <option key={value}>{value}</option>)}
    </select></label>
  </>
}

export function AnalysisFilters({ filters }: { filters: ReturnType<typeof useAnalysisFilters> }) {
  return <div className="filters live-filters">
    <MonthFields month={filters.month} onChange={(value) => filters.update('period', value)} />
    <label className="field-control">Ресурс<select value={filters.resource} onChange={(event) => filters.update('resource', event.target.value)}>
      {Object.entries(resources).map(([value, item]) => <option key={value} value={value}>{item.name}</option>)}
    </select></label>
  </div>
}

type PeriodResult = {
  analysis: PromiseSettledResult<AnalyticsResult>
  bill: PromiseSettledResult<Consumption>
}

export async function loadPeriod(api: Api, officeId: string, resource: Resource, month: string, signal: AbortSignal): Promise<PeriodResult> {
  const query = new URLSearchParams({ resource, ...localMonthBounds(month) })
  const [analysis, bill] = await Promise.allSettled([
    api<AnalyticsResult>(`${officeUrl(officeId)}/analytics?${query}`, { signal }),
    api<Consumption>(`${officeUrl(officeId)}/consumption?${query}`, { signal }),
  ])
  return { analysis, bill }
}

function isNotFound(error: unknown) { return error instanceof ApiError && error.status === 404 }

function currentValues(item: PeriodResult, resource: Resource) {
  const analysis = item.analysis.status === 'fulfilled' ? item.analysis.value : undefined
  const billing = item.bill.status === 'fulfilled' ? item.bill.value : undefined
  const actual = analysis?.freshness_status === 'stale' ? billing?.consumption : analysis?.actual_consumption ?? billing?.consumption
  const indicators = analysis?.freshness_status === 'stale' ? null : analysis?.usage_indicators
  return {
    actual, unit: unitLabel(analysis?.unit ?? billing?.unit ?? resources[resource].unit),
    expected: analysis?.freshness_status === 'stale' ? null : analysis?.expected_consumption,
    visitors: indicators?.visitors ?? null,
    perVisitor: indicators?.visitors ? indicators.liters_per_visitor : null,
    charge: billing?.charge_rub,
  }
}

export function PeriodComparison({ results, labels, resource, title, chronological = false, controls }: { results: PeriodResult[]; labels: string[]; resource: Resource; title: string; chronological?: boolean; controls?: ReactNode }) {
  const values = results.map((result) => currentValues(result, resource))
  const unit = values[0].unit
  const rows = [
    { label: resource === 'water' ? 'Общий расход' : 'Фактический расход', unit, values: values.map(v => v.actual) },
    ...(resource === 'water' ? [
      { label: 'Посетители', unit: 'чел.', values: values.map(v => v.visitors) },
      { label: 'Литры на посетителя', unit: 'л', values: values.map(v => v.perVisitor) },
    ] : [{ label: 'Прогноз расхода', unit, values: values.map(v => v.expected) }]),
    { label: 'Начисление', unit: '₽', values: values.map(v => v.charge) },
  ]
  const [before, after] = values
  function trend(one: string | number | null | undefined, two: string | number | null | undefined) {
    if (one == null || two == null) return null
    const diff = Number(two) - Number(one)
    return diff === 0 ? 'без изменений' : diff > 0 ? 'вырос' : 'снизился'
  }
  const totalTrend = resource === 'water' && chronological && before && after ? trend(before.actual, after.actual) : null
  const intensityTrend = resource === 'water' && chronological && before && after ? trend(before.perVisitor, after.perVisitor) : null
  return <section className="panel">
    <PanelHeading title={title} end={controls} />
    {chronological ? <>
      <div className="series-legend period-legend">{labels.map((label, i) => <span key={i} data-series={i}>{label}</span>)}</div>
      <div className="period-columns">{rows.map(row => {
        const maximum = Math.max(0, ...row.values.map(v => Number(v ?? 0)))
        return <figure key={row.label} aria-label={row.label}><figcaption>{row.label}<small>{row.unit}</small></figcaption>
          <div className="column-pair">{row.values.map((value, i) => <div key={i} data-series={i}>
            <div className="column-space"><span className="column-number">{value == null ? 'Нет данных' : Number(value).toLocaleString('ru-RU', { maximumFractionDigits: 2 })}</span>
              {value != null && <i style={{ height: maximum > 0 ? (72 * Number(value) / maximum) + 'px' : '0px' }} />}</div>
            <small>{labels[i]}</small>
          </div>)}</div>
        </figure>
      })}</div></> : <div className="table-scroll"><table className="data-table comparison-data">
      <thead><tr><th>Показатель</th>{labels.map((label, i) => <th key={i} data-series={i}>{label}</th>)}</tr></thead>
      <tbody>{rows.map(row => <tr key={row.label}><th scope="row">{row.label}</th>{row.values.map((v, i) => <td key={i}>{amount(v, row.unit)}</td>)}</tr>)}</tbody>
    </table></div>}
    {labels.map((label, index) => {
      const result = results[index]
      const unavailable = result.analysis.status === 'rejected' && !isNotFound(result.analysis.reason) ? 'не удалось загрузить аналитику'
        : result.bill.status === 'rejected' && !isNotFound(result.bill.reason) ? 'не удалось загрузить начисление' : null
      return unavailable && <p className="panel-foot" role="alert" key={index}>{label} — {unavailable}.</p>
    })}
    {(totalTrend || intensityTrend) && <p className="panel-foot">
      {[totalTrend && `Общий расход ${totalTrend}.`, intensityTrend && `Расход на посетителя ${intensityTrend}.`].filter(Boolean).join(' ')}
    </p>}
  </section>
}

function WaterComparison({ api, id, month, otherMonth, result, controls }: { api: Api; id: string; month: string; otherMonth: string; result: PeriodResult; controls: ReactNode }) {
  const load = useCallback((signal: AbortSignal) => loadPeriod(api, id, 'water', otherMonth, signal), [api, id, otherMonth])
  const query = useApiQuery(load)
  if (!query?.data) return <section className="panel"><PanelHeading title="Расход воды по месяцам" end={controls} />
    <p className="panel-foot" role="status">Загружаем второй месяц…</p></section>
  const earlierFirst = otherMonth < month
  return <PeriodComparison resource="water" title="Расход воды по месяцам" chronological controls={controls}
    results={earlierFirst ? [query.data, result] : [result, query.data]}
    labels={(earlierFirst ? [otherMonth, month] : [month, otherMonth]).map(monthLabel)} />
}

function ConsumptionHistory({ api, id, resource, month, otherMonths, current }: {
  api: Api; id: string; resource: Resource; month: string; otherMonths: string[]; current?: AnalyticsResult
}) {
  const monthsKey = otherMonths.join(',')
  const load = useCallback((signal: AbortSignal) => Promise.allSettled(monthsKey.split(',').filter(Boolean).map(period => {
    const params = new URLSearchParams({ resource, ...localMonthBounds(period) })
    return api<AnalyticsResult>(officeUrl(id) + '/analytics?' + params, { signal })
  })), [api, id, resource, monthsKey])
  const query = useApiQuery(load)
  const months = lastSixMonths(month)
  const unit = resources[resource].unit
  function points(field: 'actual_consumption' | 'expected_consumption') {
    return months.map(period => {
      const entry = query?.data?.[otherMonths.indexOf(period)]
      const row = period === month ? current : entry?.status === 'fulfilled' ? entry.value : undefined
      const value = row?.freshness_status === 'stale' ? null : row?.[field]
      return { value: value == null ? null : Number(value), label: row?.freshness_status === 'stale' ? 'Устарело' : entry?.status === 'rejected' ? 'Ошибка загрузки' : 'Нет данных' }
    })
  }
  return <section className="panel"><PanelHeading title="Расход по месяцам" subtitle={monthLabel(months[0]) + ' — ' + monthLabel(month) + ', ' + unit} />
    {query ? <MonthlyLines title="Расход и ожидание" months={months} unit={unit} series={[
      { name: 'Факт', points: points('actual_consumption') }, { name: 'Ожидание', points: points('expected_consumption') },
    ]} /> : <p className="panel-foot" role="status">Загружаем историю расхода…</p>}
  </section>
}

function PeerPanel({ peers }: { peers: AnalyticsResult['peer_comparison'] }) {
  const status = peers && peerStatuses[peers.status] || peerStatuses.unavailable
  const unavailable = !peers || peers.status === 'unavailable'
  const noReference = peers?.reason_code === 'nonpositive_peer_reference'
  return <section className="panel">
    <PanelHeading title="Сравнение с аналогами по площади" end={<Badge tone={status.tone}>{noReference ? 'Ориентир недоступен' : status.text}</Badge>} />
    {unavailable ? <p className="panel-foot">{noReference ? 'Расход группы не позволяет рассчитать отклонение.'
      : 'Пока мало отделений с похожей площадью.'}
      {!!peers?.peer_count && ` Найдено аналогов: ${count(peers.peer_count)}.`}</p>
      : <Summary metrics={[
        { label: 'Ориентир', value: amount(peers.median_expected_consumption, unitLabel(peers.unit)) },
        { label: 'Отделений-аналогов', value: count(peers.peer_count) },
        { label: 'Отклонение от ориентира', value: percent(peers.deviation_pct) },
      ]} />}
  </section>
}

type ReviewRole = 'operator' | 'engineer'
type ReviewStep = { title: string; basis: string; action: string; role: ReviewRole }
const meterCheckTypes = new Set(['meter', 'reading_review', 'zero_usage_review', 'DATA_INPUT_ERROR', 'DATA_METER_ERROR', 'DATA_WRONG_BOUNDARY'])

function aboveExpected(data?: AnalyticsResult) {
  return data?.analysis_status === 'review_required' && data.actual_consumption != null
    && data.expected_consumption != null && Number(data.actual_consumption) > Number(data.expected_consumption)
}

function primaryReview(resource: Resource, data: AnalyticsResult | undefined, codes: Set<string>, unit: string,
  hasBuildingMeter: boolean, priorWater: boolean): ReviewStep | undefined {
  if (codes.has('resource_absent')) return
  if (hasBuildingMeter) return {
    title: 'Уточнить границу учёта', basis: 'Счётчик измеряет расход всего здания.',
    action: 'Сверьте со схемой учёта, какие помещения подключены к прибору и есть ли отдельный счётчик отделения.', role: 'operator',
  }
  if (codes.has('reading_decreased')) return {
    title: 'Сверить показания счётчика', basis: 'Конечное показание меньше начального.',
    action: 'Сверьте оба показания, даты и номер счётчика с первичным документом.', role: 'operator',
  }
  if (codes.has('meter_reset')) return {
    title: 'Сверить сброс или замену', basis: 'В этом месяце у счётчика был сброс.',
    action: 'Сверьте даты, номер счётчика и показания до и после события с актом.', role: 'operator',
  }
  const reading = data?.hypotheses.find(item => meterCheckTypes.has(item.type))
  if (reading) return { title: reading.description, basis: reading.evidence[0], action: reading.recommended_action, role: 'operator' }
  if (data?.actual_consumption != null && Number(data.actual_consumption) === 0 && Number(data.expected_consumption_lower) > 0) {
    return { title: 'Подтвердить нулевой расход',
      basis: `Факт 0 ${unit}; нижняя граница ожидания ${amount(data.expected_consumption_lower, unit)}.`,
      action: 'Сверьте оба показания с первичным документом и уточните, работало ли отделение.', role: 'operator' }
  }
  if (codes.has('no_exact_interval')) return {
    title: 'Проверить полноту показаний', basis: 'Не хватает показаний на начало или конец месяца.',
    action: 'Сверьте даты и значения на границах периода с журналом показаний.', role: 'operator',
  }
  const peerReview = resource === 'electricity' && data?.peer_comparison?.status === 'persistently_above_peers'
  if (!data || (!aboveExpected(data) && !peerReview)) return
  const basis = `Факт ${amount(data.actual_consumption, unit)}, прогноз ${amount(data.expected_consumption, unit)}.`
  if (resource === 'electricity') return {
    title: 'Снять контрольные показания вне смены',
    basis: peerReview ? basis + ' Расход превышает ориентир аналогов как минимум второй месяц за три месяца.' : basis,
    action: 'Запишите показания счётчика после закрытия и перед открытием в две обычные смены.', role: 'operator',
  }
  if (resource === 'water') return {
    title: 'Проверить расход воды при закрытых кранах', basis: priorWater ? basis + ' Предыдущий месяц также выше прогноза.' : basis,
    action: 'Снимите два показания с небольшим интервалом при закрытых кранах. Передайте инженеру результат, если расход продолжается.',
    role: 'operator',
  }
  const check = data.hypotheses[0]
  return check ? { title: check.description, basis: check.evidence[0] ?? basis, action: check.recommended_action, role: 'engineer' }
    : { title: 'Проверить температуру помещений', basis, action: 'Измерьте температуру в нескольких помещениях в рабочее время.',
      role: 'operator' }
}

function HypothesisDetails({ items }: { items: HeatingHypothesis[] }) {
  return <details className="hypothesis"><summary>Другие гипотезы ({items.length})</summary>
    {items.map((item, index) => <div key={`${item.type}/${index}`}>
      <h3>{item.description}</h3>
      <ul>{item.evidence.map((evidence, evidenceIndex) => <li key={evidenceIndex}>{evidence}</li>)}</ul>
      <p>{item.recommended_action}</p>
    </div>)}
  </details>
}

export function AnalyticsPanel({ api, id, resource, month, availableMonths, assign }: {
  api: Api; id: string; resource: Resource; month: string; availableMonths: string[]
  assign?: (reason: string, instructions: string, role: ReviewRole) => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [compare, setCompare] = useState<string | null>(null)
  const prevMonth = previousMonth(month)
  const comparePriorWater = resource === 'water' && availableMonths.includes(prevMonth)
  const load = useCallback(async (signal: AbortSignal) => {
    void attempt
    const period = await loadPeriod(api, id, resource, month, signal)
    const current = period.analysis.status === 'fulfilled' ? period.analysis.value : undefined
    if (!comparePriorWater || !aboveExpected(current)) return { period, priorWater: false }
    const prior = await api<AnalyticsResult>(officeUrl(id) + '/analytics?' + new URLSearchParams({
      resource, ...localMonthBounds(prevMonth),
    }), { signal }).catch(() => undefined)
    return { period, priorWater: prior?.freshness_status === 'current' && !!aboveExpected(prior) }
  }, [api, id, resource, month, attempt, comparePriorWater, prevMonth])
  const query = useApiQuery(load)
  if (!query?.data) return <section className="panel"><p className="panel-foot" role="status">Загружаем аналитику и начисление…</p></section>
  const { period: result, priorWater } = query.data
  const { analysis, bill } = result
  const data = analysis.status === 'fulfilled' ? analysis.value : undefined
  const status = data && statuses[data.analysis_status as keyof typeof statuses]
  const values = currentValues(result, resource)
  const stale = data?.freshness_status === 'stale'
  const unit = data ? unitLabel(data.unit) : values.unit
  const isWater = resource === 'water'
  const metrics: Metric[] = [
    { label: isWater ? 'Общий расход' : 'Фактический расход', tone: values.actual != null ? 'info' : undefined, value: amount(data?.actual_consumption ?? values.actual, unit) },
  ]
  if (isWater) {
    metrics.push(
      { label: 'Посетители', value: data?.usage_indicators?.visitors == null ? 'Нет данных' : count(data.usage_indicators.visitors) },
      { label: 'Литры на посетителя', value: !data?.usage_indicators?.visitors || data.usage_indicators.liters_per_visitor == null
        ? '—' : amount(data.usage_indicators.liters_per_visitor, 'л'),
        hint: !data?.usage_indicators?.visitors || data.usage_indicators.liters_per_visitor == null ? 'Нет данных для расчёта на посетителя' : undefined },
    )
  }
  if (data?.expected_consumption != null) {
    const adjustedWater = isWater && data.model_version?.startsWith('expanded-utilities-batch-water-activity-v1-')
    metrics.push({
      label: adjustedWater ? 'Прогноз с учётом посещаемости' : 'Прогноз расхода',
      value: amount(data.expected_consumption, unit),
      hint: adjustedWater ? 'Учитывает посетителей и рабочие дни за выбранный месяц' : undefined,
    })
    if (data.expected_consumption_lower != null && data.expected_consumption_upper != null && (isWater || resource === 'heat')) {
      metrics.push({ label: 'Ожидаемый диапазон', value: `${decimalText(data.expected_consumption_lower)}–${decimalText(data.expected_consumption_upper)} ${unit}` })
    }
    metrics.push({ label: 'Отклонение от ожидания', tone: !stale && data.analysis_status === 'review_required' ? 'warning' : undefined, value: percent(data.deviation_pct) })
  }
  if (!stale && data?.potential_payment_savings_rub != null) {
    metrics.push({ label: 'Потенциальная экономия', value: amount(data.potential_payment_savings_rub, '₽'),
      tone: Number(data.potential_payment_savings_rub) > 0 ? 'positive' : undefined,
      hint: 'На сколько может снизиться начисление за месяц при расходе на уровне прогноза и действующих условиях договора.' })
  }
  const paymentLabel = { metered: 'По счётчику', fixed: 'Фиксированный платёж', mixed: 'Смешанная оплата' }
  const billing = bill.status === 'fulfilled' ? bill.value : undefined
  const partial = billing?.billing_status === 'partial'
  const amountDue = partial ? billing?.known_charge_rub : billing?.charge_rub
  const historyMonths = lastSixMonths(month).slice(0, -1).filter(entry => availableMonths.includes(entry))
  const earlierMonth = availableMonths.filter((entry) => entry < month).at(-1)
  const otherMonth = (compare === month ? null : compare) ?? earlierMonth ?? availableMonths.find((entry) => entry > month) ?? previousMonth(month)

  const codes = new Set([...(data?.status_reasons ?? []), ...(billing?.status_reasons ?? [])])
  const absent = codes.has('resource_absent')
  const buildingMeter = codes.has('measurement_scope_not_office') || data?.expected_consumption == null
    && !!billing?.intervals.length && billing.intervals.every(interval => interval.measurement_scope === 'building')
  const missingReadings = codes.has('no_exact_interval') || billing?.data_status === 'unavailable' && billing.intervals.length === 0
  const reason = absent ? ['Ресурс не подключён в реестре', 'Проверьте паспорт отделения или выберите другой ресурс.']
    : buildingMeter ? ['Общедомовой счётчик', 'Прибор измеряет расход всего здания. Чтобы определить расход отделения, нужны показания отдельного счётчика.']
    : missingReadings ? ['Недостаточно показаний за месяц', 'Для расчёта расхода нужны показания на границах выбранного периода.']
    : undefined
  const review = primaryReview(resource, data, codes, unit, buildingMeter, priorWater)
  const details = (data?.hypotheses ?? []).filter(item => item.description !== review?.title || item.recommended_action !== review.action)
  return <>
    <section className="panel live-analytics">
      <PanelHeading title="Расход за период" subtitle={monthLabel(month)} end={status && <Badge tone={stale ? 'gray' : status.tone}>{stale ? 'Расчёт устарел' : status.text}</Badge>} />
      {stale && <p className="panel-foot" role="status">Исходные данные изменились. Показан предыдущий расчёт.</p>}
      {reason && <Empty title={reason[0]} description={reason[1]} />}
      {analysis.status === 'rejected' && (!reason || !isNotFound(analysis.reason)) && <Empty title={isNotFound(analysis.reason) ? 'Аналитика ещё не рассчитана' : 'Не удалось загрузить аналитику'}
        description={isNotFound(analysis.reason) ? 'Попробуйте выбрать другой месяц.' : apiMessage(analysis.reason)}>
        {!isNotFound(analysis.reason) && <button className="button" onClick={() => setAttempt((n) => n + 1)}>Повторить</button>}
      </Empty>}
      {data?.status_reasons.filter((code) => reasons[code] && !['resource_absent', 'measurement_scope_not_office', 'no_exact_interval'].includes(code)).map((code) => <p className="panel-foot" key={code}>{reasons[code]}</p>)}
      {data?.analysis_status === 'insufficient_data' && !data.status_reasons.some((code) => reasons[code]) && <p className="panel-foot">За этот месяц не хватает данных для сравнения.</p>}
      {(!reason || values.actual != null) && (data || values.actual != null) && <Summary metrics={metrics} />}
    </section>
    {(review || !!details.length) && <section className="panel"><PanelHeading title="Что проверить" />
      {review && <div className="hypothesis">
        <h3>{review.title}</h3><p>{review.basis}</p>
        <p><strong>Действие</strong> · {review.action}</p>
        <p><strong>Ответственный</strong> · {review.role === 'operator' ? 'Сотрудник отделения' : 'Инженер'}</p>
        {assign && !stale && <button className="button button-primary" onClick={() => assign(review.title, review.action, review.role)}>Назначить проверку</button>}
      </div>}
      {!!details.length && <HypothesisDetails items={details} />}
    </section>}
    {resource === 'electricity' && !reason && data?.analysis_status !== 'not_applicable' && (data || values.actual != null) && <PeerPanel peers={data?.peer_comparison} />}
    {isWater && !reason && data?.analysis_status !== 'not_applicable' && <WaterComparison api={api} id={id} month={month} otherMonth={otherMonth} result={result}
      controls={<div className="filters live-filters"><MonthFields month={otherMonth} onChange={setCompare} label="сравнения" /></div>} />}
    {(!!historyMonths.length || data?.actual_consumption != null) && <ConsumptionHistory api={api} id={id} resource={resource} month={month} otherMonths={historyMonths} current={data} />}
    {(!reason || amountDue != null || bill.status === 'rejected' || billing?.payment_type) && <section className="panel"><PanelHeading title="Начисление за период" />
      <div className="panel-body">{bill.status === 'rejected' && !isNotFound(bill.reason) ? <p role="alert">{apiMessage(bill.reason)}</p>
        : <dl className="charge-summary"><div><dt>{partial ? 'По доступным данным' : 'Начисление'}</dt><dd>{amountDue == null ? 'Нет данных о начислении' : amount(amountDue, '₽')}</dd></div>
          {billing?.payment_type && <div><dt>Тип оплаты</dt><dd>{paymentLabel[billing.payment_type]}</dd></div>}</dl>}
      </div>
    </section>}
  </>
}
