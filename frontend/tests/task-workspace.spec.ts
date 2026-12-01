import { expect, test } from '@playwright/test'
import { app } from './fixtures'

test('Срок поручения и местное время выезда попадают в один день, документ из архива сохраняется с ответом', async ({ page }) => {
  const title = 'Сверить ведомость за июнь'
  const order = { id: 'check', title, instruction: 'Проверить показания.', due_on: '2026-07-01', status: 'assigned',
    can_reply: true, can_remind: false, can_delegate: false, region_id: 'rt', office_id: 'office-0', office_name: 'Казань 0',
    issuer_name: 'Руководитель региона', assignee_name: 'Руководитель отделения', requires_document: true, reply: '', completed_at: '' }
  const task = { id: 'visit', title: 'Вечерний выезд', timezone: 'Asia/Yekaterinburg', due_at: '2026-06-30T21:15:00Z',
    kind: 'inspection', office_name: 'Казань 0', address: 'Мира, 1', result: null }
  const document = { id: 'doc', title: 'Сверка за июнь', author: 'Руководитель', office_name: 'Казань 0', created_at: '2026-07-01T10:00:00Z' }
  let attached: string[] = []
  await app(page, 'office_manager', (path, url, method, body) => {
    if (path === '/management-orders') return { json: [order] }
    if (path === '/work-tasks') return { json: url.searchParams.has('order_id') ? [] : [task] }
    if (path === '/management-orders/check/documents') return { json: attached.length ? [document] : [] }
    if (path === '/management-orders/check') {
      if (method === 'PATCH') {
        const response = body as { report_ids: string[]; reply: string }
        attached = response.report_ids
        Object.assign(order, { status: 'completed', can_reply: false, reply: response.reply, completed_at: '2026-07-01T11:00:00Z' })
      }
      return { json: order }
    }
    if (path === '/reports') {
      expect(url.searchParams.get('office_id')).toBe('office-0')
      expect(url.searchParams.get('region_id')).toBe('rt')
      return { json: [document] }
    }
  })
  await page.goto('/calendar')
  await expect(page).toHaveURL(/\/tasks\/calendar$/)
  const menu = page.getByRole('navigation', { name: 'Разделы приложения' })
  await expect(menu.getByRole('link', { name: 'Задачи' })).toHaveAttribute('aria-current', 'page')
  await expect(menu.getByRole('link', { name: /Работы|Поручения|Отчёты/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '01.07.2026, задач: 2' })).toBeVisible()
  await expect(page.getByText('02:15 ·', { exact: false })).toBeVisible()
  await page.getByRole('button', { name: title }).click()
  const card = page.getByRole('dialog', { name: title })
  await card.getByLabel('Ответ по поручению').fill('Сверка приложена.')
  await card.getByRole('button', { name: 'Завершить с ответом' }).click()
  await expect(card.getByRole('alert')).toContainText('Выберите его в архиве')
  await card.getByRole('button', { name: 'Приложить из архива' }).click()
  const picker = page.getByRole('dialog', { name: 'Приложить документ' })
  await picker.press('Escape')
  await expect(card.getByLabel('Ответ по поручению')).toHaveValue('Сверка приложена.')
  await card.getByRole('button', { name: 'Приложить из архива' }).click()
  await picker.getByRole('button', { name: /Сверка за июнь/ }).click()
  await card.getByRole('button', { name: 'Завершить с ответом' }).click()
  await expect(card.getByRole('heading', { name: 'Ответ исполнителя' })).toBeVisible()
  await expect(card.getByRole('button', { name: 'Сверка за июнь' })).toBeVisible()
  expect(attached).toEqual(['doc'])
  await page.reload()
  await expect(card).toContainText('Сверка приложена.')
  await expect(card.getByRole('button', { name: 'Сверка за июнь' })).toBeVisible()
})

test('Из пустого архива можно создать отчёт и отправить его без комментария', async ({ page }) => {
  const title = 'Сверка начислений'
  const order = { id: 'check', title, instruction: 'Проверить ведомость.', due_on: '2026-12-01', status: 'assigned',
    can_reply: true, requires_document: false, office_id: 'office-0', region_id: 'rt', office_name: 'Казань 0', reply: null }
  const doc = { id: 'report', title: 'Отчёт за сентябрь', office_name: 'Казань 0', created_at: '2025-09-30', kind: 'energy' }
  await app(page, 'office_manager', (path, _, method, body) => {
    if (path === '/management-orders') return { json: [order] }
    if (path === '/management-orders/check') {
      if (method === 'PATCH') {
        expect(body).toEqual({ action: 'complete', reply: null, report_ids: [doc.id] })
        Object.assign(order, { status: 'completed', can_reply: false, reply: 'Результат приведён в приложенных документах.' })
      }
      return { json: order }
    }
    if (path === '/management-orders/check/documents') return { json: order.can_reply ? [] : [doc] }
    if (path === '/offices/office-0/reports' && method === 'POST') {
      expect(body).toEqual({ month: '2025-09-01', kind: 'energy', resource: 'electricity' })
      return { json: doc }
    }
  })
  await page.goto('/tasks?order=check')
  const card = page.getByRole('dialog', { name: title })
  await card.getByRole('button', { name: 'Приложить из архива' }).click()
  await page.getByRole('button', { name: 'Создать отчёт по отделению' }).click()
  const create = page.getByRole('dialog', { name: 'Создать отчёт', exact: true })
  await expect(create.getByLabel('Отчётный месяц')).toHaveValue('2025-09')
  await create.getByRole('button', { name: 'Сформировать и приложить' }).click()
  await expect(card.getByRole('status')).toContainText('Документ добавлен')
  await card.getByRole('button', { name: 'Завершить с ответом' }).click()
  await expect(card.getByRole('status')).toContainText('Ответ отправлен')
  await page.reload()
  await expect(card.getByRole('button', { name: doc.title })).toBeVisible()
})
