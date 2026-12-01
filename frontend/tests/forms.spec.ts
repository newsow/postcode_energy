import { expect, test } from '@playwright/test'
import { accounts, app, chooseOffice } from './fixtures'
import type { EmployeeProfile } from '../src/backend'

test('Доступы совмещают фильтры, сбрасывают выбор и сохраняют область отделения', async ({ page }) => {
  let saved
  await app(page, 'admin', (path, _, method, body) => {
    if (method === 'PATCH' && path === '/accounts/u') { saved = body; return { json: accounts[0] } }
  })
  await page.goto('/access')
  await page.getByLabel('Область доступа').selectOption({ label: 'Татарстан республика' })
  await page.getByRole('combobox', { name: 'Роль', exact: true }).selectOption('operator')
  await page.getByLabel('Поиск пользователей').fill('wrong')
  await expect(page.getByText('Пользователи не найдены')).toBeVisible()
  await page.getByRole('button', { name: 'Сбросить' }).click()
  await expect(page.locator('tbody tr')).toHaveCount(2)
  await page.getByLabel('Область доступа').selectOption({ label: 'Казань 1' })
  await page.getByRole('button', { name: 'Изменить доступ' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Роль').selectOption('office_manager')
  await dialog.getByRole('button', { name: 'Изменить', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  await chooseOffice(page, 'Отделение', 'msk', '420202', 'Москва 1')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(dialog).toHaveCount(0)
  expect(saved).toEqual({ role: 'office_manager', office_id: 'office-202', region_id: null })
})

for (const [role, path] of [['admin', '/settings'], ['regional_manager', '/offices']] as const) {
  test('Поиск по адресу и типу в реестре ' + role, async ({ page }) => {
    await app(page, role)
    await page.goto(path)
    if (role === 'admin') {
      await page.getByRole('combobox', { name: 'Регион', exact: true }).fill('татар')
      await page.getByRole('option', { name: 'Татарстан республика' }).click()
    }
    else await expect(page.getByRole('combobox', { name: 'Регион', exact: true })).toHaveCount(0)
    await page.getByLabel('Тип отделения').selectOption('village')
    await page.getByLabel('Поиск отделения').fill('420201')
    await expect(page.locator('tbody tr')).toHaveCount(1)
    await expect(page.locator('tbody')).toContainText('Казань 201')
    await page.getByLabel('Тип отделения').selectOption('city')
    await expect(page.getByText('Отделения не найдены')).toBeVisible()
    await page.getByRole('button', { name: 'Сбросить' }).click()
    await page.getByLabel('Поиск отделения').fill('ул. Мира, 201')
    if (role === 'admin') await page.getByRole('button', { name: 'Настроить карточку' }).click()
    else await page.getByRole('link', { name: 'Казань 201' }).click()
    await expect(page.getByRole('heading', { name: 'Казань 201', exact: true })).toBeVisible()
  })
}

test('Инженер сохраняет исход и следующее действие, старый текстовый отчёт читается', async ({ page }) => {
  let saved = ''
  let details: unknown
  const task = { id: '1', kind: 'inspection', title: 'Проверить прибор', timezone: 'Europe/Moscow', due_at: '2026-11-28T10:00:00Z',
    office_name: 'Казань 1', address: 'ул. Мира, 1', reason: 'Нет показаний', instructions: 'Осмотреть прибор' }
  await app(page, 'engineer', (path, _, method, body) => {
    if (path === '/work-tasks') return { json: [{ ...task, result: saved || null }, { ...task, id: '2', title: 'Выезд за пломбой', result: 'Пломбу установили.' }] }
    if (method === 'PATCH' && path === '/work-tasks/1') { ({ result: saved, details } = body as { result: string; details: unknown }); return { json: { report_id: 'doc-1' } } }
  })
  await page.goto('/calendar')
  await page.getByRole('button', { name: 'Проверить прибор' }).click()
  await page.getByLabel('Исход выезда').selectOption('Устранить не удалось')
  await page.getByLabel('Комментарий').fill('Нужна бригада.')
  await page.getByLabel('Следующее действие').fill('Заменить счётчик')
  await page.getByText('Расходы и экономия по документам').click()
  await page.getByLabel('Расходы, ₽').fill('0')
  await page.getByRole('button', { name: 'Сохранить результат' }).click()
  await expect(page.getByRole('alert')).toContainText('Укажите документ')
  expect(saved).toBe('')
  await page.getByLabel('Основание суммы').fill('Акт № 23')
  await page.getByRole('button', { name: 'Сохранить результат' }).click()
  await expect(page.getByText('Устранить не удалось', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Открыть акт' })).toHaveAttribute('href', /document=doc-1/)
  expect(details).toMatchObject({ expense_rub: '0', document: 'Акт № 23', confirmed_savings_rub: null })
  expect(saved).toBe('Исход выезда: Устранить не удалось\nНужна бригада.\nСледующее действие: Заменить счётчик')
  await page.getByRole('button', { name: 'Выезд за пломбой' }).click()
  await expect(page.getByText('Пломбу установили.')).toBeVisible()
})

test('Оператор завершает контрольный замер в календаре', async ({ page }) => {
  let saved = ''
  const task = { id: '1', kind: 'meter_check', title: 'Снять контрольные показания', timezone: 'Europe/Moscow',
    due_at: new Date().toISOString(), office_name: 'Казань 1', address: 'ул. Мира, 1',
    reason: 'Расход выше прогноза', instructions: 'Снять два показания при закрытых кранах.' }
  await app(page, 'operator', (path, _, method, body) => {
    if (path === '/work-tasks') return { json: [{ ...task, result: saved || null }] }
    if (method === 'PATCH' && path === '/work-tasks/1') {
      saved = (body as { result: string }).result
      return { json: {} }
    }
  })
  await page.goto('/calendar')
  await page.getByRole('button', { name: task.title }).click()
  await expect(page.getByText(task.instructions)).toBeVisible()
  await page.getByLabel('Итог проверки').selectOption('Проблема не подтвердилась')
  await page.getByLabel('Комментарий').fill('После закрытия кранов расход прекратился.')
  await page.getByRole('button', { name: 'Сохранить результат' }).click()
  await expect(page.getByText('Выполнена', { exact: true })).toBeVisible()
  expect(saved).toContain('После закрытия кранов расход прекратился.')
})

test('Сотруднику можно назначить отделение в конце реестра из 20 001 записи', async ({ page }) => {
  let saved
  const requests = await app(page, 'admin', (path, url, method, body) => {
    if (path === '/accounts' && method === 'POST') { saved = body; return { json: {}, status: 201 } }
    if (path === '/office-directory') {
      expect(url.searchParams.get('region_id')).toBe('rt')
      return { json: Array.from({ length: 20001 }, (_, i) => ({
        id: 'bulk-' + i, name: 'Отделение ' + i, postal_code: String(100000 + i),
        address: 'ул. Почтовая', region_id: 'rt',
      })) }
    }
  })
  await page.goto('/access')
  await page.getByRole('button', { name: 'Добавить пользователя' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Логин').fill('new.operator')
  await dialog.getByLabel('Пароль').fill('local-test-only')
  await chooseOffice(page, 'Отделение', 'rt', '120000', 'Отделение 20000')
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await expect(dialog).toHaveCount(0)
  expect(saved).toMatchObject({ login: 'new.operator', role: 'operator', office_id: 'bulk-20000', region_id: null })
  expect(requests).toContain('/office-directory?region_id=rt')
  expect(requests.some(path => path.startsWith('/offices?'))).toBe(false)
})

test('Администратор заполняет карточку сотрудника, руководитель видит рабочие контакты в паспорте', async ({ page }) => {
  let profile: EmployeeProfile = { full_name: null, email: null, phone: null }
  const context = (path: string, _url: URL, method: string, body: unknown) => {
    if (path === '/accounts/u/profile' && method === 'PATCH') {
      profile = { ...profile, ...(body as typeof profile) }
      return { json: { ...accounts[0], ...profile } }
    }
    const employee = { ...accounts[0], ...profile }
    if (path === '/accounts') return { json: [employee] }
    if (path === '/offices/office-1/employees') return { json: [employee] }
  }
  await app(page, 'admin', context)
  await page.goto('/access')
  await page.getByRole('button', { name: 'test.operator' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('ФИО').fill('Иванова Анна')
  await dialog.getByLabel('Рабочая почта').fill('ivanova@example.org')
  await dialog.getByLabel('Рабочий телефон').fill('+7 495 000-00-01')
  await expect(dialog.getByLabel('Должность')).toHaveCount(0)
  await dialog.getByRole('button', { name: 'Сохранить' }).click()
  await page.getByLabel('Поиск пользователей').fill('Иванова')
  await expect(page.getByRole('button', { name: 'Иванова Анна' })).toBeVisible()
  const manager = await page.context().newPage()
  await app(manager, 'office_manager', context, 'office-1')
  await manager.goto('/offices/office-1?tab=passport')
  await expect(manager.getByRole('heading', { name: 'Сотрудники отделения' })).toBeVisible()
  await expect(manager.locator('.office-employees').getByText('Сотрудник отделения', { exact: true })).toBeVisible()
  await expect(manager.getByRole('link', { name: 'ivanova@example.org' })).toHaveAttribute('href', 'mailto:ivanova@example.org')
  await expect(manager.getByRole('link', { name: '+7 495 000-00-01' })).toHaveAttribute('href', 'tel:+74950000001')
})
