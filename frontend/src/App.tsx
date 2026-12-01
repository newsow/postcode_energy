import { Tasks } from './Tasks'
import { LogOut, CircleUserRound } from 'lucide-react'
import { SupplierOverview } from './SupplierOverview'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'
import { BudgetView } from './Budget'
import { HeatImport } from './HeatImport'
import { AdminAccounts, AdminCatalog } from './Admin'
import { accountRoles, makeApi, officeUrl } from './backend'
import type { Session } from './backend'
import { LiveComparison, LiveOffice, OfficeRegistry } from './live-offices'
import { LiveReadings } from './live-sections'
import { Login } from './Login'
import { MonitoringView } from './monitoring'
import { AppLink, Empty } from './ui'

const sessionKey = 'postcode-energy.session.v1'

const navigation: Record<Session['role'], { label: string; path: string }[]> = {
  admin: [{ label: 'Доступы', path: '/access' }, { label: 'Карточки отделений', path: '/settings' }, { label: 'Поставка тепла', path: '/heat-import' }, { label: 'Документы', path: '/tasks/documents' }],
  network_manager: [{ label: 'Обзор сети', path: '/' }, { label: 'Бюджет', path: '/budget' }, { label: 'Отделения', path: '/offices' }, { label: 'Сравнение', path: '/compare' }, { label: 'Поставщики', path: '/suppliers' }, { label: 'Задачи', path: '/tasks' }],
  regional_manager: [{ label: 'Мой регион', path: '/my-region' }, { label: 'Бюджет', path: '/budget' }, { label: 'Отделения', path: '/offices' },
    { label: 'Сравнение', path: '/compare' }, { label: 'Поставщики', path: '/suppliers' }, { label: 'Задачи', path: '/tasks' }],
  office_manager: [{ label: 'Моё отделение', path: '/my-office' }, { label: 'Бюджет', path: '/budget' }, { label: 'Задачи', path: '/tasks' }],
  operator: [{ label: 'Ввод показаний', path: '/readings' }, { label: 'Поставка тепла', path: '/heat-import' }, { label: 'Задачи', path: '/tasks' }],
  engineer: [{ label: 'Задачи', path: '/tasks' }],
}

function readSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(sessionKey)
    const entry = raw && JSON.parse(raw) as Session
    if (entry && Object.hasOwn(accountRoles, entry.role) && typeof entry.access_token === 'string' && Date.parse(entry.expires_at) > Date.now()) return entry
  } catch { /* A missing session leads to the login screen. */ }
  return null
}

function Header({ session, home, onLogout }: { session: Session; home: string; onLogout: () => void }) {
  const { pathname, search } = useLocation()
  const supplierOffice = pathname.startsWith('/offices/') && new URLSearchParams(search).get('from') === 'suppliers'
    && (session.role === 'network_manager' || session.role === 'regional_manager')
  return <header className="app-header"><div className="header-content">
    <AppLink className="brand" to={home}><img src="/mark.svg" alt="" width="32" height="32" />ЭнергоБаланс</AppLink>
    <nav className="top-nav" aria-label="Разделы приложения">
      {navigation[session.role].map(({ label, path }) => <AppLink key={path} to={path}
        aria-current={(supplierOffice ? path === '/suppliers' : path === pathname || path !== '/' && pathname.startsWith(path + '/') ||
          (path === '/' || path === '/my-region') && pathname.startsWith('/regions/') ||
          path === '/my-office' && !!session.office_id && pathname === officeUrl(session.office_id)) ? 'page' : undefined}>{label}</AppLink>)}
    </nav>
    <div className="header-tools"><span className="account-name"><CircleUserRound size={16} aria-hidden="true" />{accountRoles[session.role]}</span><button className="button logout-button" aria-label="Выйти" title="Выйти" onClick={onLogout}><LogOut size={17} aria-hidden="true" /></button></div>
  </div></header>
}

function UnknownPage({ home }: { home: string }) {
  return <section className="panel"><Empty title="Страница недоступна" description="Откройте нужный раздел из меню."><AppLink to={home} className="button">На основной экран</AppLink></Empty></section>
}

function RegionRoute({ api, session, home }: { api: ReturnType<typeof makeApi>; session: Session; home: string }) {
  const { regionId } = useParams()
  const network = session.role === 'network_manager'
  const ownRegion = session.role === 'regional_manager' && regionId === session.region_id
  return (network || ownRegion) && regionId ? <MonitoringView key={regionId} api={api} regionId={regionId} regional={ownRegion} /> : <UnknownPage home={home} />
}

function LegacyOffice() {
  const { officeId = '' } = useParams()
  const { search } = useLocation()
  return <Navigate to={{ pathname: officeUrl(officeId), search }} replace />
}

function Authenticated({ session, onLogout, onExpired }: { session: Session; onLogout: () => void; onExpired: () => void }) {
  const { pathname, search } = useLocation()
  const api = useMemo(() => makeApi(session, onExpired), [session, onExpired])
  const admin = session.role === 'admin'
  const network = session.role === 'network_manager'
  const regional = session.role === 'regional_manager'
  const operator = session.role === 'operator'
  const officeManager = session.role === 'office_manager'
  const home = navigation[session.role][0].path
  const monitoring = network && pathname === '/' || (network || regional) && (pathname === '/my-region' || /^\/regions\/[^/]+$/.test(pathname))
  const fit = monitoring || (network || regional) && pathname === '/offices'
  const redirect = <Navigate to={home} replace />

  return <div className={fit ? 'app-shell app-shell--fit' : 'app-shell'}>
    <a href="#main-content" className="skip-link">К основному содержанию</a>
    <Header session={session} home={home} onLogout={onLogout} />
    <main id="main-content" className={`app-main${fit ? ' app-main--fit' : ''}${monitoring ? ' app-main--monitoring' : ''}`}>
      <Routes>
        <Route path="/suppliers" element={network || regional && session.region_id ? <SupplierOverview api={api} ownRegion={regional ? session.region_id! : undefined} /> : redirect} />
        <Route path="/tasks" element={admin ? redirect : <Tasks api={api} session={session} view="list" />} />
        <Route path="/tasks/calendar" element={admin ? redirect : <Tasks api={api} session={session} view="calendar" />} />
        <Route path="/tasks/documents" element={<Tasks api={api} session={session} view="documents" />} />
        <Route path="/instructions" element={<Navigate to={{ pathname: '/tasks', search }} replace />} />
        <Route path="/reports" element={<Navigate to={{ pathname: '/tasks/documents', search }} replace />} />
        <Route path="/budget" element={network || regional || officeManager ? <BudgetView api={api} session={session} /> : redirect} />
        <Route path="/" element={network ? <MonitoringView api={api} /> : redirect} />
        <Route path="/access" element={admin ? <AdminAccounts api={api} /> : redirect} />
        <Route path="/settings" element={admin ? <AdminCatalog api={api} /> : redirect} />
        <Route path="/heat-import" element={admin || operator && session.office_id
          ? <HeatImport api={api} officeId={operator ? session.office_id! : undefined} /> : redirect} />
        <Route path="/offices" element={network || regional ? <OfficeRegistry api={api} session={session} /> : redirect} />
        <Route path="/offices/:officeId" element={network || regional || officeManager ? <LiveOffice key={pathname} api={api} session={session} /> : redirect} />
        <Route path="/my-office" element={officeManager && session.office_id ? <Navigate to={{ pathname: officeUrl(session.office_id), search }} replace /> : redirect} />
        <Route path="/my-region" element={regional && session.region_id ? <MonitoringView api={api} regionId={session.region_id} regional /> : redirect} />
        <Route path="/regions/:regionId" element={<RegionRoute api={api} session={session} home={home} />} />
        <Route path="/regions/:regionId/offices/:officeId" element={network || regional ? <LegacyOffice /> : redirect} />
        <Route path="/calendar" element={<Navigate to={{ pathname: '/tasks/calendar', search }} replace />} />
        <Route path="/work" element={<Navigate to={{ pathname: '/tasks/calendar', search }} replace />} />
        <Route path="/readings" element={session.role === 'operator' && session.office_id ? <LiveReadings api={api} officeId={session.office_id} /> : redirect} />
        <Route path="/compare" element={network || regional ? <LiveComparison api={api} regionId={session.region_id ?? undefined} /> : redirect} />
        <Route path="*" element={<UnknownPage home={home} />} />
      </Routes>
    </main>
  </div>
}

export default function App() {
  const [session, setSession] = useState(readSession)
  const [expired, setExpired] = useState(false)
  const manualLogout = useRef(false)
  const { pathname, search, state } = useLocation()

  const actions = useMemo(() => ({
    logout: () => { manualLogout.current = true; setExpired(false); setSession(null) },
    expire: () => {
      setExpired(true)
      setSession((current) => current?.access_token === session?.access_token ? null : current)
    },
  }), [session])

  useEffect(() => {
    try {
      if (session) sessionStorage.setItem(sessionKey, JSON.stringify(session))
      else sessionStorage.removeItem(sessionKey)
    } catch { /* In-memory session still works if storage is denied. */ }
    if (!session) return
    const expiry = setTimeout(actions.expire, Math.max(0, Date.parse(session.expires_at) - Date.now()))
    return () => clearTimeout(expiry)
  }, [session, actions])

  if (!session) return pathname === '/login'
    ? <Login expired={expired} onLogin={(next) => { manualLogout.current = false; setExpired(false); setSession(next) }} />
    : <Navigate to="/login" state={manualLogout.current ? null : { from: pathname + search }} replace />

  if (pathname === '/login') {
    const manager = ['network_manager', 'regional_manager', 'office_manager'].includes(session.role)
    const previous = typeof state?.from === 'string' ? state.from : ''
    const allowed = /^\/(?:tasks(?:\/(?:calendar|documents))?|calendar|work|reports)(?:\?|$)/.test(previous) || manager && /^\/(?:instructions(?:\?|$)|offices\/[^/]+|regions\/[^/]+|suppliers(?:\?|$))/.test(previous)
    const from = allowed ? previous : navigation[session.role][0].path
    return <Navigate replace to={from} />
  }
  return <Authenticated key={session.access_token} session={session} onLogout={actions.logout} onExpired={actions.expire} />
}
