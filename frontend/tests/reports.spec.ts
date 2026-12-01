import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { app } from './fixtures'

const sheet = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="840"><text y="20">Страница</text></svg>'

const entry = { id: 'report-1', title: 'Расход и начисления · 09.2025', kind: 'energy',
  office_name: 'Казань 0', author: 'Руководитель', created_at: '2025-10-01T10:00:00Z' }

test('Из карточки отделения можно сформировать отчёт, открыть PDF и скачать его', async ({ page }) => {
  let payload: unknown
  await app(page, 'office_manager', (path, _, method, body) => {
    if (path === '/offices/office-0/reports' && method === 'POST') { payload = body; return { json: entry } }
    if (path === '/reports') return { json: [entry] }
    if (path.endsWith('/preview')) return { json: [sheet, sheet] }
  })
  await page.route('**/api/v1/reports/report-1/pdf', route => {
    expect(route.request().headers().authorization).toBe('Bearer local-test')
    return route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.7\n%%EOF' })
  })
  await page.goto('/my-office?resource=electricity&period=2025-09')
  await page.getByRole('button', { name: 'Сформировать отчёт' }).click()
  expect(payload).toEqual({ kind: 'energy', month: '2025-09-01', resource: 'electricity' })
  await expect(page).toHaveURL(/tasks\/documents\?document=report-1/)
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('img')).toHaveAccessibleName(/страница 1/)
  await dialog.getByRole('button', { name: 'Далее' }).click()
  await expect(dialog.getByRole('img')).toHaveAccessibleName(/страница 2/)
  await dialog.getByRole('button', { name: 'Крупнее' }).click()
  expect(await dialog.getByLabel('Предпросмотр отчёта').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true)
  await dialog.getByRole('button', { name: 'Целиком' }).click()
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Скачать PDF' }).click()
  expect(await readFile((await (await download).path())!, 'utf8')).toContain('%PDF-')
  await dialog.getByRole('button', { name: 'Закрыть' }).click()
  await page.reload()
  await page.getByRole('button', { name: entry.title }).click()
  await expect(dialog.getByRole('button', { name: 'Скачать PDF' })).toBeVisible()
})

test('Архив ищет по всем страницам, фильтрует документы и повторяет ошибку загрузки', async ({ page }) => {
  const calls = await app(page, 'network_manager', (path, url) => {
    if (path !== '/reports') return
    const params = url.searchParams
    if (params.get('q') || params.get('kind') === 'heat') return { json: [] }
    const offset = Number(params.get('offset'))
    return { json: Array.from({ length: offset ? 1 : 13 }, (_, i) =>
      ({ ...entry, id: String(offset + i), title: 'Акт № ' + (offset + i) })) }
  })
  let unavailable = true
  await page.route('**/api/v1/reports/0/preview', route => {
    return unavailable ? route.fulfill({ status: 503, json: {} }) :
      route.fulfill({ json: [sheet] })
  })
  await page.goto('/reports')
  await expect(page.locator('tbody tr')).toHaveCount(12)
  await page.getByRole('button', { name: 'Акт № 0', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('alert')).toBeVisible()
  unavailable = false
  await dialog.getByRole('button', { name: 'Повторить' }).click()
  await expect(dialog.getByRole('button', { name: 'Скачать PDF' })).toBeVisible()
  await dialog.getByRole('button', { name: 'Закрыть' }).click()
  await page.getByRole('button', { name: 'Далее' }).click()
  await expect(page.getByRole('button', { name: 'Акт № 12' })).toBeVisible()
  await page.getByRole('searchbox').fill('101000')
  await expect(page.getByText('По вашему запросу отчётов нет.')).toBeVisible()
  expect(calls.some(p => p.includes('offset=0') && p.includes('q=101000'))).toBe(true)
  await page.getByRole('searchbox').fill('')
  await page.getByLabel('Тип отчёта').selectOption('heat')
  await expect(page.getByText('Отчётов этого типа пока нет.')).toBeVisible()
})
