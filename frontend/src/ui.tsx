import { FileQuestion, MapPin, X } from 'lucide-react'
import { useEffect, useRef } from 'react'
import type { ComponentProps, ReactNode } from 'react'
import { Link, useLocation } from 'react-router-dom'

export function AppLink({ to, query, ...props }: Omit<ComponentProps<typeof Link>, 'to'> & { to: string; query?: Record<string, string> }) {
  const { search } = useLocation()
  const current = new URLSearchParams(search)
  const params = new URLSearchParams()
  for (const key of ['period', 'resource']) if (current.has(key)) params.set(key, current.get(key)!)
  for (const [key, value] of Object.entries(query ?? {})) params.set(key, value)
  return <Link to={{ pathname: to, search: params.toString() }} {...props} />
}

export function Breadcrumbs({ items }: { items: { label: string; to?: string; query?: Record<string, string>; action?: () => void }[] }) {
  return <nav aria-label="Хлебные крошки"><ol className="breadcrumbs">{items.map((item, i) => <li key={i}>
    {item.to ? <AppLink to={item.to} query={item.query}>{item.label}</AppLink> : item.action ? <button type="button" onClick={item.action}>{item.label}</button> : <span aria-current="page">{item.label}</span>}
  </li>)}</ol></nav>
}

export function Badge({ tone, children }: { tone: 'red' | 'yellow' | 'green' | 'gray' | 'blue'; children: ReactNode }) {
  return <span className={`badge badge--${tone}`}>{children}</span>
}

export function PageTitle({ title, context, children }: { title: string; context?: string; children?: ReactNode }) {
  return <div className="page-title">
    <div><h1>{title}</h1>{context && <p>{context}</p>}</div>
    {children && <div className="page-actions">{children}</div>}
  </div>
}

export interface Metric { label: string; value: string | number; hint?: string; note?: ReactNode; id?: string; tone?: 'info' | 'warning' | 'positive' | 'muted' }

export function Summary({ metrics }: { metrics: Metric[] }) {
  return <dl className="summary" aria-label="Сводные показатели">
    {metrics.map(({ label, value, hint, note, id, tone }) => <div key={label} className="metric" data-tone={tone}>
      <dt>{label}</dt><dd data-testid={id} data-missing={value === 'Нет оценки' || value === 'Нет данных'}>{value}</dd>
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
