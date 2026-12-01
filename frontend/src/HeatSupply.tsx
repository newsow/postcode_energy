import { useCallback, useState } from 'react'
import { Download } from 'lucide-react'
import type { Api, OfficeRecord } from './backend'
import { apiMessage, monthLabel, officeUrl, useApiQuery } from './backend'
import { HeatChart } from './HeatChart'
import { dayLabel, dayReason, degrees, downloadReport, outside, statusLabels, type SupplyDay, type SupplyReport } from './heat-report'
import { Badge, Dialog, Empty, PanelHeading, Summary } from './ui'

type Assign = (reason: string, instructions: string) => void
function Status({ day }: { day: SupplyDay }) {
  return <Badge tone={outside(day) ? 'yellow' : day.status === 'within_tolerance' ? 'green' : 'gray'}>{statusLabels[day.status]}</Badge>
}

function DayDetail({ day, office, assign, inDialog = false }: { day: SupplyDay; office: OfficeRecord; assign?: Assign; inDialog?: boolean }) {
  const expected = day.expected_supply_temperature_c
  const tolerance = day.tolerance_c
  const range = expected != null && tolerance != null
    ? degrees(Number(expected) - Number(tolerance)) + ' … ' + degrees(Number(expected) + Number(tolerance)) : null
  const evidence = [
    ['Договор', day.contract_id], ['Точка по договору', day.delivery_point_name ?? day.delivery_point_id],
    ['Точка в ведомости', day.measurement_point_id], ['Погода по договору', day.contract_weather_source],
    ['Погода в ведомости', day.weather_source], ['Источник подачи', day.supply_source],
    ['Договорный график', day.schedule_document_ref ?? day.schedule_id], ['Ведомость', day.statement_document_ref ?? day.statement_id],
  ].filter(([, value]) => value != null)
  function assignCheck() {
    const reason = [office.address, day.date, statusLabels[day.status] + ' на ' + degrees(day.outside_tolerance_by_c),
      'Факт ' + degrees(day.actual_supply_temperature_c), 'по договору ' + degrees(day.expected_supply_temperature_c),
      'допуск ±' + degrees(day.tolerance_c)].join('. ')
    assign?.(reason.slice(0, 1000), ('Сверить ведомость и измерение на точке «' +
      (day.delivery_point_name ?? day.delivery_point_id ?? 'ввод в здание') + '». Договор ' + day.contract_id + '.').slice(0, 1000))
  }
  return <aside className="panel heat-detail" aria-label="Разбор дня" data-status={day.status}>
    {!inDialog && <PanelHeading title={dayLabel(day.date)} end={<Status day={day} />} />}
    <div className="heat-detail-body">{inDialog && <div><Status day={day} /></div>}
      {outside(day) && <p className="heat-finding"><strong>{degrees(day.outside_tolerance_by_c)}</strong> {day.status === 'below_tolerance' ? 'ниже нижней границы' : 'выше верхней границы'}</p>}
      {day.reason_code && <p className="heat-reason">{dayReason(day)}</p>}
      <dl className="heat-values">
        <div><dt>На улице</dt><dd>{degrees(day.outdoor_temperature_c)}</dd></div>
        <div><dt>Подача по договору</dt><dd>{degrees(day.expected_supply_temperature_c)}</dd></div>
        {range && <div><dt>Допустимый диапазон</dt><dd>{range}</dd></div>}
        <div><dt>Допуск</dt><dd>{day.tolerance_c == null ? '—' : '±' + degrees(day.tolerance_c)}</dd></div>
        <div><dt>Фактическая подача</dt><dd>{degrees(day.actual_supply_temperature_c)}</dd></div>
        <div><dt>Факт минус договор</dt><dd>{degrees(day.deviation_c)}</dd></div>
      </dl>
      {!!evidence.length && <details className="heat-evidence"><summary>Точка измерения и документы</summary>
        <dl className="heat-values">{evidence.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </details>}
      {assign && outside(day) && <button className="button button-primary" onClick={assignCheck}>Назначить проверку инженеру</button>}
    </div>
  </aside>
}

function MonthlyReport({ report, office, assign }: { report: SupplyReport; office: OfficeRecord; assign?: Assign }) {
  const violations = report.days.filter(outside)
  const [selectedDate, setSelectedDate] = useState((violations[0] ?? report.days[0])?.date)
  const [dayOpen, setDayOpen] = useState(false)
  function selectDay(day: SupplyDay) {
    setSelectedDate(day.date)
    setDayOpen(window.matchMedia('(max-width: 680px)').matches)
  }
  const selected = report.days.find(day => day.date === selectedDate)
  const offset = (new Date(report.month + 'T12:00:00Z').getUTCDay() + 6) % 7
  const marks = { below_tolerance: '↓', above_tolerance: '↑', within_tolerance: '✓', insufficient_data: '–' }
  return <>
    <Summary metrics={[
      { label: 'Проверено дней', value: report.checked_days + ' из ' + report.days.length, hint: 'Дни, когда удалось сопоставить измерения и договорный график.', tone: 'info' },
      { label: 'Ниже допуска', value: report.below_tolerance_days, tone: report.below_tolerance_days ? 'warning' : undefined },
      { label: 'Выше допуска', value: report.above_tolerance_days, tone: report.above_tolerance_days ? 'warning' : undefined },
      { label: 'Недостаточно данных', value: report.insufficient_data_days, hint: 'Выберите день в ведомости, чтобы увидеть причину пропуска.', tone: report.insufficient_data_days ? 'muted' : undefined },
    ]} />
    <div className="supply-audit">
      <section className="panel supply-calendar" aria-label="Календарь поставки">
        <PanelHeading title="Суточная ведомость" subtitle={monthLabel(report.month.slice(0, 7)) + ' · ' + report.timezone} />
        <div className="supply-month">
          {['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map(d => <span className="weekday" key={d}>{d}</span>)}
          {report.days.map((day, i) => <button type="button" key={day.date} data-status={day.status}
            style={i === 0 ? { gridColumnStart: offset + 1 } : undefined}
            aria-pressed={day.date === selectedDate} aria-label={dayLabel(day.date) + ', ' + statusLabels[day.status]}
            title={statusLabels[day.status]} onClick={() => selectDay(day)}>
            {Number(day.date.slice(-2))}<small aria-hidden="true">{marks[day.status]}</small>
          </button>)}
        </div>
        <div className="calendar-key">{(Object.keys(marks) as (keyof typeof marks)[]).map(status => <span key={status}>
          <b data-status={status}>{marks[status]}</b>{statusLabels[status]}</span>)}</div>
        <button className="button supply-export" onClick={() => downloadReport(report, office.name)}><Download size={15} /> Скачать CSV за месяц</button>
        {!!violations.length && <button className="button supply-export" onClick={() => downloadReport(report, office.name, true)}>
          <Download size={15} /> Скачать отклонения для претензии</button>}
      </section>
      {selected && (dayOpen ? <Dialog title={dayLabel(selected.date)} onClose={() => setDayOpen(false)}>
        <DayDetail day={selected} office={office} inDialog assign={assign && ((reason, instructions) => {
          setDayOpen(false)
          assign(reason, instructions)
        })} />
      </Dialog> : <DayDetail day={selected} office={office} assign={assign} />)}
      <section className="panel supply-trend"><PanelHeading title="Температура подачи по дням" subtitle={monthLabel(report.month.slice(0, 7)) + ' · °C'} />
        <HeatChart days={report.days} selected={selectedDate} select={selectDay} />
      </section>
    </div>
  </>
}

export function HeatSupply({ api, office, month, assign }: { api: Api; office: OfficeRecord; month: string; assign?: Assign }) {
  const [attempt, setAttempt] = useState(0)
  const load = useCallback((signal: AbortSignal) =>
    api<SupplyReport>(officeUrl(office.id) + '/heat-supply?month=' + month + '-01', { signal }), [api, office.id, month, attempt])
  const query = useApiQuery(load)
  if (!query) return <p className="panel-foot" role="status">Загружаем сверку поставки тепла…</p>
  if (!query.data) return <section className="panel"><Empty title="Не удалось загрузить сверку" description={apiMessage(query.error)}>
    <button className="button" onClick={() => setAttempt(attempt + 1)}>Повторить</button></Empty></section>
  return <MonthlyReport key={month} report={query.data} office={office} assign={assign} />
}
