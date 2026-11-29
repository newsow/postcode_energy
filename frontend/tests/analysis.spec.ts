import { expect, test } from '@playwright/test'
import { analysis, app, bill } from './fixtures'

for (const scenario of [
  { reason: 'measurement_scope_not_office', heading: 'Общедомовой счётчик' },
  { reason: 'resource_absent', heading: 'Ресурс не подключён в реестре' },
  { reason: 'no_exact_interval', heading: 'Недостаточно показаний за месяц' },
  { reason: 'uncalculated', heading: 'Аналитика ещё не рассчитана' },
  { reason: 'empty', heading: 'Недостаточно показаний за месяц' },
]) {
  test('Причина отсутствия оценки: ' + scenario.reason, async ({ page }) => {
    const absent = scenario.reason === 'resource_absent'
    await app(page, 'network_manager', path => {
      if (path.endsWith('/analytics')) return ['uncalculated', 'empty'].includes(scenario.reason) ? { json: {}, status: 404 } :
        { json: { ...analysis, analysis_status: absent ? 'not_applicable' : 'insufficient_data', status_reasons: [scenario.reason], hypotheses: [], actual_consumption: null, expected_consumption: null } }
      if (path.endsWith('/consumption')) return { json: { ...bill, consumption: scenario.reason === 'uncalculated' ? '0' : null,
        data_status: absent ? 'not_applicable' : scenario.reason === 'uncalculated' ? 'complete' : 'unavailable',
        charge_rub: absent ? null : '1200', payment_type: absent ? null : 'fixed' } }
    })
    await page.goto('/offices/office-0?resource=electricity&period=2025-09')
    await expect(page.getByRole('heading', { name: scenario.heading })).toBeVisible()
    if (absent) await expect(page.getByRole('heading', { name: 'Начисление за период' })).toHaveCount(0)
    else await expect(page.getByText('Фиксированный платёж')).toBeVisible()
    if (scenario.reason === 'uncalculated') await expect(page.getByText('0 кВт·ч', { exact: true })).toBeVisible()
  })
}
for (const role of ['regional_manager', 'network_manager'] as const) {
  test('Гипотеза выше истории и полномочия ' + role, async ({ page }) => {
    await app(page, role)
    await page.goto('/offices/office-0?resource=electricity&period=2025-09')
    await expect(page.getByRole('heading', { name: 'Расход по месяцам' })).toBeVisible()
    const titles = await page.locator('h2').allTextContents()
    expect(titles.indexOf('Что проверить')).toBeLessThan(titles.indexOf('Расход по месяцам'))
    const assign = page.getByRole('button', { name: 'Назначить проверку' })
    await assign.click()
    await expect(page.getByLabel('Причина')).toHaveValue(analysis.hypotheses[0].description)
    await expect(page.getByLabel('Что проверить')).toHaveValue(analysis.hypotheses[0].recommended_action)
  })
}

test('Расход за шесть месяцев оставляет разрыв, паспорт сохраняет перерыв и дни закрытия', async ({ page }) => {
  await app(page, 'network_manager', (path) => {
    if (path === '/offices/office-0') return { json: { id: 'office-0', name: 'Казань 0', region_id: 'rt', address: 'ул. Мира',
      work_schedule: 'пн, выходной вт, открыто: 09:00 - 17:00, перерыв: 12:00 - 13:00 ср, открыто: 10:00 - 19:00' } }
  })
  await page.goto('/offices/office-0?resource=electricity&period=2025-09')
  const chart = page.getByRole('figure', { name: 'Расход и ожидание' })
  await expect(chart.locator('.series-line').first()).toHaveAttribute('d', /^\s*M[^L]+M[^L]+$/)
  await chart.getByRole('button', { name: /август/ }).click()
  await expect(chart.locator('.chart-readout')).toContainText('Факт Нет данных')
  const month = (await page.getByRole('combobox', { name: 'Месяц', exact: true }).boundingBox())!
  const assign = (await page.getByRole('button', { name: 'Назначить инженера' }).boundingBox())!
  expect(Math.abs(assign.y + assign.height - month.y - month.height)).toBeLessThan(2)
  await page.getByRole('button', { name: 'Паспорт отделения' }).click()
  const days = page.locator('.office-hours li')
  await expect(days).toHaveCount(3)
  await expect(days.nth(0)).toContainText('выходной')
  await expect(days.nth(1)).toContainText('перерыв: 12:00 - 13:00')
})
