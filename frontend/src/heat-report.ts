export type DayStatus = 'within_tolerance' | 'below_tolerance' | 'above_tolerance' | 'insufficient_data'
export interface SupplyDay {
  date: string
  status: DayStatus
  reason_code: string | null
  contract_id: string | null
  schedule_id: string | null
  statement_id: string | null
  delivery_point_id: string | null
  delivery_point_name: string | null
  measurement_point_id: string | null
  contract_weather_source: string | null
  weather_source: string | null
  supply_source: string | null
  schedule_document_ref: string | null
  statement_document_ref: string | null
  outdoor_temperature_c: string | null
  expected_supply_temperature_c: string | null
  actual_supply_temperature_c: string | null
  tolerance_c: string | null
  deviation_c: string | null
  outside_tolerance_by_c: string | null
}

export interface SupplyReport {
  office_id: string
  month: string
  timezone: string
  checked_days: number
  below_tolerance_days: number
  above_tolerance_days: number
  insufficient_data_days: number
  days: SupplyDay[]
}

export const statusLabels: Record<DayStatus, string> = {
  below_tolerance: 'Ниже допуска', above_tolerance: 'Выше допуска',
  within_tolerance: 'В пределах допуска', insufficient_data: 'Недостаточно данных',
}
const reasonLabels: Record<string, string> = {
  missing_contract: 'На эту дату нет договора на поставку тепла.',
  missing_schedule: 'На эту дату нет договорного графика.',
  missing_measurement: 'В ведомости нет измерения за этот день.',
  delivery_point_mismatch: 'Точка измерения не совпадает с точкой по договору.',
  weather_source_mismatch: 'Источник погоды в ведомости отличается от договорного.',
  missing_outdoor_temperature: 'В ведомости отсутствует наружная температура.',
  missing_supply_temperature: 'В ведомости отсутствует температура подачи.',
  outdoor_temperature_outside_schedule: 'Наружная температура выходит за пределы договорного графика.',
}
export const dayReason = (day: SupplyDay) => day.reason_code ? reasonLabels[day.reason_code] ?? day.reason_code : ''
export const outside = (day: SupplyDay) => day.status === 'below_tolerance' || day.status === 'above_tolerance'
const degreesFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 6 })
export const degrees = (value: string | number | null) => value == null ? '—' : degreesFormat.format(Number(value)) + ' °C'
const dateFormat = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' })
export const dayLabel = (date: string) => dateFormat.format(new Date(date + 'T12:00:00Z'))

export function downloadReport(report: SupplyReport, officeName: string, onlyOutside = false) {
  const columns: [keyof SupplyDay, string][] = [
    ['date', 'Дата'], ['status', 'Результат сверки'], ['reason_code', 'Причина'],
    ['outdoor_temperature_c', 'На улице, °C'], ['expected_supply_temperature_c', 'По договору, °C'],
    ['actual_supply_temperature_c', 'Факт, °C'], ['tolerance_c', 'Допуск ±°C'],
    ['deviation_c', 'Факт минус договор, °C'], ['outside_tolerance_by_c', 'За границей допуска, °C'],
    ['contract_id', 'Договор'], ['schedule_id', 'Версия графика'], ['statement_id', 'Ведомость'],
    ['delivery_point_name', 'Точка по договору'], ['delivery_point_id', 'ID договорной точки'],
    ['measurement_point_id', 'Точка измерения'], ['contract_weather_source', 'Договорный источник погоды'],
    ['weather_source', 'Источник погоды в ведомости'], ['supply_source', 'Источник подачи'],
    ['schedule_document_ref', 'Реквизиты графика'], ['statement_document_ref', 'Реквизиты ведомости'],
  ]
  const days = onlyOutside ? report.days.filter(outside) : report.days
  const rows = [
    ['Отделение', 'ID отделения', 'Месяц', 'Часовой пояс', ...columns.map(([, title]) => title)],
    ...days.map(day => [officeName, report.office_id, report.month.slice(0, 7), report.timezone,
      ...columns.map(([key]) => key === 'status' ? statusLabels[day.status] : key === 'reason_code' ? dayReason(day) : day[key] ?? '')]),
  ]
  const escapeCell = (cell: string) => {
    const safe = /^[\s]*[=+@-]/.test(cell) && !/^-?\d+(\.\d+)?$/.test(cell) ? "'" + cell : cell
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  const csv = rows.map(row => row.map(escapeCell).join(';')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = (onlyOutside ? 'Отклонения-поставки-тепла_' : 'Поставка-тепла_') + report.office_id + '_' + report.month.slice(0, 7) + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
