import { expect, test, type Page } from '@playwright/test'
import { app } from './fixtures'

test('Сеть выдаёт поручение, регион поручает отделению, ответ виден по цепочке', async ({ browser }) => {
  type Role = 'network_manager' | 'regional_manager' | 'office_manager'
  type Assignment = { id: string; title: string; instruction: string; due_on: string; assignee_id: Role; issuer_id: Role;
    parent_id: string | null; status: string; reply: string | null; reminded_at: string | null; completed_at: string | null }
  const names = { regional_manager: 'Руководитель региона', office_manager: 'Руководитель отделения', network_manager: 'Руководитель сети' }
  const orders: Assignment[] = []
  async function enter(role: Role) {
    const page = await browser.newPage()
    await app(page, role, (path, params, method, body) => {
      const rowView = (row: Assignment) => ({
        ...row, assignee_name: names[row.assignee_id], issuer_name: names[row.issuer_id],
        region_id: 'rt', region_name: 'Татарстан', office_id: row.assignee_id === 'office_manager' ? 'office-0' : null,
        office_name: row.assignee_id === 'office_manager' ? 'Казань 0' : null,
        can_reply: row.assignee_id === role && row.status !== 'completed', can_delegate: row.assignee_id === role && role === 'regional_manager' && row.status !== 'completed',
        can_remind: row.issuer_id === role && row.status !== 'completed',
      })
      if (path === '/regions') return { json: [
        { id: 'national-rt', name: 'ТАТАРСТАН РЕСПУБЛИКА' }, { id: 'rt', name: 'Татарстан республика' },
        { id: 'empty', name: 'Москва' },
      ] }
      if (path === '/management-recipients') {
        const ids = params.searchParams.get('region_id') !== 'rt' ? [] : role === 'network_manager' ? ['regional_manager', 'office_manager'] : ['office_manager']
        return { json: ids.map(id => ({ id, name: names[id as Role], role: id, office_name: id === 'office_manager' ? 'Казань 0' : null })) }
      }
      if (path === '/management-orders' && method === 'POST') {
        const row = { ...(body as Assignment), id: String(orders.length + 1), status: 'assigned', issuer_id: role, reply: null, reminded_at: null, completed_at: null }
        orders.push(row)
        return { status: 201, json: rowView(row) }
      }
      if (path === '/management-orders') return { json: orders.filter(row =>
        (role !== 'office_manager' || row.assignee_id === role) &&
        (!params.searchParams.has('parent_id') || row.parent_id === params.searchParams.get('parent_id'))).map(rowView) }
      if (path.endsWith('/documents')) return { json: [] }
      if (path.startsWith('/management-orders/')) {
        const row = orders.find(item => item.id === path.split('/').pop())!
        if (method === 'PATCH') {
          const action = body as { action: string; reply?: string }
          if (action.action === 'remind') row.reminded_at = new Date().toISOString()
          if (action.action === 'complete') { row.status = 'completed'; row.reply = action.reply!; row.completed_at = new Date().toISOString() }
          if (action.action === 'start') row.status = 'in_progress'
        }
        return { json: rowView(row) }
      }
    })
    await page.goto('/instructions')
    return page
  }
  async function send(page: Page, recipient: Role, title: string) {
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('radio', { name: new RegExp(names[recipient]) })).toBeChecked()
    await dialog.getByLabel('Тема').fill(title)
    await dialog.getByLabel('Что сделать').fill('Сверить итог с ведомостью.')
    await dialog.getByLabel('Срок исполнения').fill('2026-12-03')
    await dialog.getByRole('button', { name: 'Выдать поручение' }).click()
    await expect(page.getByRole('dialog', { name: title })).toBeVisible()
  }
  const chief = await enter('network_manager')
  await chief.getByRole('button', { name: 'Новое поручение' }).click()
  const region = chief.getByRole('combobox', { name: 'Регион', exact: true })
  await region.fill('татар')
  await expect(chief.getByRole('listbox', { name: 'Регионы' }).getByRole('option')).toHaveCount(1)
  await region.press('ArrowDown')
  await region.press('Enter')
  await chief.getByRole('button', { name: 'Руководителю отделения' }).click()
  await expect(chief.getByRole('radio', { name: /Казань 0/ })).toBeChecked()
  await chief.getByRole('button', { name: 'Руководителю региона' }).click()
  await send(chief, 'regional_manager', 'Сверка по региону')
  await chief.getByRole('button', { name: 'Напомнить' }).click()
  await expect(chief.getByRole('dialog')).toContainText('Последнее напоминание')
  const regional = await enter('regional_manager')
  await regional.getByRole('button', { name: 'Сверка по региону' }).click()
  await regional.getByRole('button', { name: 'Взять в работу' }).click()
  await expect(regional.getByRole('dialog')).toContainText('В работе')
  await regional.getByRole('button', { name: 'Поручить отделению' }).click()
  await send(regional, 'office_manager', 'Сверка по отделению')
  const office = await enter('office_manager')
  await office.getByRole('button', { name: 'Сверка по отделению' }).click()
  await expect(office.getByRole('link', { name: 'Открыть отделение' })).toHaveAttribute('href', '/offices/office-0')
  await office.getByRole('button', { name: 'Завершить с ответом' }).click()
  await expect(office.getByRole('alert')).toContainText('Напишите ответ')
  await office.getByLabel('Ответ по поручению').fill('Ведомость сверена.')
  await office.getByRole('button', { name: 'Завершить с ответом' }).click()
  await expect(office.getByRole('dialog')).toContainText('Ведомость сверена.')
  await chief.reload()
  await chief.getByRole('button', { name: /Сверка по отделению · Казань/ }).click()
  await expect(chief.getByRole('dialog')).toContainText('Ведомость сверена.')
  await expect(chief.getByRole('button', { name: 'Напомнить' })).toHaveCount(0)
  await Promise.all([chief, regional, office].map(p => p.close()))
})

test('Сеть находит отделение по индексу и очищает адресата при смене региона', async ({ page }) => {
  await app(page, 'network_manager', (path, url) => {
    if (path === '/management-orders') return { json: [] }
    if (path === '/management-recipients') return { json: url.searchParams.get('region_id') === 'rt'
      ? ['420001', '420002'].map(code => ({ id: code, name: 'Руководитель', office_name: 'Казань ' + code, postal_code: code, role: 'office_manager' })) : [] }
  })
  await page.goto('/instructions')
  await page.getByRole('button', { name: 'Новое поручение' }).click()
  const form = page.getByRole('dialog')
  const region = form.getByRole('combobox', { name: 'Регион' })
  await region.fill('татар')
  await region.press('Enter')
  await form.getByRole('button', { name: 'Руководителю отделения' }).click()
  await form.getByLabel('Поиск по отделению').fill('420002')
  await form.getByRole('radio', { name: /420002/ }).check()
  const send = form.getByRole('button', { name: 'Выдать поручение' })
  await expect(send).toBeEnabled()
  await region.fill('моск')
  await region.press('Enter')
  await expect(form.getByRole('status')).toContainText('нет учётных записей')
  await expect(form.getByRole('radio')).toHaveCount(0)
  await expect(send).toBeDisabled()
})
