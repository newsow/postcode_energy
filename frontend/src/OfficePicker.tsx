import type { ReactNode } from 'react'
import { useCallback, useState } from 'react'
import { matchesWords } from './list-search'
import { apiMessage, useApiQuery } from './backend'
import type { Api, NamedRecord, OfficeDirectoryEntry } from './backend'

export function matchesOffice(office: Pick<OfficeDirectoryEntry, 'postal_code' | 'name' | 'address'>, needle: string) {
  return matchesWords(needle, office.postal_code, office.name, office.address)
}

function RegionResults({ api, region, choose }: { api: Api; region: string; choose: (office: OfficeDirectoryEntry) => void }) {
  const [text, setText] = useState('')
  const [limit, setLimit] = useState(12)
  const [attempt, setAttempt] = useState(0)
  const result = useApiQuery(useCallback((signal: AbortSignal) =>
    api<OfficeDirectoryEntry[]>('/office-directory?' + new URLSearchParams({ region_id: region }), { signal }),
    [api, region, attempt]))
  const matches = result?.data?.filter(row => matchesOffice(row, text)) ?? []
  return <>
    <label className="field-control">Поиск отделения<input type="search" value={text} placeholder="Индекс, название или адрес"
      onChange={e => { setText(e.target.value); setLimit(12) }} /></label>
    {!result ? <p role="status">Ищем отделения…</p>
      : result.error ? <p role="alert">{apiMessage(result.error)} <button type="button" className="button" onClick={() => setAttempt(n => n + 1)}>Повторить</button></p>
      : result.data && <div className="picker-results">
        {!matches.length && <p role="status">Отделения не найдены</p>}
        {matches.slice(0, limit).map(row => <button key={row.id} type="button" onClick={() => choose(row)}>
          <strong>{row.name}</strong><small>{[row.postal_code, row.address].filter(Boolean).join(', ')}</small>
        </button>)}
        {matches.length > limit && <button type="button" className="more-offices" onClick={() => setLimit(n => n + 12)}>Показать ещё</button>}
      </div>}
  </>
}

export function OfficePicker({ api, label, regions, lockedRegion, office, change }: {
  api: Api; label: string; regions: NamedRecord[]; lockedRegion?: string
  office: OfficeDirectoryEntry | null; change: (office: OfficeDirectoryEntry | null) => void
}) {
  const [region, setRegion] = useState(lockedRegion ?? office?.region_id ?? '')
  return <fieldset className="office-picker"><legend>{label}</legend>
    {office ? <div className="picked-office"><div><strong>{office.name}</strong><small>{office.address}</small></div>
      <button type="button" className="button" onClick={() => { setRegion(office.region_id); change(null) }}>Изменить</button></div> : <>
      <label className="field-control">Регион<select value={region} disabled={!!lockedRegion} onChange={e => setRegion(e.target.value)}>
        <option value="">Выберите регион</option>{regions.filter(row => !lockedRegion || lockedRegion === row.id).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label>
      {region && <RegionResults key={region} api={api} region={region} choose={change} />}
    </>}
  </fieldset>
}

export function OfficeFilters({ regions, types, region, type, search, setRegion, setType, setSearch, locked = false, extra, clearExtra }: {
  regions: NamedRecord[]; types: NamedRecord[]; region: string; type: string; search: string; locked?: boolean; extra?: ReactNode; clearExtra?: () => void
  setRegion: (value: string) => void; setType: (value: string) => void; setSearch: (value: string) => void
}) {
  return <div className="directory-filters office-filters">
    <label className="field-control">Поиск отделения<input type="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Название, адрес или индекс" /></label>
    {!locked && <label className="field-control">Регион<select value={region} onChange={e => setRegion(e.target.value)}>
      <option value="">Все регионы</option>{regions.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></label>}
    <label className="field-control">Тип отделения<select value={type} onChange={e => setType(e.target.value)}>
      <option value="">Все типы</option>{types.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
    </select></label>
    {extra}
    {(search || type || !locked && region || clearExtra) && <button className="button" onClick={() => { setSearch(''); setType(''); if (!locked) setRegion(''); clearExtra?.() }}>Сбросить</button>}
  </div>
}

export function StatusFilter({ value, change }: { value: string; change: (value: string) => void }) {
  return <select aria-label="Статус отделения" value={value} onChange={event => change(event.target.value)}>
    <option value="">Все статусы</option><option value="review">Требует проверки</option>
    <option value="ok">В диапазоне</option><option value="unknown">Нет оценки</option>
  </select>
}
