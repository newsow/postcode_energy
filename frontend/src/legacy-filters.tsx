import { CalendarDays, ChevronDown, Droplets, Flame, Zap } from 'lucide-react'
import { periods, resources } from './domain'
import type { FilterChange, Period, Resource } from './domain'

export function Filters({ period, resource, change, resourceOnly }: { period: Period; resource: Resource; change: (selection: FilterChange) => void; resourceOnly?: boolean }) {
  const ResourceIcon = resource === 'heat' ? Flame : resource === 'water' ? Droplets : Zap
  return <div className="filters">
    {!resourceOnly && <label className="select-control"><CalendarDays size={16} />
      <select aria-label="Период" value={period} onChange={(event) => change({ period: event.target.value as Period })}>
        {Object.entries(periods).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
      </select><ChevronDown size={13} className="select-arrow" />
    </label>}
    <label className="select-control"><ResourceIcon size={16} />
      <select aria-label="Ресурс" value={resource} onChange={(event) => change({ resource: event.target.value as Resource })}>
        {Object.entries(resources).map(([value, { name }]) => <option key={value} value={value}>{name}</option>)}
      </select><ChevronDown size={13} className="select-arrow" />
    </label>
  </div>
}
