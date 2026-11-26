import geography from './data/geography.json'
import snapshots from './data/monitoring.json'

export const periods = {
  '2026-01': 'Январь 2026',
  '2026-02': 'Февраль 2026',
} as const

export const resources = {
  heat: { name: 'Отопление', unit: 'Гкал', caption: 'тепла' },
  electricity: { name: 'Электричество', unit: 'кВт·ч', caption: 'электричества' },
  water: { name: 'Вода', unit: 'м³', caption: 'воды' },
} as const

export const roles = {
  network: 'Руководитель сети',
  regional: 'Руководитель региона',
  employee: 'Сотрудник отделения',
  engineer: 'Инженер',
} as const

export type Period = keyof typeof periods
export type Resource = keyof typeof resources
export type Role = keyof typeof roles
export type FilterChange = { period: Period } | { resource: Resource }
export type RegionStatus = 'high' | 'watch' | 'ok' | 'none'
export type OfficeStatus = 'red' | 'yellow'

export interface Office {
  id: string
  city: string
  x: number
  y: number
  actual: number
  expected: number
  delta: number
  potential: number
  status: OfficeStatus
  check: string
  actualSeries: number[]
  expectedSeries: number[]
}

export interface Region {
  id: string
  name: string
  potential: number | null
  deviations: number
  officesTotal: number
  assessed: number
  billed: number
  status: RegionStatus
  offices: Office[]
}

export interface Slice {
  period: Period
  resource: Resource
  dates: string
  regions: Region[]
}

export const demoRegion = 'MUR'
export const demoOffice = '183038'
export const regionsGeometry = geography
const slices: Slice[] = snapshots.map((snapshot) => ({
  ...snapshot,
  period: snapshot.period === '2026-02' ? '2026-02' : '2026-01',
  resource: snapshot.resource === 'electricity' || snapshot.resource === 'water' ? snapshot.resource : 'heat',
  regions: snapshot.regions.map((region) => ({
    ...region,
    status: region.status as RegionStatus,
    offices: region.offices.map((office) => ({ ...office, status: office.status as OfficeStatus })),
  })),
}))

export function getSlice(period: Period, resource: Resource): Slice {
  return slices.find((item) => item.period === period && item.resource === resource) ?? slices[0]
}

export function needsAttention(region: Region) {
  return region.status === 'high' || region.status === 'watch'
}

export function getNetworkSummary(regions: Region[]) {
  const attention = regions.filter(needsAttention)
  const totals = regions.reduce((sum, r) => ({
    billed: sum.billed + r.billed,
    potential: sum.potential + (r.potential ?? 0),
    total: sum.total + r.officesTotal,
    assessed: sum.assessed + r.assessed,
  }), { billed: 0, potential: 0, total: 0, assessed: 0 })

  return {
    ...totals,
    potential: regions.some((region) => region.potential !== null) ? totals.potential : null,
    attention: attention.length,
    top: [...attention].sort((a, b) => (b.potential ?? 0) - (a.potential ?? 0)).slice(0, 5),
  }
}

const integer = new Intl.NumberFormat('ru-RU')
const decimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
const millions = new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const shortDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeZone: 'UTC' })

export const quantity = (value: number) => decimal.format(value)
export const count = (value: number) => integer.format(value)
export const rubles = (value: number | null) => value === null ? 'Нет оценки' : `${integer.format(value)} ₽`
export const millionRubles = (value: number) => `${millions.format(value / 1_000_000)} млн ₽`
export const coverage = (assessed: number, total: number) => total ? `${decimal.format(assessed * 100 / total)}%` : 'Нет оценки'
export const dateLabel = (iso: string) => shortDate.format(new Date(`${iso}T00:00:00Z`))
export const regionPath = (region: string) => `/regions/${region}`
export const officePath = (region: string, office: string) => `${regionPath(region)}/offices/${office}`
export const officeKey = (slice: Slice, region: string, office: string) => `${slice.period}/${slice.resource}/${region}/${office}`

export const regionStatusLabel: Record<RegionStatus, string> = {
  high: 'Требует внимания',
  watch: 'Требует внимания',
  ok: 'В пределах критерия',
  none: 'Недостаточно данных',
}

export function roleHome(role: Role) {
  if (role === 'regional') return regionPath(demoRegion)
  if (role === 'employee') return '/readings'
  if (role === 'engineer') return '/work'
  return '/'
}
