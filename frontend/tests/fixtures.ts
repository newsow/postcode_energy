import { expect, type Page } from '@playwright/test'
import type { Session } from '../src/backend'

export const offices = Array.from({ length: 203 }, (_, index) => ({
  id: 'office-' + index, region_id: index < 202 ? 'rt' : 'msk',
  office_type_id: index % 2 ? 'village' : 'city', postal_code: String(420000 + index),
  name: index < 202 ? 'Казань ' + index : 'Москва 1', address: 'ул. Мира, ' + index,
  latitude: index < 2 ? 55.79 : index === 2 ? 55.85 : null,
  longitude: index < 2 ? 49.12 : index === 2 ? 49.18 : null, timezone: 'Europe/Moscow',
}))
const regions = [{ id: 'rt', name: 'Татарстан республика' }, { id: 'msk', name: 'Москва' }]
const types = [{ id: 'city', name: 'Городское' }, { id: 'village', name: 'Сельское' }]
export const july = { resource: 'electricity', start: '2025-07-01', end: '2025-08-01' }
export const september = { resource: 'electricity', start: '2025-09-01', end: '2025-10-01' }
export const bill = { unit: 'kWh', consumption: '0', data_status: 'complete', charge_rub: '1200', known_charge_rub: '1200', payment_type: 'fixed', billing_status: 'complete', intervals: [], status_reasons: [] }
export const analysis = {
  period_start: september.start, unit: 'kWh', actual_consumption: '0', expected_consumption: '5', deviation_pct: null,
  analysis_status: 'review_required', freshness_status: 'current', status_reasons: [],
  hypotheses: [{ type: 'meter', description: 'Проверить учёт освещения', evidence: ['Смена профиля расхода'], recommended_action: 'Сверить показания счётчика' }],
}
export const accounts = [
  { id: 'u', login: 'test.operator', role: 'operator', office_id: 'office-1', region_id: null },
  { id: 'r', login: 'manager', role: 'regional_manager', office_id: null, region_id: 'rt' },
]
type ApiReply = { json: unknown; status?: number }
type Override = (path: string, url: URL, method: string, body: unknown) => ApiReply | undefined

export async function app(page: Page, role: Session['role'], override?: Override, assignedOffice?: string) {
  await page.context().route('https://tile.openstreetmap.org/**', route => route.abort())
  await page.addInitScript(({ role, assignedOffice }) => {
    sessionStorage.setItem('postcode-energy.session.v1', JSON.stringify({
      access_token: 'local-test', expires_at: new Date(Date.now() + 3600000).toISOString(), role,
      region_id: role === 'regional_manager' ? 'rt' : null, office_id: assignedOffice ?? (role === 'office_manager' ? 'office-0' : null),
    }))
  }, { role, assignedOffice })
  const requests: string[] = []
  await page.context().route('**/api/v1/**', async route => {
    const request = route.request(), url = new URL(request.url()), params = url.searchParams
    const path = url.pathname.slice('/api/v1'.length)
    requests.push(path + url.search)
    const custom = override?.(path, url, request.method(), request.postDataJSON())
    if (custom) return route.fulfill(custom)
    let rows: unknown[]
    if (path === '/reports' || path === '/work-tasks' || path === '/management-orders' || path.endsWith('/documents')) return route.fulfill({ json: [] })
    if (path.endsWith('/employees')) return route.fulfill({ json: [] })
    if (path === '/office-directory') return route.fulfill({ json: offices.filter(row => !params.has('region_id') || row.region_id === params.get('region_id')) })
    if (path === '/offices') rows = offices.filter(row => !params.has('region_id') || row.region_id === params.get('region_id'))
    else if (path === '/regions') rows = regions
    else if (path === '/office-types') rows = types
    else if (path === '/accounts') rows = accounts
    else if (path === '/analysis-periods') return route.fulfill({ json: [july, september] })
    else if (path === '/monitoring') return route.fulfill({ json: { regions: [], offices: [] } })
    else if (path.endsWith('/available-engineers')) return route.fulfill({ json: [{ id: 'e', login: 'Инженер 1' }] })
    else if (path.endsWith('/available-operators')) return route.fulfill({ json: [{ id: 'op', login: 'Оператор 1' }] })
    else if (path.endsWith('/analytics')) return route.fulfill({ json: { ...analysis, period_start: params.get('start') } })
    else if (path.endsWith('/consumption')) return route.fulfill({ json: bill })
    else if (/^\/offices\/[^/]+$/.test(path)) return route.fulfill({ json: offices.find(o => path.endsWith('/' + o.id)) })
    else if (['/office-fields', '/resources', '/meters', '/office-resources'].includes(path)) rows = []
    else if (path.endsWith('/field-values')) return route.fulfill({ json: {} })
    else throw new Error('Не задан тестовый ответ для ' + path)
    const offset = Number(params.get('offset')), limit = Number(params.get('limit') ?? 50)
    await route.fulfill({ json: rows.slice(offset, offset + limit) })
  })
  return requests
}

export async function chooseOffice(page: Page, label: string, region: string, query: string, name: string) {
  const picker = page.getByRole('group', { name: label, exact: true })
  const regionField = picker.getByRole('combobox', { name: 'Регион', exact: true })
  if (await regionField.isEnabled()) {
    const name = regions.find(row => row.id === region)!.name
    await regionField.fill(name)
    await picker.getByRole('option', { name, exact: true }).click()
  }
  await picker.getByLabel('Поиск отделения').fill(query)
  await picker.getByRole('button', { name: new RegExp('^' + name + '\\s') }).click()
  await expect(picker.getByText(name, { exact: true })).toBeVisible()
}
