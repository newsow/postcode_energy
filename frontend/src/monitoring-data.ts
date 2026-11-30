export interface RegionStats {
  id: string; offices: number; assessed: number; deviations: number; charge: string | null; billed: number
  potential: string | null; potential_offices?: number; positive_deviation?: string | null
}
export interface OfficeStatus { id: string; status: string; peer_status: string | null }
export interface MonitoringData { regions: RegionStats[]; offices: OfficeStatus[] }

export const totalAmount = (rows: RegionStats[], key: 'charge' | 'potential' | 'positive_deviation') =>
  rows.some((row) => row[key] != null) ? rows.reduce((sum, row) => sum + Number(row[key] ?? 0), 0) : null

export const needsReview = (row?: OfficeStatus) => row?.status === 'review_required' || row?.peer_status === 'persistently_above_peers'

export function officeState(row?: OfficeStatus) {
  return needsReview(row) ? 'review' : row?.status === 'within_expected' ? 'ok' : 'unknown'
}
