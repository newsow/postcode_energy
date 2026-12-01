import { useCallback } from 'react'
import { accountRoles, apiMessage, listAll, officeUrl, useApiQuery, type Api, type Employee } from './backend'
import { PanelHeading } from './ui'
import { usePages } from './list-search'

export function OfficeEmployees({ api, officeId }: { api: Api; officeId: string }) {
  const result = useApiQuery(useCallback((signal: AbortSignal) =>
    listAll<Employee>(api, officeUrl(officeId) + '/employees', signal), [api, officeId]))
  const employees = result?.data ?? []
  const page = usePages(employees, [officeId], 8)
  return <section className="panel"><PanelHeading title="Сотрудники отделения" />
    {!result ? <p className="panel-foot" role="status">Загружаем сотрудников…</p>
      : result.error ? <p className="panel-foot" role="alert">{apiMessage(result.error)}</p>
      : !employees.length ? <p className="panel-foot">За отделением пока никто не закреплён.</p>
      : <><ul className="office-employees">{page.rows.map(person => <li key={person.id}>
        <div><strong>{person.full_name ?? person.login}</strong><small>{person.job_title ?? accountRoles[person.role]}</small></div>
        <div>{person.email && <a href={'mailto:' + person.email}>{person.email}</a>}
          {person.phone && <a href={'tel:' + person.phone.replace(/[^+\d]/g, '')}>{person.phone}</a>}
          {!person.email && !person.phone && <small>Контакты не указаны</small>}</div>
      </li>)}</ul>{employees.length > 8 && page.controls}</>}
  </section>
}
