import { expect, test } from '@playwright/test'
import { app, chooseOffice } from './fixtures'

test('На главной есть прогнозная экономия и покрытие расчёта', async ({ page }) => {
  await app(page, 'network_manager', path => path === '/monitoring' ? { json: {
    regions: [
      { id: 'rt', offices: 2, assessed: 2, deviations: 1, charge: '56000', billed: 1,
        potential: '9000.00', positive_deviation: '3', potential_offices: 1 },
      { id: 'msk', offices: 1, assessed: 1, deviations: 1, charge: null, billed: 0,
        potential: null, positive_deviation: '2', potential_offices: 0 },
    ], offices: [],
  } } : undefined)
  await page.goto('/?resource=heat&period=2025-02')
  const metric = page.locator('.metric').filter({ hasText: 'Потенциальная экономия' })
  await expect(metric).toContainText(/9\s000 ₽/)
  await expect(metric).toContainText('Оценка в рублях для 1 из 3 отделений')
  const help = metric.getByRole('button', { name: 'Справка: Потенциальная экономия' })
  await help.hover()
  await expect(page.getByRole('tooltip')).toContainText('Сверх прогноза за месяц: 5 Гкал')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('tooltip')).toHaveCount(0)
  await help.focus()
  await expect(help).toHaveAccessibleDescription(/Возможное снижение платежа/)
})

test('Карта раскрывает плотные группы, открывает совпадающие точки и сохраняет период', async ({ page }) => {
  await app(page, 'network_manager')
  await page.goto('/?period=2025-09&resource=electricity')
  await page.getByRole('link', { name: /Татарстан республика/ }).last().click()
  await expect(page.locator('.live-region-map .geo-region')).toBeVisible()
  const cluster = page.getByRole('button', { name: 'Отделения в группе: 3' })
  await expect(cluster).toBeVisible()
  const map = page.locator('.live-region-map .geographic-map')
  const level = Number(await map.getAttribute('data-zoom'))
  const before = (await cluster.boundingBox())!
  await cluster.hover()
  await page.mouse.wheel(0, -120)
  await expect(map).toHaveAttribute('data-zoom', String(level + 0.75))
  const after = (await cluster.boundingBox())!
  expect(Math.abs(after.x - before.x)).toBeLessThan(2)
  expect(Math.abs(after.y - before.y)).toBeLessThan(2)
  await cluster.press('Enter')
  await expect(page.getByRole('button', { name: 'Отдалить' })).toBeEnabled()
  while (await cluster.count()) await cluster.click()
  await page.getByRole('button', { name: 'Отделения в группе: 2' }).press('Enter')
  await page.getByRole('dialog').getByRole('link', { name: 'Казань 1', exact: true }).click()
  await expect(page).toHaveURL(url => url.pathname === '/offices/office-1' && url.searchParams.get('resource') === 'electricity' && url.searchParams.get('period') === '2025-09')
  await expect(page.getByRole('heading', { name: 'Что проверить' })).toBeVisible()
})

test('Регион показывает отделения страницами, поиск находит последнее отделение с клавиатуры', async ({ page }) => {
  await app(page, 'regional_manager')
  await page.goto('/my-region')
  const list = page.getByLabel('Список отделений региона')
  await expect(list.getByRole('link')).toHaveCount(12)
  await page.getByRole('button', { name: 'Далее' }).click()
  await expect(page.locator('.list-pager')).toContainText('13–24')
  await page.getByRole('searchbox', { name: 'Найти отделение в регионе' }).fill('420201')
  const last = list.getByRole('link', { name: 'Казань 201' })
  await last.focus()
  expect(await page.evaluate(() => window.scrollY)).toBe(0)
  await expect(page.locator('.region-map-board')).toBeInViewport()
  await last.press('Enter')
  await expect(page.getByRole('heading', { name: 'Казань 201', exact: true })).toBeVisible()
})

test('Сравнение на телефоне находит отделение со второй страницы, сопоставляет месяцы и отмечает пропуски', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const requests = await app(page, 'network_manager', (path, url) => {
    if (path === '/analysis-periods' && url.searchParams.get('office_id') === 'office-202')
      return { json: [{ resource: 'electricity', start: '2025-07-01', end: '2025-08-01' }] }
  })
  await page.goto('/compare?resource=electricity&period=2025-09')
  await chooseOffice(page, 'Первое отделение', 'rt', '420201', 'Казань 201')
  await chooseOffice(page, 'Второе отделение', 'msk', 'Мира, 202', 'Москва 1')
  expect(requests).toContain('/office-directory?region_id=rt')
  expect(requests.some(r => r.startsWith('/offices?') && !r.includes('region_id='))).toBe(false)
  const chart = page.getByRole('figure', { name: 'Сравнение отделений' })
  await expect(chart.locator('figcaption')).toContainText('Казань 201')
  await expect(chart.locator('figcaption')).toContainText('Москва 1')
  await chart.getByRole('button', { name: /сентябр/ }).click()
  await expect(chart.locator('.chart-readout')).toContainText('Москва 1 Нет данных')
  await chart.getByRole('button', { name: /июль/ }).press('Enter')
  await expect(chart.locator('.chart-readout')).toContainText('Москва 1 0 кВт·ч')
  await expect(page.locator('.comparison-data')).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  const first = page.getByRole('group', { name: 'Первое отделение' })
  await first.getByRole('button', { name: 'Изменить' }).click()
  await first.getByRole('combobox', { name: 'Регион', exact: true }).fill('моск')
  await first.getByRole('option', { name: 'Москва' }).click()
  await expect(first.getByRole('button', { name: /Казань/ })).toHaveCount(0)
  await expect(page.getByRole('figure')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'По месяцам' })).toHaveCount(0)
})

test('На карте страны колесо раскрывает отделения, перетаскивание меняет вид, сброс возвращает регионы', async ({ page }) => {
  await app(page, 'network_manager')
  await page.goto('/')
  const map = page.getByLabel('Регионы России', { exact: true })
  await expect(map).toBeVisible()
  await expect(map.locator('.geo-region').first()).toBeAttached()
  await expect(page.locator('.live-ranking li')).toHaveCount(2)
  const home = Number(await map.getAttribute('data-zoom'))
  const zoomOut = page.getByRole('button', { name: 'Отдалить' })
  await expect(zoomOut).toBeDisabled()
  const box = (await map.boundingBox())!
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  const pane = map.locator('.leaflet-map-pane')
  const start = await pane.getAttribute('style')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 100, y + 5, { steps: 12 })
  await page.mouse.up()
  await expect(pane).not.toHaveAttribute('style', start!)
  await expect(page).toHaveURL(/\/$/)
  await page.getByRole('button', { name: 'Исходный масштаб' }).click()
  await page.mouse.move(x, y)
  await page.mouse.wheel(0, -750)
  await expect(map).toHaveAttribute('data-zoom', String(home + 0.75))
  const zoomIn = page.getByRole('button', { name: 'Приблизить' })
  while (Number(await map.getAttribute('data-zoom')) < 4) await zoomIn.click()
  await expect(map.getByRole('button', { name: /Отделения в группе/ }).first()).toBeAttached()
  await page.getByRole('button', { name: 'Исходный масштаб' }).click()
  await expect(zoomOut).toBeDisabled()
  await expect(map.getByRole('button', { name: /Отделения в группе/ })).toHaveCount(0)
})

test('Тачпад накапливает мелкие движения, быстрая серия ограничена одним шагом', async ({ page }) => {
  await app(page, 'network_manager')
  await page.goto('/')
  const map = page.getByLabel('Регионы России', { exact: true })
  await expect(map.locator('.geo-region').first()).toBeAttached()
  const home = Number(await map.getAttribute('data-zoom'))
  await page.clock.install()
  async function scroll(deltas: number[], mode = 0) {
    await map.evaluate((element, { deltas, mode }) => {
      const rect = element.getBoundingClientRect()
      for (const deltaY of deltas) {
        element.dispatchEvent(new WheelEvent('wheel', {
          deltaY, deltaMode: mode, clientX: rect.x + rect.width / 2, clientY: rect.y + rect.height / 2,
          bubbles: true, cancelable: true,
        }))
      }
    }, { deltas, mode })
  }
  await scroll([-22, -22, 8, -22])
  await expect(map).toHaveAttribute('data-zoom', String(home))
  await scroll([-22, -22, -650, -650])
  await expect(map).toHaveAttribute('data-zoom', String(home + 0.75))
  await page.clock.fastForward(500)
  await scroll([3], 1)
  await expect(map).toHaveAttribute('data-zoom', String(home))
})

test('Видимые тайлы ограничены контуром России, включая Калининград и восточную Чукотку', async ({ page }) => {
  await app(page, 'network_manager')
  await page.route('https://tile.openstreetmap.org/**', route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="256" height="256" fill="lime"/></svg>',
  }))
  await page.goto('/')
  const map = page.getByLabel('Регионы России', { exact: true })
  await expect(map.locator('.leaflet-tile-loaded').first()).toBeAttached()
  await expect(map.locator('clipPath use')).toBeAttached()
  // Hit-test the actual tiles at known coordinates, through their browser-applied clip.
  await page.addStyleTag({ content: '.leaflet-tile { pointer-events: auto !important; }' })
  const locations = [
    { name: 'Екатеринбург', lat: 56.84, lon: 60.60, visible: true },
    { name: 'Калининград', lat: 54.71, lon: 20.51, visible: true },
    { name: 'Чукотка', lat: 66.5, lon: -177, visible: true },
    { name: 'Астана', lat: 51.17, lon: 71.43, visible: false },
    { name: 'Улан-Батор', lat: 47.92, lon: 106.92, visible: false },
  ]
  for (const { name, lat, lon, visible } of locations) {
    const tileVisible = await map.evaluate((element, { lat, lon }) => {
      for (const tile of element.querySelectorAll<HTMLImageElement>('img.leaflet-tile')) {
        const [z, x, y] = new URL(tile.src).pathname.slice(1, -4).split('/').map(Number)
        const latitude = lat * Math.PI / 180
        const dx = (lon + 180) / 360 * 2 ** z - x
        const dy = (1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2 * 2 ** z - y
        if (dx < 0 || dx >= 1 || dy < 0 || dy >= 1) continue
        const rect = tile.getBoundingClientRect()
        const hits = document.elementsFromPoint(rect.x + rect.width * dx, rect.y + rect.height * dy)
        if (hits.includes(element)) return hits.includes(tile)
      }
      throw new Error('Координаты за пределами обзора')
    }, { lat, lon })
    expect(tileVisible, name).toBe(visible)
  }
})

test('Руководитель региона видит собственную область в обоих полях сравнения', async ({ page }) => {
  await app(page, 'regional_manager')
  await page.goto('/compare')
  for (const label of ['Первое отделение', 'Второе отделение']) {
    const field = page.getByRole('group', { name: label }).getByRole('combobox')
    await expect(field).toBeDisabled()
    await expect(field).toHaveValue('rt')
    await expect(field.locator('option[value="msk"]')).toHaveCount(0)
  }
})

test('В низком окне карта делит экран со списком, разворачивается и сохраняет выбор периода', async ({ page }) => {
  await page.setViewportSize({ width: 1260, height: 580 })
  await app(page, 'network_manager', path => path === '/monitoring' ? { json: {
    regions: [{ id: 'rt', offices: 202, assessed: 2, deviations: 1, billed: 0, charge: null, potential: '9000' }],
    offices: [],
  } } : undefined)
  await page.goto('/?resource=water&period=2025-02')
  const map = page.getByLabel('Регионы России', { exact: true })
  await expect(map.locator('.geo-region').first()).toBeAttached()
  const bounds = (await map.boundingBox())!
  expect(bounds.height).toBeGreaterThan(330)
  const list = page.locator('.region-ranking')
  const listWidth = (await list.boundingBox())!.width
  expect(listWidth).toBeLessThanOrEqual(435)
  expect(bounds.width).toBeGreaterThan(listWidth * 1.8)
  await page.getByRole('button', { name: 'Развернуть карту' }).click()
  await expect(page.locator('.map-panel:fullscreen')).toBeVisible()
  await page.getByRole('button', { name: 'Свернуть карту' }).click()
  await expect(page.locator('.map-panel:fullscreen')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Развернуть карту' })).toBeVisible()
  const search = list.getByRole('searchbox', { name: 'Найти регион' })
  await search.fill('неизвестный регион')
  await expect(list.getByRole('status')).toHaveText('Регион не найден.')
  await search.fill('моск')
  const row = list.getByRole('link', { name: /Москва/ })
  await expect(row).toContainText('Нет оценки')
  await row.focus()
  await expect(map.locator('.geo-highlighted')).toHaveCount(1)
  await row.press('Enter')
  await expect(page).toHaveURL(url => url.pathname === '/regions/msk' && url.searchParams.get('resource') === 'water' && url.searchParams.get('period') === '2025-02')
})

test('Один контур с двумя записями реестра позволяет выбрать нужный регион', async ({ page }) => {
  await app(page, 'network_manager', path => path === '/regions' ? { json: [
    { id: 'rt', name: 'Татарстан республика' }, { id: 'rt-2', name: 'Республика Татарстан' },
  ] } : undefined)
  await page.goto('/?resource=electricity&period=2025-09')
  await page.locator('.live-ranking a').first().focus()
  const shape = page.locator('.geo-highlighted')
  await expect(shape).toHaveCount(1)
  await shape.dispatchEvent('click')
  const dialog = page.getByRole('dialog', { name: 'Регион в реестре' })
  await expect(dialog.getByRole('link')).toHaveCount(2)
  await dialog.getByRole('link', { name: 'Республика Татарстан' }).click()
  await expect(page).toHaveURL(url => url.pathname === '/regions/rt-2' && url.searchParams.get('period') === '2025-09')
})
