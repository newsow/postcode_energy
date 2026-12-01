import { expect, test } from '@playwright/test'
import { analysis, app, bill } from './fixtures'

test('Из бюджета сети в проблемное отделение и обратно по хлебным крошкам', async ({ page }) => {
  await app(page, 'network_manager', (path, url) => {
    if (path !== '/monitoring') return
    const current = url.searchParams.get('start') === '2025-09-01'
    return { json: {
      regions: [{ id: 'rt', offices: 202, assessed: 2, deviations: 1, charge: current ? '0' : null, billed: 1, potential: null }],
      offices: [{ id: 'office-0', status: 'review_required' }, { id: 'office-1', status: 'within_expected' }],
    } }
  })
  await page.goto('/budget?period=2025-09&resource=electricity')
  await expect(page.locator('.summary')).toContainText('0 ₽')
  await page.getByRole('button', { name: 'Справка: Известные начисления' }).hover()
  await expect(page.getByRole('tooltip')).toContainText('Полный расчёт: 1 из 202')
  await expect(page.locator('.summary')).toContainText('Нет оценки')
  await page.getByRole('link', { name: 'Татарстан республика' }).click()
  await expect(page.getByRole('combobox', { name: 'Статус отделения' })).toHaveValue('review')
  const list = page.locator('.regional-directory')
  await expect(list.locator('tbody tr')).toHaveCount(1)
  await list.getByRole('link', { name: 'Казань 0' }).click()
  const crumbs = page.getByRole('navigation', { name: 'Хлебные крошки' })
  await expect(crumbs.locator('[aria-current="page"]')).toHaveText('Казань 0')
  await crumbs.getByRole('link', { name: 'Татарстан республика' }).click()
  await expect(page).toHaveURL(url => url.pathname === '/regions/rt' && url.searchParams.get('period') === '2025-09')
})

test('Бюджет региона запрашивает только свой регион, ведёт к проверке и назначению инженера', async ({ page }) => {
  const calls = await app(page, 'regional_manager', path => path === '/monitoring' ? { json: {
    regions: [{ id: 'rt', offices: 202, assessed: 2, deviations: 1, billed: 0, charge: null, potential: null }],
    offices: [{ id: 'office-0', status: 'within_expected', peer_status: 'persistently_above_peers' }],
  } } : undefined)
  await page.goto('/budget?period=2025-09&resource=electricity')
  await page.getByRole('link', { name: 'Казань 0', exact: true }).click()
  expect(calls.filter(path => path.startsWith('/monitoring?')).every(path => path.includes('region_id=rt'))).toBe(true)
  await page.getByRole('button', { name: 'Назначить инженера' }).click()
  await expect(page.getByRole('dialog').getByLabel('Инженер')).toHaveValue('e')
})

test('Бюджет отделения показывает известную часть начисления и исключает устаревшую оценку экономии', async ({ page }) => {
  const calls = await app(page, 'office_manager', path => {
    if (path.endsWith('/consumption')) return { json: { ...bill, charge_rub: null, known_charge_rub: '450', billing_status: 'partial' } }
    if (path.endsWith('/analytics')) return { json: { ...analysis, freshness_status: 'stale', potential_payment_savings_rub: '10000' } }
  })
  await page.goto('/budget')
  await expect(page.locator('.summary')).toContainText('450 ₽')
  await expect(page.locator('.summary')).toContainText('Нет оценки')
  await expect(page.getByText(/При фиксированном платеже/)).toBeVisible()
  expect(calls.some(path => path.startsWith('/monitoring'))).toBe(false)
  await page.getByRole('link', { name: 'Открыть аналитику отделения' }).click()
  await expect(page.getByRole('button', { name: 'Назначить инженера' })).toBeVisible()
})

test('Пагинация и поиск отделения по словам из разных полей', async ({ page }) => {
  await app(page, 'admin')
  await page.goto('/settings')
  await expect(page.locator('tbody tr')).toHaveCount(20)
  await page.getByRole('button', { name: 'Далее' }).click()
  await expect(page.locator('.list-pager')).toContainText('21–40')
  await page.getByRole('searchbox', { name: 'Поиск отделения' }).fill('420201 МИРА Казань')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('Казань 201')
})

test('Реестр руководителя совмещает статус за месяц, тип отделения и поиск', async ({ page }) => {
  await app(page, 'network_manager', path => path === '/monitoring' ? { json: {
    regions: [], offices: [{ id: 'office-1', status: 'within_expected', peer_status: 'persistently_above_peers' }],
  } } : undefined)
  await page.goto('/offices?period=2025-09&resource=electricity')
  await page.getByRole('combobox', { name: 'Статус отделения' }).selectOption('review')
  await page.getByLabel('Тип отделения').selectOption('village')
  await page.getByLabel('Поиск отделения').fill('Мира Казань')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.locator('tbody')).toContainText('Казань 1')
  await expect(page.locator('tbody a')).toHaveAttribute('href', /period=2025-09/)
})

test('Бюджет сети показывает шесть регионов и ищет по всем страницам', async ({ page }) => {
  const regions = Array.from({ length: 24 }, (_, i) => ({ id: 'r' + i, name: 'Регион ' + i }))
  await app(page, 'network_manager', path => {
    if (path === '/regions') return { json: regions }
    if (path === '/monitoring') return { json: { regions: regions.map(({ id }) =>
      ({ id, offices: 20, assessed: 5, billed: 5, charge: '150', potential: '25', deviations: 1 })), offices: [] } }
  })
  await page.goto('/budget?resource=heat&period=2025-01')
  await expect(page.locator('tbody tr')).toHaveCount(6)
  await page.getByRole('button', { name: 'Далее' }).click()
  await expect(page.locator('.list-pager')).toContainText('7–12 из 24')
  await page.getByRole('searchbox', { name: 'Поиск региона' }).fill('Регион 23')
  await expect(page.locator('tbody tr')).toHaveCount(1)
  await expect(page.getByRole('link', { name: 'Регион 23' })).toHaveAttribute('href', /regions\/r23/)
})
