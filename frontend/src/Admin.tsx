import { OfficeEmployees } from './OfficeEmployees'
import { useCallback, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { accountRoles, ApiError, apiMessage, listAll, officeTime, officeUrl, unitLabel, useApiQuery } from './backend'
import type { Account, Api, EmployeeProfile, FieldDefinition, FieldValues, NamedRecord, OfficeDirectoryEntry, OfficeRecord } from './backend'
import { matchesOffice, OfficeFilters, OfficePicker } from './OfficePicker'
import { matchesWords, usePages } from './list-search'
import { resources } from './format'
import { Breadcrumbs, Dialog, Empty, PageTitle, PanelHeading } from './ui'

function AdminForm({ title, onClose, onSave, children, disabled = false, submit = 'Сохранить' }: {
  title: string; onClose: () => void; onSave: (values: FormData) => Promise<unknown>; children: ReactNode; disabled?: boolean; submit?: string
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try { await onSave(new FormData(event.currentTarget)); onClose() }
    catch (problem) { setError(apiMessage(problem)) }
    finally { setBusy(false) }
  }
  return <Dialog title={title} onClose={onClose}><form className="form" onSubmit={save}>
    {children}{error && <p className="form-error" role="alert">{error}</p>}
    <div className="dialog-actions"><button type="button" className="button" onClick={onClose}>Отмена</button>
      <button className="button button-primary" disabled={busy || disabled}>{submit}</button></div>
  </form></Dialog>
}

const post = (api: Api, path: string, payload: Record<string, unknown>, method = 'POST') =>
  api(path, { method, body: JSON.stringify(payload) })

const contactFields = ['full_name', 'job_title', 'email', 'phone'] as const
function ContactFields({ profile }: { profile?: EmployeeProfile }) {
  return <fieldset className="employee-fields"><legend>Данные сотрудника</legend>
    <label>ФИО<input name="full_name" maxLength={200} defaultValue={profile?.full_name ?? ''} /></label>
    <label>Должность<input name="job_title" maxLength={200} defaultValue={profile?.job_title ?? ''} /></label>
    <label>Рабочая почта<input type="email" name="email" maxLength={254} defaultValue={profile?.email ?? ''} /></label>
    <label>Рабочий телефон<input type="tel" name="phone" maxLength={32} placeholder="+7 495 123-45-67" defaultValue={profile?.phone ?? ''} /></label>
  </fieldset>
}

function contactValues(values: FormData, profile?: EmployeeProfile) {
  return Object.fromEntries(contactFields.flatMap(key => {
    const value = String(values.get(key) ?? '').trim() || null
    return value === (profile?.[key] ?? null) ? [] : [[key, value]]
  }))
}

export function AdminAccounts({ api }: { api: Api }) {
  const [editing, setEditing] = useState<Account | 'new' | null>(null)
  const [profile, setProfile] = useState<Account | null>(null)
  const [role, setRole] = useState<Account['role']>('operator')
  const [version, setVersion] = useState(0)
  const [loginFilter, setLoginFilter] = useState('')
  const [roleFilter, setRoleFilter] = useState('')
  const [scopeFilter, setScopeFilter] = useState('')
  const [selectedOffice, setSelectedOffice] = useState<OfficeDirectoryEntry | null>(null)
  const load = useCallback(async (signal: AbortSignal) => {
    void version
    const [accounts, regions] = await Promise.all([listAll<Account>(api, '/accounts', signal), listAll<NamedRecord>(api, '/regions', signal)])
    const ids = [...new Set(accounts.flatMap(account => account.office_id ? [account.office_id] : []))]
    const offices: OfficeRecord[] = []
    for (let offset = 0; offset < ids.length; offset += 12) {
      const batch = ids.slice(offset, offset + 12)
      offices.push(...await Promise.all(batch.map(id => api<OfficeRecord>(officeUrl(id), { signal }))))
    }
    return { accounts, offices, regions }
  }, [api, version])
  const result = useApiQuery(load)
  const { accounts = [], offices = [], regions = [] } = result?.data ?? {}
  const scopedOffice = new Map(offices.map(office => [office.id, office]))
  const regionNames = new Map(regions.map(region => [region.id, region.name]))
  const needle = loginFilter.trim().toLocaleLowerCase('ru')
  const visible = accounts.filter(account => {
    const office = scopedOffice.get(account.office_id ?? '')
    const scopes = [account.office_id && 'office/' + account.office_id,
      (office?.region_id || account.region_id) && 'region/' + (office?.region_id || account.region_id),
      !account.office_id && !account.region_id && 'system']
    return (!roleFilter || roleFilter === account.role) && (!scopeFilter || scopes.includes(scopeFilter))
      && matchesWords(needle, account.login, account.full_name, account.job_title, account.email, account.phone, accountRoles[account.role], office?.name, office?.postal_code, office?.address, regionNames.get(office?.region_id ?? account.region_id ?? ''))
  })
  const page = usePages(visible, [loginFilter, roleFilter, scopeFilter])
  const officeRole = role === 'operator' || role === 'office_manager'
  const regionRole = role === 'regional_manager' || role === 'engineer'
  const existing = editing !== 'new' && editing ? editing : undefined

  async function save(values: FormData) {
    if (officeRole && !selectedOffice) return
    const scope = { role, office_id: officeRole ? selectedOffice?.id : null, region_id: regionRole ? values.get('region_id') : null }
    if (existing) await post(api, '/accounts/' + existing.id, scope, 'PATCH')
    else await post(api, '/accounts', { ...scope, ...contactValues(values), login: values.get('login'), password: values.get('password') })
    setVersion((value) => value + 1)
  }

  return <>
    <PageTitle title="Доступы">
      <button className="button button-primary" onClick={() => { setSelectedOffice(null); setRole('operator'); setEditing('new') }}>Добавить пользователя</button>
    </PageTitle>
    <section className="panel"><PanelHeading title="Пользователи" end={<span className="panel-context">{visible.length} из {accounts.length}</span>} />
      <div className="directory-filters office-filters">
        <label className="field-control">Поиск пользователей<input placeholder="ФИО, логин, телефон или отделение" type="search" value={loginFilter} onChange={e => setLoginFilter(e.target.value)} /></label>
        <label className="field-control">Роль<select value={roleFilter} onChange={e => setRoleFilter(e.target.value)}><option value="">Все роли</option>
          {Object.entries(accountRoles).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></label>
        <label className="field-control">Область доступа<select value={scopeFilter} onChange={e => setScopeFilter(e.target.value)}><option value="">Все области</option>
          <option value="system">Вся система</option>
          <optgroup label="Регионы">{regions.map(row => <option key={row.id} value={'region/' + row.id}>{row.name}</option>)}</optgroup>
          <optgroup label="Отделения">{offices.map(row => <option key={row.id} value={'office/' + row.id}>{row.name}</option>)}</optgroup></select></label>
        {(loginFilter || roleFilter || scopeFilter) && <button className="button" onClick={() => { setLoginFilter(''); setRoleFilter(''); setScopeFilter('') }}>Сбросить</button>}
      </div>
      {!result ? <p className="panel-foot" role="status">Загружаем пользователей…</p> : result.error ? <p className="panel-foot" role="alert">{apiMessage(result.error)}</p>
        : !visible.length ? <p className="panel-foot" role="status">Пользователи не найдены</p> : <div className="table-scroll"><table className="data-table"><thead><tr><th>Сотрудник</th><th>Роль</th><th>Доступ</th><th>Действие</th></tr></thead>
          <tbody>{page.rows.map((account) => <tr key={account.id}><td><button className="calendar-task-link" onClick={() => setProfile(account)}>{account.full_name ?? account.login}</button>
              {account.full_name && <small className="table-address">{account.login}</small>}</td><td>{accountRoles[account.role]}
              {account.job_title && <small className="table-address">{account.job_title}</small>}</td>
            <td>{scopedOffice.get(account.office_id ?? '')?.name ?? regionNames.get(account.region_id ?? '') ?? (account.office_id || account.region_id ? 'Нет записи в реестре' : 'Вся система')}</td><td><button className="button" onClick={() => { setSelectedOffice(scopedOffice.get(account.office_id ?? '') ?? null); setRole(account.role); setEditing(account) }}>Изменить доступ</button></td></tr>)}</tbody></table></div>}
      {page.controls}
    </section>
    {profile && <AdminForm title={'Карточка сотрудника · ' + profile.login} onClose={() => setProfile(null)} onSave={async values => {
      const changes = contactValues(values, profile)
      if (Object.keys(changes).length) {
        await post(api, '/accounts/' + encodeURIComponent(profile.id) + '/profile', changes, 'PATCH')
        setVersion(v => v + 1)
      }
    }}><ContactFields profile={profile} /></AdminForm>}
    {editing && <AdminForm title={existing ? `Доступ · ${existing.login}` : 'Новый пользователь'} onClose={() => setEditing(null)} onSave={save} disabled={officeRole && !selectedOffice}>
      {!existing && <><label>Логин<input name="login" maxLength={80} required /></label><label>Пароль<input name="password" type="password" minLength={12} maxLength={256} autoComplete="new-password" required /></label></>}
      {!existing && <ContactFields />}
      <label>Роль<select name="role" value={role} onChange={(event) => setRole(event.target.value as Account['role'])}>
        {Object.entries(accountRoles).map(([id, name]) => <option value={id} key={id}>{name}</option>)}</select></label>
      {officeRole && <OfficePicker api={api} label="Отделение" regions={regions} office={selectedOffice} change={setSelectedOffice} />}
      {regionRole && <label>Регион<select name="region_id" defaultValue={existing?.region_id ?? ''} required><option value="">Выберите регион</option>
        {regions.map((region) => <option value={region.id} key={region.id}>{region.name}</option>)}</select></label>}
      {((regionRole || officeRole) && !regions.length) && <p>Сначала добавьте {officeRole ? 'отделение' : 'регион'} в разделе «Карточки отделений».</p>}
    </AdminForm>}
  </>
}

const sections = [
  { title: 'Отделения', path: '/offices' },
  { title: 'Поля паспорта', path: '/office-fields' },
  { title: 'Регионы', path: '/regions' },
  { title: 'Типы отделений', path: '/office-types' },
  { title: 'Ресурсы', path: '/resources' },
] as const
type Catalog = (typeof sections)[number]['path']
const fieldKinds = { text: 'Текст', number: 'Число', date: 'Дата' } as const
type CatalogEntry = NamedRecord & { kind?: FieldDefinition['kind'] }
type Connection = { id: string; resource_id: string }

function OfficeSettings({ api, office, close }: { api: Api; office: OfficeRecord; close: () => void }) {
  const [mode, setMode] = useState<'profile' | 'values' | 'meter' | null>(null)
  const [profile, setProfile] = useState(office)
  const [status, setStatus] = useState('')
  const [version, setVersion] = useState(0)
  const load = useCallback((signal: AbortSignal) => {
    void version
    return Promise.all([
      listAll<FieldDefinition>(api, '/office-fields', signal),
      api<FieldValues>(officeUrl(office.id) + '/field-values', { signal }),
      listAll<NamedRecord>(api, '/resources', signal),
      listAll<Connection>(api, `/office-resources?${new URLSearchParams({ office_id: office.id })}`, signal),
      listAll<{ id: string; serial_number: string }>(api, `/meters?${new URLSearchParams({ office_id: office.id })}`, signal),
    ])
  }, [api, office.id, version])
  const query = useApiQuery(load)
  const [definitions, values, resources, connections, meters] = query?.data ?? [[], {} as FieldValues, [], [], []]

  async function save(form: FormData) {
    if (mode === 'profile') {
      const values = officeValues(form, profile)
      const updated = await api<OfficeRecord>(officeUrl(office.id), { method: 'PATCH', body: JSON.stringify(values) })
      setProfile(updated)
      setStatus('Паспорт сохранён.')
    } else if (mode === 'values') {
      const fields = Object.fromEntries(definitions.flatMap((definition) => {
        const value = String(form.get(definition.id) ?? '').trim()
        return value ? [[definition.id, definition.kind === 'number' ? Number(value) : value]] : []
      }))
      await post(api, officeUrl(office.id) + '/field-values', fields, 'PUT')
      setStatus('Поля паспорта сохранены.')
    } else {
      const resourceId = String(form.get('resource'))
      let connection = connections.find((row) => row.resource_id === resourceId)
      if (!connection) {
        try {
          connection = await api<Connection>('/office-resources', { method: 'POST', body: JSON.stringify({ office_id: office.id, resource_id: resourceId }) })
        } catch (problem) {
          if (!(problem instanceof ApiError && problem.status === 409)) throw problem
          connection = (await listAll<Connection>(api, `/office-resources?${new URLSearchParams({ office_id: office.id })}`, new AbortController().signal))
            .find((row) => row.resource_id === resourceId)
          if (!connection) throw problem
        }
      }
      const scope = form.get('scope')
      await post(api, '/meters', {
        office_resource_id: connection.id, serial_number: form.get('serial_number'), active_from: officeTime(`${form.get('active_from')}T00:00`, office.timezone),
        measurement_scope: scope, include_in_total: scope === 'office', heat_load_type: resourceId === 'heat' ? form.get('heat_load_type') : 'unknown',
      })
      setStatus('Счётчик добавлен.')
    }
  }

  const [resource, setResource] = useState('')
  function reload() { setVersion((value) => value + 1) }
  return <>
    <section className="panel">
      <PanelHeading title={profile.name} subtitle={profile.address} end={<button className="button" onClick={close}>К списку</button>} />
      {status && <p className="notice" role="status">{status}</p>}
      {!query ? <p className="panel-foot" role="status">Загружаем паспорт…</p> : query.error ? <p className="panel-foot" role="alert">{apiMessage(query.error)}</p>
        : <div className="panel-body admin-office-summary">
          <dl className="passport-fields">
            {definitions.map((field) => <div key={field.id}><dt>{field.name}</dt><dd>{values[field.id] ?? 'Не заполнено'}</dd></div>)}
          </dl>
          <button className="button" onClick={() => { setStatus(''); setMode('profile') }}>Изменить паспорт</button>
          {!!definitions.length && <button className="button" onClick={() => { setStatus(''); setMode('values') }}>Заполнить поля</button>}
          {!definitions.length && <p>Чтобы добавить свои сведения в паспорт, сначала создайте поля паспорта.</p>}
        </div>}
    </section>
    <OfficeEmployees api={api} officeId={profile.id} />
    <section className="panel"><PanelHeading title="Счётчики" end={<button className="button" disabled={!resources.length} onClick={() => { setStatus(''); setResource(resources[0]?.id ?? ''); setMode('meter') }}>Добавить счётчик</button>} />
      {!meters.length ? <p className="panel-foot">{resources.length ? 'Счётчиков пока нет. Они нужны оператору для ввода показаний.' : 'Сначала добавьте ресурс в справочник.'}</p>
        : <ul className="admin-meter-list">{meters.map((meter) => <li key={meter.id}>{meter.serial_number}</li>)}</ul>}</section>
    {mode === 'meter' && <AdminForm title="Новый счётчик" onSave={save} onClose={() => { setMode(null); reload() }}>
      <label>Ресурс<select name="resource" value={resource} onChange={(event) => setResource(event.target.value)} required>
        {resources.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      <label>Заводской номер<input name="serial_number" maxLength={100} required /></label>
      <label>Дата начала учёта<input name="active_from" type="date" required /></label>
      <label>Что учитывает счётчик<select name="scope"><option value="office">Только отделение</option><option value="building">Всё здание</option></select></label>
      {resource === 'heat' && <label>Тепловая нагрузка<select name="heat_load_type"><option value="heating">Только отопление</option><option value="heating_and_dhw">Отопление и горячая вода</option><option value="unknown">Пока неизвестно</option></select></label>}
    </AdminForm>}
    {mode === 'profile' && <AdminForm title="Паспорт отделения" onSave={save} onClose={() => setMode(null)}>
      <OfficeIdentity office={profile} /><OfficeDetailsFields office={profile} />
    </AdminForm>}
    {mode === 'values' && <AdminForm title="Дополнительные сведения" onSave={save} onClose={() => { setMode(null); reload() }}>
      {definitions.map((field) => <label key={field.id}>{field.name}<input name={field.id}
        type={field.kind === 'number' ? 'number' : field.kind} step={field.kind === 'number' ? 'any' : undefined}
        maxLength={field.kind === 'text' ? 2000 : undefined} defaultValue={values[field.id] ?? ''} /></label>)}
    </AdminForm>}
  </>
}

export function AdminCatalog({ api }: { api: Api }) {
  const [region, setRegion] = useState('')
  const [type, setType] = useState('')
  const [search, setSearch] = useState('')
  const [active, setActive] = useState<Catalog>('/offices')
  const [open, setOpen] = useState<OfficeDirectoryEntry | null>(null)
  const officeId = open?.id
  const profile = useApiQuery(useCallback((signal: AbortSignal) => officeId
    ? api<OfficeRecord>(officeUrl(officeId), { signal }) : Promise.resolve(null), [api, officeId]))
  const [adding, setAdding] = useState(false)
  const [preset, setPreset] = useState('heat')
  const [version, setVersion] = useState(0)
  const load = useCallback((signal: AbortSignal): Promise<(CatalogEntry | OfficeDirectoryEntry)[]> => {
    void version
    if (active === '/offices') return api<OfficeDirectoryEntry[]>('/office-directory', { signal })
    return listAll<CatalogEntry>(api, active, signal)
  }, [api, active, version])
  const result = useApiQuery(load)
  const lookups = useCallback((signal: AbortSignal) => {
    void version
    return Promise.all([listAll<NamedRecord>(api, '/regions', signal), listAll<NamedRecord>(api, '/office-types', signal)])
  }, [api, version])
  const options = useApiQuery(lookups)
  const [regions, types] = options?.data ?? [[], []]
  const entries = result?.data ?? []
  const officeEntries = (entries as OfficeDirectoryEntry[]).filter(row => (!region || row.region_id === region) && (!type || row.office_type_id === type) && matchesOffice(row, search.trim().toLocaleLowerCase('ru')))
  const page = usePages(officeEntries, [region, type, search])
  const title = sections.find((row) => row.path === active)?.title ?? ''

  async function save(form: FormData) {
    const raw = Object.fromEntries(form)
    if (active === '/offices') {
      await post(api, active, officeValues(form))
    } else if (active === '/resources' && preset !== 'custom') {
      const fixed = { heat: { name: 'Отопление', unit: 'Gcal' }, electricity: { name: 'Электричество', unit: 'kWh' }, water: { name: 'Вода', unit: 'm3' } }
      await post(api, active, { id: preset, ...fixed[preset as keyof typeof fixed] })
    } else {
      await post(api, active, raw)
    }
    setVersion((value) => value + 1)
  }

  return <>
    <Breadcrumbs items={[
      { label: 'Доступы', to: '/access' },
      { label: 'Карточки отделений', action: open || active !== '/offices' ? () => { setOpen(null); setActive('/offices') } : undefined },
      ...(open ? [{ label: open.name }] : active !== '/offices' ? [{ label: title }] : []),
    ]} />
    <PageTitle title="Карточки отделений" />
    <div className="section-tabs" aria-label="Настройка карточек">{sections.map((row) => <button key={row.path} aria-pressed={active === row.path}
      onClick={() => { setOpen(null); setActive(row.path) }}>{row.title}</button>)}</div>
    {open ? profile?.error ? <p role="alert">{apiMessage(profile.error)}</p>
      : profile?.data ? <OfficeSettings key={open.id} api={api} office={profile.data} close={() => { setOpen(null); setVersion((value) => value + 1) }} />
      : <p role="status">Загружаем паспорт…</p> : <section className="panel">
      <PanelHeading title={title} subtitle={active === '/office-fields' ? 'Дополнительные поля появятся в паспорте каждого отделения.' : undefined}
        end={<button className="button button-primary" onClick={() => setAdding(true)}>Добавить</button>} />
      {active === '/offices' && <OfficeFilters {...{ regions, types, region, type, search, setRegion, setType, setSearch }} />}
      {!!options?.error && <p className="panel-foot" role="alert">{apiMessage(options.error)}</p>}
      {!result ? <p className="panel-foot" role="status">Загружаем список…</p> : result.error ? <p className="panel-foot" role="alert">{apiMessage(result.error)}</p>
        : !entries.length ? <Empty title="Список пока пуст" description={active === '/offices'
          ? 'Сначала добавьте регион и тип отделения. Затем создайте карточку и подключите счётчики.'
          : 'Нажмите «Добавить», чтобы создать первую запись.'} />
          : active === '/offices' && !officeEntries.length ? <p className="panel-foot" role="status">Отделения не найдены</p>
          : active === '/offices' ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Отделение</th><th>Адрес</th><th>Действие</th></tr></thead>
            <tbody>{page.rows.map((office) => <tr key={office.id}><td>{office.name}</td><td>{office.address}</td>
              <td><button className="button" onClick={() => setOpen(office)}>Настроить карточку</button></td></tr>)}</tbody></table></div>
            : <dl className="passport-fields">{(entries as CatalogEntry[]).map((entry) => <div key={entry.id}><dt>{entry.name}</dt>
              {(entry.unit || entry.kind) && <dd>{entry.unit ? unitLabel(entry.unit) : entry.kind ? fieldKinds[entry.kind] : ''}</dd>}</div>)}</dl>}
      {active === '/offices' && page.controls}
    </section>}
    {adding && <AdminForm title={active === '/offices' ? 'Новое отделение' : 'Новая запись'} onClose={() => setAdding(false)} onSave={save}>
      {active === '/offices' ? <>
        {(!regions.length || !types.length) && <p>Чтобы создать отделение, добавьте регион и тип отделения.</p>}
        <OfficeIdentity />
        <label>Регион<select name="region_id" required><option value="">Выберите регион</option>{regions.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
        <label>Тип<select name="office_type_id" required><option value="">Выберите тип</option>{types.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}</select></label>
        <label>Часовой пояс<select name="timezone" defaultValue="Europe/Moscow">
          {['Europe/Kaliningrad', 'Europe/Moscow', 'Europe/Samara', 'Asia/Yekaterinburg', 'Asia/Omsk', 'Asia/Novosibirsk',
            'Asia/Irkutsk', 'Asia/Yakutsk', 'Asia/Vladivostok', 'Asia/Magadan', 'Asia/Kamchatka'].map((zone, index) =>
            <option key={zone} value={zone}>{`UTC+${index + 2} · ${['Калининград', 'Москва', 'Самара', 'Екатеринбург', 'Омск', 'Новосибирск', 'Иркутск', 'Якутск', 'Владивосток', 'Магадан', 'Камчатка'][index]}`}</option>)}
        </select></label>
        <OfficeDetailsFields />
      </> : <>
        {active === '/resources' && <label>Ресурс<select value={preset} onChange={(event) => setPreset(event.target.value)}>
          {Object.entries(resources).map(([id, row]) => <option key={id} value={id}>{row.name}</option>)}<option value="custom">Другой ресурс</option>
        </select></label>}
        {(active !== '/resources' || preset === 'custom') && <label>Название<input name="name" maxLength={200} required /></label>}
        {active === '/office-fields' && <label>Тип значения<select name="kind">{Object.entries(fieldKinds).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>}
        {active === '/resources' && preset === 'custom' && <label>Единица измерения<input name="unit" maxLength={32} required /></label>}
      </>}
    </AdminForm>}
  </>
}

function officeValues(form: FormData, office?: OfficeRecord) {
  const values = Object.fromEntries([...form].map(([key, value]) => [key, String(value).trim() || null]))
  const source = office?.heated_area_m2 != null && Number(office.heated_area_m2) === Number(values.heated_area_m2)
    ? office.heated_area_source : 'observed'
  return { ...values, heated_area_source: values.heated_area_m2 == null ? null : source }
}

function OfficeIdentity({ office }: { office?: OfficeRecord }) {
  return <>
    <label>Название<input name="name" maxLength={200} defaultValue={office?.name} required /></label>
    <label>Адрес<input name="address" maxLength={500} defaultValue={office?.address} required /></label>
    <label>Почтовый индекс<input name="postal_code" maxLength={32} defaultValue={office?.postal_code ?? ''} /></label>
  </>
}

function OfficeDetailsFields({ office }: { office?: OfficeRecord }) {
  return <>
    <div className="admin-form-grid">
      <label>Общая площадь, м²<input name="area_m2" type="number" min="0" step="any" defaultValue={office?.area_m2 ?? ''} /></label>
      <label>Отапливаемая площадь, м²<input name="heated_area_m2" type="number" min="0" step="any" defaultValue={office?.heated_area_m2 ?? ''} /></label>
      <label>Широта<input name="latitude" type="number" min="-90" max="90" step="any" defaultValue={office?.latitude ?? ''} /></label>
      <label>Долгота<input name="longitude" type="number" min="-180" max="180" step="any" defaultValue={office?.longitude ?? ''} /></label>
    </div>
    <label>Режим работы<input name="work_schedule" maxLength={2000} defaultValue={office?.work_schedule ?? ''} /></label>
  </>
}
