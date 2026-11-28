import type { OperationalStatus } from './backend'

export interface RegionStats { id: string; offices: number; assessed: number; deviations: number; charge: string | null; billed: number; potential: string | null }
export interface OfficeStatus { id: string; status: string; operational_status?: OperationalStatus | null; peer_status: string | null }
export interface MonitoringData { regions: RegionStats[]; offices: OfficeStatus[] }

export const totalAmount = (rows: RegionStats[], key: 'charge' | 'potential') =>
  rows.some((row) => row[key] != null) ? rows.reduce((sum, row) => sum + Number(row[key] ?? 0), 0) : null

export const operationalStatuses = {
  NORMAL: { text: 'В ожидаемом диапазоне', tone: 'green' },
  MINOR_DEVIATION: { text: 'Несущественное отклонение', tone: 'yellow' },
  MONITORING: { text: 'Под наблюдением', tone: 'yellow' },
  ACTION_REQUIRED: { text: 'Требуется проверка', tone: 'red' },
  DATA_QUALITY_ISSUE: { text: 'Проблема с данными', tone: 'gray' },
} as const satisfies Record<OperationalStatus, { text: string; tone: string }>

export const needsReview = (row?: OfficeStatus) =>
  (row?.operational_status ? row.operational_status === 'ACTION_REQUIRED' : row?.status === 'review_required')
  || row?.peer_status === 'persistently_above_peers'

export function officeState(row?: OfficeStatus) {
  if (needsReview(row)) return 'review'
  switch (row?.operational_status) {
    case 'NORMAL': return 'ok'
    case 'MINOR_DEVIATION': return 'minor'
    case 'MONITORING': return 'monitoring'
    case 'DATA_QUALITY_ISSUE': return 'data-quality'
    default: return row?.status === 'within_expected' ? 'ok' : 'unknown'
  }
}
