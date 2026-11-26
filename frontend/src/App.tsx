import { ChevronDown } from 'lucide-react'
import type { Dispatch, SetStateAction } from 'react'
import { Navigate, Route, Routes, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { NetworkOverview, OfficeDetail, RegionalOverview } from './analytics'
import { getProfile, OfficeCard, OfficeCatalog, OfficeComparison } from './offices'
import {
  demoOffice, demoRegion, getSlice, officeKey, regionPath, roleHome, roles,
} from './domain'
import type { FilterChange, Period, Resource, Role, Slice } from './domain'
import { OperationsList, ReadingsScreen, WorkScreen } from './operations'
import { AppLink, Empty, PageTitle, PanelHeading } from './ui'
import { createRequest, createTask, upsertReading, useDemoState } from './workflow'
import type { DemoState, Reading, ReadingRequest } from './workflow'

const navItems: Record<Role, { label: string; path: string }[]> = {
  network: [
    { label: 'Обзор', path: '/' }, { label: 'Отделения', path: '/offices' },
    { label: 'Сравнение', path: '/compare' }, { label: 'Показания', path: '/readings' }, { label: 'Работы', path: '/work' },
    { label: 'Настройки', path: '/settings' },
  ],
  regional: [
    { label: 'Обзор', path: regionPath(demoRegion) }, { label: 'Отделения', path: '/offices' },
    { label: 'Сравнение', path: '/compare' }, { label: 'Показания', path: '/readings' }, { label: 'Работы', path: '/work' },
  ],
  employee: [{ label: 'Показания', path: '/readings' }, { label: 'Запросы', path: '/requests' }],
  engineer: [{ label: 'Работы', path: '/work' }, { label: 'Календарь', path: '/calendar' }, { label: 'Оборудование', path: '/equipment' }],
}

function Header({ role, onRole }: { role: Role; onRole: (role: Role) => void }) {
  const { pathname } = useLocation()
  return <header className="app-header">
    <div className="header-content">
      <AppLink to={roleHome(role)} className="brand"><img src="/mark.svg" width="32" height="32" alt="" />Почта.Энерго</AppLink>
      <nav className="top-nav" aria-label="Разделы приложения">
        {navItems[role].map(({ label, path }) => {
          const active = path === pathname || (role === 'network' && label === 'Обзор' && /^\/regions\/[^/]+$/.test(pathname))
            || (label === 'Отделения' && pathname.includes('/offices/'))
          return <AppLink key={path} to={path} aria-current={active ? 'page' : undefined}>{label}</AppLink>
        })}
      </nav>
      <div className="header-tools">
        <span className="demo-label">Демонстрационные данные</span>
        <label className="role-select">
          <select value={role} aria-label="Роль в демонстрации" onChange={(event) => onRole(event.target.value as Role)}>
            {Object.entries(roles).map(([value, name]) => <option value={value} key={value}>{name}</option>)}
          </select>
          <ChevronDown size={14} />
        </label>
      </div>
    </div>
  </header>
}

function NotFound({ role, description }: { role: Role; description?: string }) {
  return <section className="panel"><Empty title="Данные не найдены" description={description ?? 'Проверьте адрес или вернитесь к основному экрану.'}><AppLink to={roleHome(role)} className="button">На основной экран</AppLink></Empty></section>
}

function GoHome({ role }: { role: Role }) {
  const { search } = useLocation()
  return <Navigate replace to={{ pathname: roleHome(role), search }} />
}

type Update = Dispatch<SetStateAction<DemoState>>
type Filter = (selection: FilterChange) => void

function RegionalRoute({ slice, role, onFilter }: { slice: Slice; role: Role; onFilter: Filter }) {
  const { regionId } = useParams()
  if (role !== 'network' && (role !== 'regional' || regionId !== demoRegion)) return <GoHome role={role} />
  const region = slice.regions.find((item) => item.id === regionId)
  if (!region) return <NotFound role={role} />
  return <RegionalOverview slice={slice} region={region} role={role} onFilter={onFilter} />
}

function OfficeRoute({ slice, role, state, update, onFilter }: { slice: Slice; role: Role; state: DemoState; update: Update; onFilter: Filter }) {
  const { regionId, officeId } = useParams()
  if (role !== 'network' && (role !== 'regional' || regionId !== demoRegion)) return <GoHome role={role} />
  const region = slice.regions.find((item) => item.id === regionId)
  const office = region?.offices.find((item) => item.id === officeId)
  const profile = regionId && officeId ? getProfile(regionId, officeId) : undefined
  if (!region || !profile) return <NotFound role={role} description="Карточка отделения отсутствует в демонстрационном реестре." />
  const key = officeKey(slice, region.id, profile.id)

  return <OfficeCard key={`${region.id}/${profile.id}`} profile={profile} slice={slice} onFilter={onFilter}>
    {office ? <OfficeDetail key={key} slice={slice} region={region} office={office} state={state} canManage
      onRequest={() => update((prev) => prev.requests.some((r) => r.key === key) ? prev : {
        ...prev, requests: [...prev.requests, createRequest(slice, region, office)],
      })}
      onAssign={(due) => update((prev) => prev.tasks.some((task) => task.key === key) ? prev : {
        ...prev, tasks: [createTask(slice, region, office, due), ...prev.tasks],
      })} /> : undefined}
  </OfficeCard>
}

function DemoSettings() {
  const scope: Record<Role, string> = {
    network: 'Сеть, регионы и доступные отделения',
    regional: 'Мурманская область и её отделения',
    employee: 'Показания и запросы ОПС 183038',
    engineer: 'Назначенные работы Мурманской области',
  }
  return <>
    <PageTitle title="Настройки" context="Демонстрационный режим" />
    <section className="panel">
      <PanelHeading title="Роли и область просмотра" subtitle="Переключатель роли находится в верхней панели." />
      <dl className="settings-list">{Object.entries(roles).map(([key, value]) => <div key={key}><dt>{value}</dt><dd>{scope[key as Role]}</dd></div>)}</dl>
      <p className="panel-foot">Это интерфейс демонстрации. Данные сохранены только в браузере.</p>
    </section>
  </>
}

export default function App() {
  const [params, setParams] = useSearchParams()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const { state, setState, stored } = useDemoState()
  const period: Period = params.get('period') === '2026-02' ? '2026-02' : '2026-01'
  const rawResource = params.get('resource')
  const resource: Resource = rawResource === 'electricity' || rawResource === 'water' ? rawResource : 'heat'
  const rawRole = params.get('role')
  const role: Role = rawRole && Object.hasOwn(roles, rawRole) ? rawRole as Role : 'network'
  const slice = getSlice(period, resource)
  const manager = role === 'network' || role === 'regional'
  const scopedTasks = role === 'network' ? state.tasks : state.tasks.filter((item) => item.region === demoRegion)

  function onFilter(selection: FilterChange) {
    const next = new URLSearchParams(window.location.search)
    if ('period' in selection) next.set('period', selection.period)
    else next.set('resource', selection.resource)
    setParams(next)
  }

  function onRole(nextRole: Role) {
    const next = new URLSearchParams(params)
    next.set('role', nextRole)
    navigate({ pathname: roleHome(nextRole), search: next.toString() })
  }

  function addReadings(readings: Reading[]) {
    setState((prev) => ({ ...prev, readings: readings.reduce(upsertReading, prev.readings) }))
  }

  function verify(request: ReadingRequest, correction?: Reading['correction']) {
    if (role !== 'employee' || request.region !== demoRegion || request.office !== demoOffice) return
    setState((prev) => {
      if (!prev.requests.some((item) => item.key === request.key && item.status === 'pending')) return prev
      const original = prev.readings.find((reading) => reading.id === request.readingId)
      if (!correction && original?.value == null) return prev
      const updated = correction ? upsertReading(prev.readings, {
        id: request.readingId, resource: request.resource, date: request.date, source: 'Ручной ввод',
        value: null, ...original, correction,
      }) : prev.readings
      return {
        ...prev, readings: updated,
        requests: prev.requests.map((item) => item.key === request.key ? { ...item, status: correction ? 'corrected' : 'confirmed' } : item),
      }
    })
  }

  function complete(id: string, result: string) {
    if (role !== 'engineer') return
    setState((prev) => ({ ...prev, tasks: prev.tasks.map((task) => task.id === id && task.region === demoRegion && !task.result ? { ...task, result } : task) }))
  }

  const readings = <ReadingsScreen state={state} period={period} canEdit={role === 'employee'} onAdd={addReadings} onVerify={verify} />

  const fit = (pathname === '/' && role === 'network') || (pathname === '/offices' && manager)

  return <div className={fit ? 'app-shell app-shell--fit' : 'app-shell'}>
    <a href="#main-content" className="skip-link">К основному содержанию</a>
    <Header role={role} onRole={onRole} />
    <main id="main-content" className={fit ? "app-main app-main--fit" : "app-main"}>
      <span className="demo-mobile">Демонстрационные данные</span>
      {!stored && <p className="notice" role="status">Хранилище браузера недоступно. Изменения сохраняются до закрытия страницы.</p>}
      <Routes>
        <Route path="/" element={role === 'network' ? <NetworkOverview slice={slice} onFilter={onFilter} /> : <GoHome role={role} />} />
        <Route path="/regions/:regionId" element={<RegionalRoute slice={slice} role={role} onFilter={onFilter} />} />
        <Route path="/regions/:regionId/offices/:officeId" element={<OfficeRoute slice={slice} role={role} state={state} update={setState} onFilter={onFilter} />} />
        <Route path="/offices" element={manager ? <OfficeCatalog slice={slice} regionId={role === 'regional' ? demoRegion : undefined} onFilter={onFilter} /> : <GoHome role={role} />} />
        <Route path="/compare" element={manager ? <OfficeComparison slice={slice} regionId={role === 'regional' ? demoRegion : undefined} onFilter={onFilter} /> : <GoHome role={role} />} />
        <Route path="/readings" element={role === 'engineer' ? <GoHome role={role} /> : readings} />
        <Route path="/requests" element={role === 'employee' ? <ReadingsScreen state={state} period={period} canEdit requestsFirst onAdd={addReadings} onVerify={verify} /> : <GoHome role={role} />} />
        <Route path="/work" element={role !== 'employee' ? <WorkScreen tasks={scopedTasks} canComplete={role === 'engineer'} onComplete={complete} /> : <GoHome role={role} />} />
        <Route path="/calendar" element={role === 'engineer' ? <OperationsList tasks={scopedTasks} mode="calendar" /> : <GoHome role={role} />} />
        <Route path="/equipment" element={role === 'engineer' ? <OperationsList tasks={scopedTasks} mode="equipment" /> : <GoHome role={role} />} />
        <Route path="/settings" element={role === 'network' ? <DemoSettings /> : <GoHome role={role} />} />
        <Route path="*" element={<NotFound role={role} />} />
      </Routes>
    </main>
  </div>
}
