import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { app, chooseOffice } from './fixtures'
import type { SupplyDay, SupplyReport } from '../src/heat-report'

const day: SupplyDay = {
  date: '2025-01-01', status: 'below_tolerance', reason_code: null, contract_id: 'contract-1',
  schedule_id: 's1', statement_id: 'v1', delivery_point_id: 'building-inlet', delivery_point_name: 'Ввод в здание',
  measurement_point_id: 'building-inlet', contract_weather_source: 'Станция 1', weather_source: 'Станция 1',
  supply_source: 'Прибор 7', schedule_document_ref: 'Приложение №1', statement_document_ref: 'Ведомость "Январь"; 7',
  outdoor_temperature_c: '-7', expected_supply_temperature_c: '70', actual_supply_temperature_c: '64',
  tolerance_c: '3', deviation_c: '-6', outside_tolerance_by_c: '3',
}
const days: SupplyDay[] = Array.from({ length: 31 }, (_, index) => ({
  ...day, date: '2025-01-' + String(index + 1).padStart(2, '0'),
  status: 'insufficient_data', reason_code: 'missing_measurement', outdoor_temperature_c: null,
  expected_supply_temperature_c: null, actual_supply_temperature_c: null, deviation_c: null, outside_tolerance_by_c: null,
}))
days[0] = day
days[1] = { ...day, date: days[1].date, status: 'within_tolerance', actual_supply_temperature_c: '67', deviation_c: '-3', outside_tolerance_by_c: '0' }
days[2] = { ...days[2], reason_code: 'weather_source_mismatch', actual_supply_temperature_c: '65', weather_source: 'Станция 2' }
days[3] = { ...day, date: days[3].date, status: 'above_tolerance', actual_supply_temperature_c: '75', deviation_c: '5', outside_tolerance_by_c: '2', schedule_id: 's2' }
const report: SupplyReport = { office_id: 'office-0', month: '2025-01-01', timezone: 'Europe/Moscow', checked_days: 3,
  below_tolerance_days: 1, above_tolerance_days: 1, insufficient_data_days: 28, days }

test('Руководитель сверяет допуск, документы и CSV за полный месяц, назначает проверку', async ({ page }) => {
  let task: unknown
  const calls = await app(page, 'office_manager', (path, _url, method, body) => {
    if (path.endsWith('/heat-supply')) return { json: report }
    if (path === '/work-tasks' && method === 'POST') { task = body; return { json: { id: 'task' }, status: 201 } }
  })
  await page.goto('/my-office?period=2025-01')
  await page.getByRole('button', { name: 'Поставка тепла' }).click()
  await expect(page).toHaveURL(/tab=heat-supply/)
  const detail = page.getByRole('complementary', { name: 'Разбор дня' })
  await expect(detail.locator('.heat-finding')).toContainText('3 °C')
  await expect(detail).toContainText('-6 °C')
  const calendar = page.getByRole('region', { name: 'Календарь поставки' })
  await expect(calendar.getByRole('button', { name: /января,/ })).toHaveCount(31)
  await calendar.getByRole('button', { name: '2 января, В пределах допуска' }).click()
  await expect(detail).toContainText('В пределах допуска')
  await expect(detail.getByRole('button', { name: /инженеру/ })).toHaveCount(0)
  await calendar.getByRole('button', { name: '3 января, Недостаточно данных', exact: true }).press('Enter')
  await expect(detail).toContainText('Источник погоды в ведомости отличается')
  const chart = page.getByRole('figure', { name: 'Температура подачи по дням' })
  await expect(chart.locator('.heat-schedule')).toHaveCount(1)
  await expect(chart.locator('.heat-schedule-point')).toHaveCount(1)
  await expect(chart.locator('.heat-point')).toHaveCount(3)
  await expect(chart.locator('.heat-point.outside')).toHaveCount(2)
  await expect(chart.locator('.heat-chart-day')).toContainText('3 января')
  expect(await calendar.getByRole('button', { name: '3 января, Недостаточно данных', exact: true }).evaluate(
    el => getComputedStyle(el).backgroundImage)).toContain('gradient')
  await page.getByRole('figure').getByRole('button', { name: '4 января, Выше допуска' }).click()
  await expect(calendar.getByRole('button', { name: '4 января, Выше допуска' })).toHaveAttribute('aria-pressed', 'true')
  await expect(chart.locator('.heat-chart-day')).toContainText('Факт 75 °C')
  await expect(chart.locator('.heat-chart-day')).toContainText('По договору 70 °C')
  await expect(chart.locator('.heat-chart-day')).toContainText('Допуск ±3 °C')
  await detail.getByText('Точка измерения и документы').click()
  await expect(detail).toContainText('Прибор 7')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Скачать CSV за месяц' }).click()
  const csv = await readFile((await (await download).path())!, 'utf8')
  expect(csv.split('\r\n')).toHaveLength(32)
  expect(csv).toContain('"Ведомость ""Январь""; 7"')
  expect(csv).toContain('"s2"')
  const claimDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Скачать отклонения для претензии' }).click()
  const claim = await readFile((await (await claimDownload).path())!, 'utf8')
  expect(claim.split('\r\n')).toHaveLength(3)
  expect(claim).toContain('"2025-01-01";"Ниже допуска"')
  expect(claim).toContain('"2025-01-04";"Выше допуска"')
  expect(claim).not.toContain('"2025-01-02"')
  expect(claim).not.toContain('"2025-01-03"')
  await detail.getByRole('button', { name: 'Назначить проверку инженеру' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Дата и время в отделении').fill('2026-12-01T12:00')
  await dialog.getByRole('button', { name: 'Назначить', exact: true }).click()
  await expect(page.getByText(/Работа назначена/)).toBeVisible()
  expect(task).toMatchObject({ office_id: 'office-0', assignee_id: 'e', reason: expect.stringContaining('2025-01-04') })
  expect(calls).toContain('/offices/office-0/heat-supply?month=2025-01-01')
})

test('Ссылка на сверку работает без аналитики, смена месяца и повтор запроса, права сети', async ({ page }) => {
  let fail = true
  const requests = await app(page, 'network_manager', (path, url) => {
    if (!path.endsWith('/heat-supply')) return
    if (fail) return { json: {}, status: 503 }
    return { json: url.searchParams.get('month') === '2025-01-01' ? report : {
      ...report, month: '2025-02-01', checked_days: 0, below_tolerance_days: 0, above_tolerance_days: 0, insufficient_data_days: 28,
      days: days.slice(0, 28).map(d => ({ ...d, date: d.date.replace('-01-', '-02-'), status: 'insufficient_data', reason_code: 'missing_contract', expected_supply_temperature_c: null })),
    } }
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/offices/office-0?tab=heat-supply&period=2025-01')
  await expect(page.getByRole('heading', { name: 'Не удалось загрузить сверку' })).toBeVisible()
  fail = false
  await page.getByRole('button', { name: 'Повторить' }).click()
  await expect(page.getByRole('heading', { name: '1 января' })).toBeVisible()
  await page.getByRole('region', { name: 'Календарь поставки' }).getByRole('button', { name: '4 января, Выше допуска', exact: true }).click()
  const dayDialog = page.getByRole('dialog', { name: '4 января' })
  await expect(dayDialog.getByRole('button', { name: /Назначить проверку инженеру/ })).toBeInViewport()
  await dayDialog.getByRole('button', { name: 'Закрыть' }).click()
  await page.getByRole('combobox', { name: 'Месяц', exact: true }).selectOption('02')
  await expect(page).toHaveURL(/period=2025-02/)
  await expect(page.getByText('На эту дату нет договора на поставку тепла.').first()).toBeVisible()
  await expect(page.getByRole('button', { name: 'Скачать отклонения для претензии' })).toHaveCount(0)
  expect(requests.some(path => path.startsWith('/analysis-periods'))).toBe(false)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.goto('/heat-import')
  await expect(page).toHaveURL(url => url.pathname === '/')
})

test('Администратор видит строку ошибки и конфликт, отправляет исходную ведомость по договору тепла', async ({ page }) => {
  const statement = JSON.parse(await readFile(new URL('../public/examples/temperature-statements.json', import.meta.url), 'utf8'))
  let attempts = 0
  let uploaded: unknown
  const requests = await app(page, 'admin', (path, _url, _method, body) => {
    if (path === '/office-resources') return { json: [{ id: 'el', resource_id: 'electricity' }, { id: 'office-heat', resource_id: 'heat' }] }
    if (path === '/contracts') return { json: [{ id: 'c1', valid_from: '2025-01-01', valid_to: null }] }
    if (path === '/contracts/c1/temperature-statements') {
      attempts++
      uploaded = body
      if (attempts === 1) return { status: 422, json: { detail: [{ loc: ['body', 'rows', 2, 'actual_supply_temperature_c'], type: 'decimal_parsing' }] } }
      if (attempts === 2) return { status: 409, json: { detail: 'Different temperature data is already stored for this key' } }
      return { status: 201, json: { id: 'persisted-id' } }
    }
  })
  await page.goto('/heat-import')
  await chooseOffice(page, 'Отделение', 'rt', '420000', 'Казань 0')
  await page.getByRole('combobox', { name: 'Документ', exact: true }).selectOption('temperature-statements')
  const input = page.getByLabel('Файл CSV или JSON')
  const upload = page.getByRole('button', { name: 'Загрузить в договор' })
  const file = (data: unknown) => ({ name: 'input.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)) })
  await input.setInputFiles(file({ ...statement, rows: [statement.rows[0], statement.rows[0]] }))
  await expect(page.getByRole('alert')).toContainText('Строка 2')
  await expect(upload).toHaveCount(0)
  await input.setInputFiles(file(statement))
  await expect(page.getByRole('heading', { name: 'Предпросмотр' })).toBeVisible()
  await upload.click()
  await expect(page.getByRole('alert')).toContainText('строка 3')
  await upload.click()
  await expect(page.getByRole('alert')).toContainText('Конфликт')
  await upload.click()
  await expect(page.getByText(/Документ принят/)).toContainText('persisted-id')
  expect(uploaded).toEqual(statement)
  expect(requests).toContain('/contracts?office_resource_id=office-heat&limit=200&offset=0')
})

test('Сотрудник загружает оба шаблона CSV для закреплённого отделения', async ({ page }) => {
  const uploaded: Record<string, unknown> = {}
  const requests = await app(page, 'operator', (path, _url, method, body) => {
    if (path === '/office-resources') return { json: [{ id: 'office-heat', resource_id: 'heat' }] }
    if (path === '/contracts') return { json: [{ id: 'c1', valid_from: '2025-01-01', valid_to: null }] }
    if (path.startsWith('/contracts/c1/temperature-') && method === 'POST') {
      uploaded[path.split('/').at(-1)!] = body
      return { status: 201, json: { id: 'persisted-id' } }
    }
  }, 'office-1')
  await page.goto('/heat-import')
  await expect(page.getByText(/Казань 1/)).toBeVisible()
  await expect(page.getByLabel('Поиск отделения')).toHaveCount(0)
  const input = page.getByLabel('Файл CSV или JSON')
  const document = page.getByRole('combobox', { name: 'Документ', exact: true })
  const upload = page.getByRole('button', { name: 'Загрузить в договор' })
  for (const kind of ['temperature-schedules', 'temperature-statements']) {
    await document.selectOption(kind)
    await expect(page.getByRole('link', { name: 'Скачать шаблон CSV' })).toHaveAttribute('href', `/examples/${kind}.csv`)
    const file = await readFile(new URL(`../public/examples/${kind}.csv`, import.meta.url), 'utf8')
    const load = (text: string) => input.setInputFiles({ name: 'input.csv', mimeType: 'text/csv', buffer: Buffer.from(text) })
    if (kind === 'temperature-statements') {
      await load(file.replace('2025-01-02;-7;67', '2025-01-02;-7;нет'))
      await expect(page.getByRole('alert')).toContainText('Строка CSV 3')
      await expect(upload).toHaveCount(0)
      await load(file.replace('Демонстрационная ведомость за январь', '"Январь; ведомость ""7"""').replace('2025-01-01;-7;64', '01.01.2025;-7,5;64'))
    } else {
      await load(file.replaceAll(';', ','))
    }
    await expect(page.getByRole('heading', { name: 'Предпросмотр' })).toBeVisible()
    await upload.click()
    await expect(page.getByText(/Документ принят/)).toContainText('persisted-id')
  }
  expect(uploaded['temperature-schedules']).toMatchObject({ tolerance_c: '3', points: [
    { outdoor_temperature_c: '-20', expected_supply_temperature_c: '83' },
    { outdoor_temperature_c: '-10', expected_supply_temperature_c: '73' },
    { outdoor_temperature_c: '0', expected_supply_temperature_c: '63' },
    { outdoor_temperature_c: '5', expected_supply_temperature_c: '58' },
  ] })
  const statement = JSON.parse(await readFile(new URL('../public/examples/temperature-statements.json', import.meta.url), 'utf8'))
  statement.document_ref = 'Январь; ведомость "7"'
  statement.rows[0].outdoor_temperature_c = '-7.5'
  expect(uploaded['temperature-statements']).toEqual(statement)
  expect(requests).toContain('/office-resources?office_id=office-1&limit=200&offset=0')
})

for (const role of ['network_manager', 'regional_manager'] as const) {
  test('Пакетная сводка поставщиков, область и переход к измерению — ' + role, async ({ page }) => {
    let fail = true
    const calls = await app(page, role, (path, url) => {
      if (path === '/heat-supply-overview') {
        expect(url.searchParams.get('month')).toBe('2025-01-01')
        const region = url.searchParams.get('region_id')
        if (role === 'regional_manager') expect(region).toBe('rt')
        const counts = { checked_days: 3, insufficient_data_days: 28, below_tolerance_days: 1, above_tolerance_days: 1 }
        const regions = [{ id: 'rt', name: 'Татарстан республика', offices: 2, flagged: 1, incomplete: 2, checked: 1 }]
        if (region && fail) return { status: 503, json: {} }
        return { json: { regions, offices: region ? [
          { id: 'office-0', name: 'Казань 0', address: 'ул. Мира, 0', postal_code: '420000', ...counts },
          { id: 'office-1', name: 'Казань 1', address: 'ул. Мира, 1', postal_code: '420001',
            checked_days: 0, insufficient_data_days: 31, below_tolerance_days: 0, above_tolerance_days: 0 },
        ] : [] } }
      }
      if (path.endsWith('/heat-supply')) return { json: report }
    })
    await page.goto('/suppliers?period=2025-01' + (role === 'regional_manager' ? '&region=msk' : ''))
    if (role === 'network_manager') {
      await expect(page.getByRole('row', { name: /Татарстан республика/ })).toContainText('1 из 2')
      await page.getByRole('link', { name: 'Татарстан республика' }).click()
    }
    await expect(page.getByText('Не удалось загрузить сводку')).toBeVisible()
    fail = false
    await page.getByRole('button', { name: 'Повторить загрузку' }).click()
    await expect(page.getByText('Недостаточно данных')).toBeVisible()
    expect(calls.some(path => path.includes('/heat-supply?'))).toBe(false)
    await page.getByLabel('Результат сверки').selectOption('flagged')
    await page.getByLabel('Поиск отделения').fill('420000')
    await page.locator('.supply-list a').click()
    await expect(page.getByRole('heading', { name: '1 января' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Хлебные крошки' })).toContainText('Контроль поставщиков')
  })
}
