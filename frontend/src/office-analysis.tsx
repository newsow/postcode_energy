import { useCallback, useState } from 'react'
import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  ApiError, apiMessage, asMonth, decimalText, localMonthBounds, monthLabel, monthNow, officeUrl,
  previousMonth, unitLabel, useApiQuery,
} from './backend'
import type { AnalysisPeriod, AnalyticsResult, Api, Consumption } from './backend'
import { count, resources } from './format'
import type { Resource } from './format'
import { Badge, Empty, PanelHeading, Summary } from './ui'
import type { Metric } from './ui'
import { operationalStatuses } from './monitoring-data'

const reasons: Record<string, string> = {
  measurement_scope_not_office: 'Счётчик учитывает всё здание. Уточните, есть ли отдельный учёт отделения.',
  resource_absent: 'Этот ресурс не подключён к отделению.',
  no_exact_interval: 'Нет показаний, из которых можно получить расход за выбранный период.',
  heat_load_type_not_heating: 'Уточните, выделен ли расход на отопление отдельно от горячей воды.',
  heated_area_missing: 'Уточните отапливаемую площадь отделения.',
  weather_missing: 'За этот период не хватает погодных данных.',
  thermal_profile_incomplete: 'Нужны отапливаемый объём и данные по замкнутой оболочке.',
  thermal_boundary_mismatch: 'Паспорт описывает всё здание. Для сравнения нужна оболочка отделения.',
  activity_missing: 'За этот месяц не хватает данных о режиме работы или посещаемости.',
  office_area_missing: 'Для расчёта электричества заполните общую площадь отделения.',
  unknown_equipment_flags: 'Уточните наличие кондиционера и электроотопления.',
  ambiguous_meter_interval: 'За выбранный период найдено несколько интервалов учёта отделения.',
  below_expected_range: 'Расход ниже ожидаемого диапазона.',
  off_season_heat_usage: 'Нетипичное потребление тепловой энергии вне отопительного периода.',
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

const envelopeLabels: Record<string, string> = {
  external_walls: 'Наружные стены', windows: 'Окна', doors: 'Двери',
  upper_boundary: 'Верхнее перекрытие', lower_boundary: 'Нижнее перекрытие', adjacent_walls: 'Смежные стены',
}

function ThermalPanel({ details }: { details: NonNullable<AnalyticsResult['thermal_details']> }) {
  const sourceLabel = { synthetic: 'Демонстрационные параметры', estimated: 'Оценочные параметры', observed: 'Данные паспорта' }
  const fragments = [...details.fragments].sort((a, b) => Number(b.conductance_w_c) - Number(a.conductance_w_c))
  return <section className="panel">
    <PanelHeading title="Теплозащита здания" subtitle={sourceLabel[details.source]} />
    <Summary metrics={[
      { label: 'Удельная теплозащитная характеристика', value: amount(details.k_envelope, 'Вт/(м³·°C)') },
      { label: 'Расчёт при утеплении стен', value: amount(details.wall_insulation_expected_gcal, 'Гкал'),
        hint: 'Ожидаемый расход за тот же месяц при увеличении сопротивления стен в 1,8 раза' },
    ]} />
    <div className="panel-body">
      <h3>Вклад конструкций в теплопередачу</h3>
      <dl className="passport-fields">{fragments.map((part) => {
        const [kind, index] = part.name.split(':')
        return <div key={part.name}><dt>{part.label ?? (envelopeLabels[kind] ?? kind) + (index ? ` · ${index}` : '')}</dt>
          <dd>{amount(part.conductance_w_c, 'Вт/°C')}</dd></div>
      })}</dl>
    </div>
  </section>
}

export function useAnalysisFilters(api: Api, officeId?: string) {
  const [params, setParams] = useSearchParams()
  const [fallbackMonth, setFallbackMonth] = useState(monthNow)
  const load = useCallback((signal: AbortSignal) => api<AnalysisPeriod[]>(officeId
    ? `/analysis-periods?${new URLSearchParams({ office_id: officeId })}` : '/analysis-periods', { signal }), [api, officeId])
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
  const national = results.some(({ analysis }) => analysis.status === 'fulfilled' && analysis.value.model_version?.startsWith('national-ds-v2'))
  const rows = [
    { label: resource === 'water' ? 'Общий расход' : 'Фактический расход', cells: values.map((value) => amount(value.actual, value.unit)) },
    ...(resource === 'water' ? [
      { label: 'Посетители', cells: values.map((value) => value.visitors == null ? 'Нет данных' : count(value.visitors)) },
      { label: 'Литры на посетителя', cells: values.map((value) => value.perVisitor == null ? 'Нет данных для расчёта на посетителя' : amount(value.perVisitor, 'л')) },
    ] : [{ label: national ? 'Ожидаемый расход' : 'Ожидание по истории', cells: values.map((value) => amount(value.expected, value.unit)) }]),
    { label: 'Начисление', cells: values.map((value) => amount(value.charge, '₽')) },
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
    <div className="table-scroll"><table className="data-table comparison-data">
      <thead><tr><th>Показатель</th>{labels.map((label, index) => <th key={index}>{label}</th>)}</tr></thead>
      <tbody>{rows.map((row) => <tr key={row.label}><th scope="row">{row.label}</th>{row.cells.map((cell, index) => <td key={index}>{cell}</td>)}</tr>)}</tbody>
    </table></div>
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
  const load = useCallback((signal: AbortSignal) => Promise.allSettled(monthsKey.split(',').map((period) => {
    const params = new URLSearchParams({ resource, ...localMonthBounds(period) })
    return api<AnalyticsResult>(`${officeUrl(id)}/analytics?${params}`, { signal })
  })), [api, id, resource, monthsKey])
  const query = useApiQuery(load)
  const rows = [...(query?.data ?? []).flatMap((entry) => entry.status === 'fulfilled' ? [entry.value] : []), ...(current ? [current] : [])]
    .filter((entry) => entry.freshness_status !== 'stale' && entry.actual_consumption != null)
    .sort((first, second) => first.period_start.localeCompare(second.period_start))
  if (rows.length < 2) return null
  const maximum = Math.max(1, ...rows.flatMap((row) => [Number(row.actual_consumption), Number(row.expected_consumption)]))
  const unit = unitLabel(rows[0].unit)
  return <section className="panel">
    <PanelHeading title="Расход по месяцам" subtitle={unit} end={<div className="history-legend"><span>Факт</span><span>Ожидание</span></div>} />
    <dl className="history-rows">
      {rows.map((row) => {
        const key = row.period_start.slice(0, 7)
        return <div key={key} className="history-row" data-selected={key === month}>
          <dt>{monthLabel(key)}</dt><dd>
            {([{ name: 'Факт', kind: 'actual', value: row.actual_consumption },
              { name: 'Ожидание', kind: 'expected', value: row.expected_consumption }]).map(({ name, kind, value }) =>
              value != null && <div key={kind} className="history-value" data-kind={kind}>
                <span className="history-bar" aria-hidden="true" style={{ width: `${Number(value) / maximum * 100}%` }} />
                <span className="history-number"><span className="sr-only">{name} </span>{amount(value, unit)}</span>
              </div>)}
          </dd>
        </div>
      })}
    </dl>
  </section>
}

function PeerPanel({ peers, national }: { peers: AnalyticsResult['peer_comparison']; national?: boolean }) {
  const status = peers && peerStatuses[peers.status] || peerStatuses.unavailable
  const unavailable = !peers || peers.status === 'unavailable'
  const noReference = peers?.reason_code === 'nonpositive_peer_reference'
  return <section className="panel">
    <PanelHeading title="Сравнение с аналогами по площади" end={<Badge tone={status.tone}>{noReference ? 'Ориентир недоступен' : status.text}</Badge>} />
    {unavailable ? <p className="panel-foot">{noReference ? 'Расход группы не позволяет рассчитать отклонение.'
      : national ? 'Сравнение с аналогами недоступно. Расчётное ожидание показано выше.'
        : 'Группы для сравнения пока недостаточно. Ожидание по истории отделения показано выше.'}
      {!!peers?.peer_count && ` Найдено аналогов: ${count(peers.peer_count)}.`}</p>
      : <Summary metrics={[
        { label: 'Ориентир', value: amount(peers.median_expected_consumption, unitLabel(peers.unit)) },
        { label: 'Отделений-аналогов', value: count(peers.peer_count) },
        { label: 'Отклонение от ориентира', value: percent(peers.deviation_pct) },
      ]} />}
  </section>
}

export function AnalyticsPanel({ api, id, resource, month, availableMonths, assign }: {
  api: Api; id: string; resource: Resource; month: string; availableMonths: string[]; assign?: (reason: string, instructions: string) => void
}) {
  const [attempt, setAttempt] = useState(0)
  const [compare, setCompare] = useState<string | null>(null)
  const load = useCallback((signal: AbortSignal) => {
    void attempt
    return loadPeriod(api, id, resource, month, signal)
  }, [api, id, resource, month, attempt])
  const query = useApiQuery(load)
  if (!query?.data) return <section className="panel"><p className="panel-foot" role="status">Загружаем аналитику и начисление…</p></section>
  const result = query.data
  const { analysis, bill } = result
  const data = analysis.status === 'fulfilled' ? analysis.value : undefined
  const status = data && (data.operational_status ? operationalStatuses[data.operational_status] : statuses[data.analysis_status as keyof typeof statuses])
  const values = currentValues(result, resource)
  const stale = data?.freshness_status === 'stale'
  const unit = data ? unitLabel(data.unit) : values.unit
  const isWater = resource === 'water'
  const metrics: Metric[] = [
    { label: isWater ? 'Общий расход' : 'Фактический расход', value: amount(data?.actual_consumption ?? values.actual, unit) },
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
    const national = /^national-ds-v[23]/.test(data.model_version ?? '')
    const adjustedWater = isWater && (national || data.model_version?.startsWith('expanded-utilities-batch-water-activity-v1-'))
    const expectation = adjustedWater ? 'Ожидаемый расход с учётом посещаемости'
      : national && resource === 'heat' ? 'Ожидание по тепловому балансу'
      : national ? 'Ожидание с учётом режима работы' : 'Ожидание по истории'
    metrics.push({
      label: expectation,
      value: amount(data.expected_consumption, unit),
      hint: adjustedWater ? 'Учитывает посетителей и рабочие дни за выбранный месяц' : undefined,
    })
    if (data.expected_consumption_lower != null && data.expected_consumption_upper != null) {
      metrics.push({ label: 'Ожидаемый диапазон', value: `${decimalText(data.expected_consumption_lower)}–${decimalText(data.expected_consumption_upper)} ${unit}` })
    }
    metrics.push({ label: 'Отклонение от ожидания', value: percent(data.deviation_pct) })
  }
  const paymentLabel = { metered: 'По счётчику', fixed: 'Фиксированный платёж', mixed: 'Смешанная оплата' }
  const billing = bill.status === 'fulfilled' ? bill.value : undefined
  const partial = billing?.billing_status === 'partial'
  const amountDue = partial ? billing?.known_charge_rub : billing?.charge_rub
  const historyMonths = availableMonths.filter((entry) => entry !== month).slice(-5)
  const earlierMonth = availableMonths.filter((entry) => entry < month).at(-1)
  const otherMonth = (compare === month ? null : compare) ?? earlierMonth ?? availableMonths.find((entry) => entry > month) ?? previousMonth(month)

  const codes = new Set([...(data?.status_reasons ?? []), ...(billing?.status_reasons ?? [])])
  const absent = codes.has('resource_absent')
  const buildingMeter = codes.has('measurement_scope_not_office')
  const missingReadings = codes.has('no_exact_interval') || billing?.data_status === 'unavailable' && billing.intervals.length === 0
  const reason = absent ? ['Ресурс не подключён в реестре', 'Проверьте паспорт отделения или выберите другой ресурс.']
    : buildingMeter ? ['Общедомовой счётчик', 'Прибор измеряет расход всего здания. Чтобы определить расход отделения, нужны показания отдельного счётчика.']
    : missingReadings ? ['Недостаточно показаний за месяц', 'Для расчёта расхода нужны показания на границах выбранного периода.']
    : undefined
  return <>
    <section className="panel live-analytics">
      <PanelHeading title="Расход за период" subtitle={monthLabel(month)} end={status && <Badge tone={stale ? 'gray' : status.tone}>{stale ? 'Расчёт устарел' : status.text}</Badge>} />
      {stale && <p className="panel-foot" role="status">Исходные данные изменились. Показан предыдущий расчёт.</p>}
      {reason && <Empty title={reason[0]} description={reason[1]} />}
      {analysis.status === 'rejected' && (!reason || !isNotFound(analysis.reason)) && <Empty title={isNotFound(analysis.reason) ? 'Аналитика ещё не рассчитана' : 'Не удалось загрузить аналитику'}
        description={isNotFound(analysis.reason) ? 'Выберите другой месяц или вернитесь после расчёта.' : apiMessage(analysis.reason)}>
        {!isNotFound(analysis.reason) && <button className="button" onClick={() => setAttempt((n) => n + 1)}>Повторить</button>}
      </Empty>}
      {data?.status_reasons.filter((code) => reasons[code] && !['resource_absent', 'measurement_scope_not_office', 'no_exact_interval'].includes(code)).map((code) => <p className="panel-foot" key={code}>{reasons[code]}</p>)}
      {data?.analysis_status === 'insufficient_data' && !data.status_reasons.some((code) => reasons[code]) && <p className="panel-foot">Для сравнения за выбранный период не хватает исходных данных.</p>}
      {(!reason || values.actual != null) && (data || values.actual != null) && <Summary metrics={metrics} />}
    </section>
    {resource === 'heat' && !stale && data?.thermal_details && <ThermalPanel details={data.thermal_details} />}
    {!!data?.hypotheses.length && <section className="panel"><PanelHeading title="Что проверить" />
      {data.hypotheses.map((hypothesis, index) => <div className="hypothesis" key={`${hypothesis.type}/${index}`}>
        <h3>{hypothesis.description}</h3>
        <ul>{hypothesis.evidence.map((evidence, evidenceIndex) => <li key={evidenceIndex}>{evidence}</li>)}</ul>
        <p><strong>Действие</strong> · {hypothesis.recommended_action}</p>
        {assign && !stale && (!data.operational_status || ['ACTION_REQUIRED', 'DATA_QUALITY_ISSUE'].includes(data.operational_status)) && <button className="button button-primary" onClick={() => assign(hypothesis.description, hypothesis.recommended_action)}>Назначить проверку</button>}
      </div>)}
    </section>}
    {resource === 'electricity' && !reason && data?.analysis_status !== 'not_applicable' && (data || values.actual != null) &&
      <PeerPanel peers={data?.peer_comparison} national={/^national-ds-v[23]/.test(data?.model_version ?? '')} />}
    {isWater && !reason && data?.analysis_status !== 'not_applicable' && <WaterComparison api={api} id={id} month={month} otherMonth={otherMonth} result={result}
      controls={<div className="filters live-filters"><MonthFields month={otherMonth} onChange={setCompare} label="сравнения" /></div>} />}
    {!isWater && !!historyMonths.length && <ConsumptionHistory api={api} id={id} resource={resource} month={month} otherMonths={historyMonths} current={data} />}
    {(!reason || amountDue != null || bill.status === 'rejected' || billing?.payment_type) && <section className="panel"><PanelHeading title="Начисление за период" />
      <div className="panel-body">{bill.status === 'rejected' && !isNotFound(bill.reason) ? <p role="alert">{apiMessage(bill.reason)}</p>
        : <dl className="charge-summary"><div><dt>{partial ? 'По доступным данным' : 'Начисление'}</dt><dd>{amountDue == null ? 'Нет данных о начислении' : amount(amountDue, '₽')}</dd></div>
          {billing?.payment_type && <div><dt>Тип оплаты</dt><dd>{paymentLabel[billing.payment_type]}</dd></div>}</dl>}
      </div>
    </section>}
  </>
}
