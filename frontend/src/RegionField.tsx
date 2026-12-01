import { useId, useState } from 'react'
import { Search } from 'lucide-react'
import type { NamedRecord } from './backend'
import { regionLabel } from './format'
import { matchesWords } from './list-search'

export function RegionField({ regions, value, change, all = false }: {
  regions: NamedRecord[]; value: string; change: (id: string) => void; all?: boolean
}) {
  const id = useId()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const selected = regions.find(region => region.id === value)
  const selectedName = selected ? regionLabel(selected.name) : ''
  const filter = query === selectedName ? '' : query
  const options = regions.filter(region => matchesWords(filter, region.name)).sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  if (all && !filter) options.unshift({ id: '', name: 'Все регионы' })

  function select(region: NamedRecord) {
    change(region.id)
    setQuery('')
    setOpen(false)
  }
  function show() {
    setQuery(selectedName)
    setOpen(true)
    setActive(-1)
  }
  return <div className="region-field field-control">
    <label htmlFor={id}>Регион</label>
    <div className="region-input"><Search size={16} aria-hidden="true" />
      <input id={id} role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={id + '-list'}
        aria-activedescendant={open && options[active] ? id + '-option-' + active : undefined} autoComplete="off"
        placeholder={all ? 'Все регионы · поиск' : 'Введите название региона'}
        value={open ? query : selectedName}
        onFocus={event => { show(); event.currentTarget.select() }} onClick={() => { if (!open) show() }}
        onBlur={() => { setOpen(false); setQuery('') }}
        onChange={event => {
          if (value) change('')
          setQuery(event.target.value); setOpen(true); setActive(-1)
        }}
        onKeyDown={event => {
          if (event.key === 'Escape' && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); setQuery(''); return }
          if (event.key === 'Enter' && open) {
            event.preventDefault()
            const option = options[active] ?? (options.length === 1 ? options[0] : undefined)
            if (option) select(option)
          }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setOpen(true)
            const next = event.key === 'ArrowDown' ? Math.min(active + 1, options.length - 1) : Math.max(0, active - 1)
            setActive(next)
            requestAnimationFrame(() => document.getElementById(id + '-option-' + next)?.scrollIntoView({ block: 'nearest' }))
          }
        }} />
    </div>
    {open && <div className="region-options" id={id + '-list'} role="listbox" aria-label="Регионы">
      {options.map((region, index) => <button type="button" key={region.id} role="option" tabIndex={-1}
        id={id + '-option-' + index} aria-selected={value === region.id} data-active={index === active}
        onMouseDown={event => event.preventDefault()} onClick={() => select(region)}>{region.name}</button>)}
      {!options.length && <p role="status">Регион не найден</p>}
    </div>}
  </div>
}
