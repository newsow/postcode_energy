import { useEffect, useState } from 'react'

export const accountRoles = {
  admin: 'Администратор',
  network_manager: 'Руководитель сети',
  regional_manager: 'Руководитель региона',
  office_manager: 'Руководитель отделения',
  operator: 'Сотрудник отделения',
  engineer: 'Инженер',
} as const

export interface Session {
  access_token: string
  expires_at: string
  role: keyof typeof accountRoles
  office_id: string | null
  region_id: string | null
}

export interface OfficeRecord {
  id: string
  region_id: string
  office_type_id: string
  name: string
  address: string
  latitude: Decimal
  longitude: Decimal
  postal_code: string | null
  timezone: string
  work_schedule: string | null
  area_m2: string | null
  heated_area_m2: string | null
  heated_area_source: 'observed' | 'estimated' | 'synthetic' | null
  floors: number | null
  placement_type: string | null
}

export type OfficeDirectoryEntry = Pick<OfficeRecord,
  'id' | 'region_id' | 'office_type_id' | 'name' | 'address' | 'postal_code' | 'latitude' | 'longitude'>

export interface NamedRecord { id: string; name: string; unit?: string }

export interface HeatingHypothesis {
  type: string
  status: string
  description: string
  evidence: string[]
  recommended_action: string
}

type Decimal = string | number | null

export interface AnalyticsResult {
  period_start: string
  period_end_exclusive: string
  timezone: string
  unit: string
  actual_consumption: Decimal
  model_version?: string | null
  expected_consumption: Decimal
  expected_consumption_lower: Decimal
  expected_consumption_upper: Decimal
  deviation_consumption: Decimal
  deviation_pct: Decimal
  potential_payment_savings_rub: Decimal
  analysis_status: string
  status_reasons: string[]
  freshness_status?: 'current' | 'stale' | null
  hypotheses: HeatingHypothesis[]
  peer_comparison?: {
    unit: string
    median_expected_consumption: Decimal
    peer_count: number
    deviation_pct: Decimal
    status: 'within_peer_limit' | 'above_peers' | 'persistently_above_peers' | 'unavailable'
    reason_code?: string | null
  } | null
  usage_indicators?: { visitors: number | null; liters_per_visitor: Decimal } | null
}

export interface Consumption {
  data_status: 'complete' | 'partial' | 'unavailable' | 'not_applicable'
  status_reasons: string[]
  intervals: { measurement_scope: string; include_in_total: boolean }[]
  consumption: Decimal
  known_consumption: Decimal
  unit: string
  charge_rub: Decimal
  known_charge_rub: Decimal
  billing_status: 'complete' | 'partial' | 'unavailable' | 'not_applicable'
  payment_type: 'metered' | 'fixed' | 'mixed' | null
}

export interface MeterRecord { id: string; serial_number: string }

export interface ReadingRecord { id: string; meter_id: string; observed_at: string; value: Decimal; quality: string }

export class ApiError extends Error {
  constructor(public status: number, public detail?: unknown) { super(`HTTP ${status}`) }
}

const apiBase = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '') + '/api/v1'

async function request<T>(path: string, init: RequestInit = {}, token?: string): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body) headers.set('Content-Type', 'application/json')
  if (token) headers.set('Authorization', `Bearer ${token}`)
  let response: Response
  try { response = await fetch(apiBase + path, { ...init, headers }) }
  catch (error) {
    if (init.body && error instanceof DOMException && error.name === 'TimeoutError') throw new ApiError(408)
    throw error
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new ApiError(response.status, payload?.detail)
  }
  if (response.headers.get('Content-Type')?.startsWith('application/pdf')) return response.blob() as Promise<T>
  return response.status === 204 ? undefined as T : response.json() as Promise<T>
}

export const login = (login: string, password: string) => request<Session>('/auth/login', { method: 'POST', body: JSON.stringify({ login, password }) })

export function makeApi(session: Session, onExpired: () => void) {
  return async <T>(path: string, init?: RequestInit) => {
    try {
      return await request<T>(path, init, session.access_token)
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) onExpired()
      throw error
    }
  }
}

export type Api = ReturnType<typeof makeApi>

export async function listAll<T>(api: Api, path: string, signal: AbortSignal) {
  const rows: T[] = []
  const limit = 200
  for (let offset = 0; ; offset += limit) {
    const page = await api<T[]>(`${path}${path.includes('?') ? '&' : '?'}limit=${limit}&offset=${offset}`, { signal })
    rows.push(...page)
    if (page.length < limit) return rows
  }
}

export function useApiQuery<T>(load: (signal: AbortSignal) => Promise<T>, timeoutMs?: number) {
  const [snapshot, setSnapshot] = useState<{ load: typeof load; data?: T; error?: unknown }>()

  useEffect(() => {
    const abort = new AbortController()
    const signal = timeoutMs ? AbortSignal.any([abort.signal, AbortSignal.timeout(timeoutMs)]) : abort.signal
    load(signal).then(
      (data) => { if (!abort.signal.aborted) setSnapshot({ load, data }) },
      (error: unknown) => { if (!abort.signal.aborted) setSnapshot({ load, error }) },
    )
    return () => abort.abort()
  }, [load, timeoutMs])

  return snapshot?.load === load ? snapshot : undefined
}

export function apiMessage(error: unknown) {
  if (error instanceof DOMException && error.name === 'TimeoutError') return 'Сервер долго отвечает. Повторите запрос.'
  if (error instanceof ApiError) {
    if (error.status === 408) return 'Сервер не подтвердил сохранение. Перед повторной отправкой откройте список и проверьте результат.'
    if (error.detail === 'Reply or document required') return 'Напишите ответ по поручению или приложите отчёт.'
    if (error.detail === 'Order requires a document') return 'Приложите акт или отчёт к ответу.'
    if (error.detail === 'Report outside order scope') return 'Выберите документ из отделения или региона поручения.'
    if (error.detail === 'Order already completed') return 'Поручение уже завершено.'
    if (error.status === 403) return 'У вашей учётной записи нет доступа к этому действию.'
    if (error.status === 404) return 'Запись не найдена или недоступна.'
    if (error.status === 409) return 'Такая запись уже существует.'
    if (error.status === 422 && Array.isArray(error.detail)) {
      const fields: Record<string, string> = { assignee_id: 'Получатель', title: 'Тема', instruction: 'Что сделать',
        due_on: 'Срок исполнения', reply: 'Ответ по поручению', month: 'Отчётный месяц', resource: 'Ресурс' }
      for (const issue of error.detail) {
        const field = issue?.loc?.at(-1)
        if (issue.type === 'extra_forbidden' && (field === 'report_ids' || field === 'requires_document')) {
          return 'Эта версия сервера ещё не поддерживает отчёты в поручениях. Повторите отправку после обновления сервера.'
        }
        const label = fields[field]
        if (issue?.loc?.at(-1) === 'report_ids' && issue.type === 'too_long') return 'За один раз можно приложить до 50 документов.'
        if (!label) continue
        if (issue.type === 'string_too_long' && issue.ctx?.max_length) return 'Сократите поле «' + label + '» до ' + issue.ctx.max_length + ' знаков.'
        if (issue.type === 'missing' || issue.type === 'string_too_short') return 'Заполните поле «' + label + '».'
        return 'Проверьте значение в поле «' + label + '».'
      }
    }
    if (error.status === 422) return 'Проверьте заполненные поля.'
    if (error.status === 401) return 'Войдите снова.'
  }
  return 'Сервер не ответил. Проверьте подключение и повторите попытку.'
}

export function localMonthBounds(month: string) {
  const [year, number] = month.split('-').map(Number)
  const end = number === 12 ? `${year + 1}-01` : `${year}-${String(number + 1).padStart(2, '0')}`
  return { start: `${month}-01`, end: `${end}-01` }
}

export function monthNow() {
  const now = new Date()
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
}

const numberFormat = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const decimalText = (value: Exclude<Decimal, null>) => numberFormat.format(Number(value))
export const unitLabel = (value: string) => ({ Gcal: 'Гкал', kWh: 'кВт·ч', m3: 'м³' }[value] ?? value)
export const officeUrl = (id: string) => `/offices/${encodeURIComponent(id)}`

export interface AnalysisPeriod { resource: string; start: string; end: string }
export interface FieldDefinition extends NamedRecord { kind: 'text' | 'number' | 'date' }
export type FieldValues = Record<string, string | number>
export interface EmployeeProfile {
  full_name: string | null
  email: string | null
  phone: string | null
}
export interface Employee extends EmployeeProfile { id: string; login: string; role: Session['role'] }
export interface Account extends Employee { region_id: string | null; office_id: string | null }
export const workKinds = { inspection: 'Осмотр отделения', meter_check: 'Проверка счётчика', maintenance: 'Обслуживание оборудования' } as const
export interface WorkTask {
  order_id?: string | null
  id: string
  kind: keyof typeof workKinds
  title: string
  office_id: string
  office_name: string
  address: string
  timezone: string
  due_at: string
  reason: string
  instructions: string
  assignee_id: string
  assignee: string
  assignee_name: string | null
  status: string
  result: string | null
}

export function asMonth(period: AnalysisPeriod) {
  const month = period.start.slice(0, 7)
  const { start, end } = localMonthBounds(month)
  return period.start === start && period.end === end ? month : null
}

export const monthLabel = (month: string) => new Intl.DateTimeFormat('ru-RU', {
  month: 'long', year: 'numeric', timeZone: 'UTC',
}).format(new Date(month + '-01T12:00:00Z'))

export function previousMonth(month: string) {
  return new Date(Date.parse(month + '-01T00:00:00Z') - 86400000).toISOString().slice(0, 7)
}

export function officeLocalTime(date: Date, timezone: string) {
  return new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short', timeZone: timezone })
    .format(date).replace(' ', 'T')
}

export function officeTime(value: string, timezone: string) {
  const desired = Date.parse(value + 'Z')
  if (!Number.isFinite(desired)) return null
  let guess = desired
  for (let attempt = 0; attempt < 3; attempt++) {
    const displayed = officeLocalTime(new Date(guess), timezone)
    if (displayed === value) return new Date(guess).toISOString()
    guess += desired - Date.parse(displayed + 'Z')
  }
  return null
}
