import { CalendarDays, ChevronDown, Droplets, FileQuestion, Flame, MapPin, Zap, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { periods, resources } from './domain'
import type { FilterChange, Period, Resource } from './domain'

export function AppLink({ to, query, ...props }: Omit<ComponentProps<typeof Link>, 'to'> & { to: string; query?: Record<string, string> }) {
  const { search } = useLocation()
  const params = new URLSearchParams(search)
  for (const [key, value] of Object.entries(query ?? {})) params.set(key, value)
  return <Link to={{ pathname: to, search: params.toString() }} {...props} />
}

export function Badge({ tone, children }: { tone: 'red' | 'yellow' | 'green' | 'gray' | 'blue'; children: ReactNode }) {
  return <span className={`badge badge--${tone}`}><span className="status-dot" />{children}</span>
}

export function PageTitle({ title, context, children }: { title: string; context: string; children?: ReactNode }) {
  return <div className="page-title">
    <div><h1>{title}</h1><p>{context}</p></div>
    {children && <div className="page-actions">{children}</div>}
  </div>
}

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

export interface Metric { label: string; value: string | number; hint?: string; note?: ReactNode; id?: string }

export function Summary({ metrics }: { metrics: Metric[] }) {
  return <dl className="summary" aria-label="Сводные показатели">
    {metrics.map(({ label, value, hint, note, id }) => <div key={label} className="metric">
      <dt>{label}</dt><dd data-testid={id}>{value}</dd>
      {hint && <dd className="metric-hint">{hint}</dd>}
      {note}
    </div>)}
  </dl>
}

export function PanelHeading({ title, subtitle, end }: { title: string; subtitle?: string; end?: ReactNode }) {
  return <div className="panel-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{end}</div>
}

export function Empty({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  return <div className="empty"><FileQuestion size={25} /><h3>{title}</h3><p>{description}</p>{children}</div>
}

export function MapNote({ children }: { children: ReactNode }) {
  return <span className="map-note"><MapPin size={15} />{children}</span>
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    dialog.current?.showModal()
  }, [])

  return <dialog ref={dialog} className="dialog" aria-label={title} onClose={onClose}>
    <div className="dialog-header"><h2>{title}</h2><button className="icon-button" onClick={onClose} aria-label="Закрыть"><X size={20} /></button></div>
    {children}
  </dialog>
}
