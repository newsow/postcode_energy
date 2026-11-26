import { Filters } from './legacy-filters'
import { ArrowLeft, Building2, ChevronRight, GitCompareArrows, MapPin, Search } from 'lucide-react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  count, dateLabel, demoOffice, demoRegion, getSlice, officePath, periods, quantity, regionPath, regionsGeometry, resources, rubles,
} from './domain'
import type { FilterChange, Office, Period, Resource, Slice } from './domain'
import dsExample from './data/demo-145.json'
import { AppLink, Badge, Empty, PageTitle, PanelHeading } from './ui'

export interface OfficeProfile {
  id: string
  regionId: string
  city: string
  address: string | null
  type: 'Городское' | 'Поселковое'
  placement: 'Отдельно стоящее' | 'Встроенное помещение'
  area: number | null
  heatedArea: number | null
  floors: number | null
  hours: string
  manager: string
  engineer: string
  scope: 'Отделение' | 'Здание'
  heatLoad: 'Только отопление' | 'Отопление и ГВС'
  payment: 'По счётчику' | 'Фиксированный платёж'
  timezone: string
}

const regionNames = new Map(regionsGeometry.map((region) => [region.id, region.name]))
const ref = (region: string, office: string) => `${region}/${office}`
const dataTypeLabel = 'Демонстрационные характеристики'
const selectPeriods = Object.entries(periods)
const specificNumber = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 3 })
const regionOptions = [...regionNames].sort(([, a], [, b]) => a.localeCompare(b, 'ru'))
const profileRecords = new Map<string, OfficeProfile>()

for (const period of Object.keys(periods) as Period[]) {
  for (const resource of Object.keys(resources) as Resource[]) {
    for (const region of getSlice(period, resource).regions) {
      for (const office of region.offices) {
        const key = ref(region.id, office.id)
        if (profileRecords.has(key)) continue
        const seed = Number(office.id.slice(-3)) || 38
        const isDemo = office.id === demoOffice && region.id === demoRegion
        const area = isDemo ? 250 : 112 + seed % 140
        const separate = isDemo || seed % 3 !== 0
        profileRecords.set(key, {
          id: office.id, regionId: region.id, city: office.city, address: `ул. Почтовая, ${isDemo ? 12 : 7 + seed % 68}`,
          area, heatedArea: isDemo ? 250 : area - 8 - seed % 12,
          floors: separate ? 1 + seed % 2 : 1, type: seed % 5 === 0 ? 'Поселковое' : 'Городское',
          placement: separate ? 'Отдельно стоящее' : 'Встроенное помещение',
          hours: isDemo ? 'Пн–пт 09:00–19:00, сб 10:00–16:00' : 'Пн–пт 09:00–18:00',
          manager: 'Руководитель отделения', engineer: 'Инженер филиала', scope: 'Отделение',
          heatLoad: 'Только отопление', payment: 'По счётчику',
          timezone: ({ SVE: 'Asia/Yekaterinburg', PER: 'Asia/Yekaterinburg', TYU: 'Asia/Yekaterinburg', NVS: 'Asia/Novosibirsk', KYA: 'Asia/Krasnoyarsk', KEM: 'Asia/Novokuznetsk', IRK: 'Asia/Irkutsk', SA: 'Asia/Yakutsk', KHA: 'Asia/Vladivostok', PRI: 'Asia/Vladivostok' } as Record<string, string>)[region.id] ?? 'Europe/Moscow',
        })
      }
    }
  }
}

const murmansk = profileRecords.get(ref(demoRegion, demoOffice))!
profileRecords.set(ref(demoRegion, 'demo-145'), { ...murmansk, id: 'demo-145', address: null, timezone: dsExample.timezone })
profileRecords.set(ref(demoRegion, '183032'), {
  ...murmansk, id: '183032', address: 'ул. Северная, 24', area: 124, heatedArea: null, floors: 1,
  placement: 'Встроенное помещение', scope: 'Здание', heatLoad: 'Отопление и ГВС', payment: 'Фиксированный платёж',
})

const profiles = [...profileRecords.values()].sort((a, b) => a.city.localeCompare(b.city, 'ru') || a.id.localeCompare(b.id))
const profilesFor = (region: string) => profiles.filter((office) => office.regionId === region)

export const getProfile = (region: string, office: string) => profileRecords.get(ref(region, office))
export const officeDisplayId = (id: string) => id === 'demo-145' ? 'Демо-объект 145' : `ОПС ${id}`

function observation(slice: Slice, office?: OfficeProfile): Office | undefined {
  return office && slice.regions.find((r) => r.id === office.regionId)?.offices.find((item) => item.id === office.id)
}

function missingReason(office: OfficeProfile, resource: Resource) {
  if (resource === 'heat' && office.scope !== 'Отделение') return 'Прибор учитывает расход здания. Отдельный расход отделения неизвестен.'
  if (resource === 'heat' && office.heatLoad !== 'Только отопление') return 'Расход на отопление и горячую воду учтён вместе.'
  if (resource === 'heat' && !office.heatedArea) return 'Для сравнения не хватает отапливаемой площади.'
  return 'В выбранном периоде нет оценки по этому ресурсу.'
}

function areaText(area: number | null) { return area === null ? 'Не указана' : `${quantity(area)} м²` }

function RegionSelect({ label, selected, onChange, regionId }: {
  label: string; selected: string; onChange: (id: string) => void; regionId?: string;
}) {
  return <label className="field-control"><span>{label}</span><select aria-label={label} value={selected} onChange={(event) => onChange(event.target.value)} disabled={!!regionId}>
    {(regionId ? regionOptions.filter(([id]) => id === regionId) : regionOptions).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
  </select></label>
}

export function OfficeCatalog({ slice, regionId, onFilter }: { slice: Slice; regionId?: string; onFilter: (selection: FilterChange) => void }) {
  const [params, setParams] = useSearchParams()
  const selected = params.get('catalogRegion') ?? demoRegion
  const [query, setQuery] = useState('')
  const [type, setType] = useState('')
  const region = regionId ?? (regionNames.has(selected) ? selected : demoRegion)

  function selectRegion(id: string) {
    const next = new URLSearchParams(window.location.search)
    next.set('catalogRegion', id)
    setParams(next)
  }
  const search = query.trim().toLocaleLowerCase('ru-RU')
  const list = profilesFor(region).filter((office) => (!type || type === office.type) &&
    `${office.id} ${office.city} ${office.address ?? ''}`.toLocaleLowerCase('ru-RU').includes(search))
  const unit = resources[slice.resource].unit
  return <>
    <PageTitle title="Отделения" context="Реестр почтовых отделений">
      <AppLink to="/compare" className="button" query={{ compareRegion: region }}><GitCompareArrows size={16} />Сравнить</AppLink>
      <Filters period={slice.period} resource={slice.resource} change={onFilter} />
    </PageTitle>
    <div className="panel directory">
      <div className="directory-filters">
        <RegionSelect label="Регион" selected={region} onChange={selectRegion} regionId={regionId} />
        <label className="field-control"><span>Тип отделения</span><select value={type} onChange={(event) => setType(event.target.value)}><option value="">Все типы</option><option>Городское</option><option>Поселковое</option></select></label>
        <label className="field-control search-field"><span>Поиск отделения</span><span><Search size={16} /><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Индекс, город или адрес" /></span></label>
      </div>
      <div className="directory-heading"><div><h2>{regionNames.get(region)}</h2><p>Откройте отделение, чтобы посмотреть его паспорт и аналитику.</p></div><span>{count(list.length)} в реестре</span></div>
      <div className="directory-list" key={region} tabIndex={0} aria-label="Список отделений">
        {list.length ? <table className="data-table directory-table">
          <thead><tr><th>Отделение и адрес</th><th>Тип / размещение</th><th>Площадь</th><th>Расход, {unit}</th><th>Статус оценки</th><th aria-label="Открыть" /></tr></thead>
          <tbody>{list.map((office) => {
            const obs = observation(slice, office)
            return <tr key={office.id}>
              <td><AppLink className="cell-title" to={officePath(region, office.id)}><strong>{officeDisplayId(office.id)} / {office.city}</strong><span>{office.address ?? 'Адрес не указан'}</span></AppLink></td>
              <td>{office.type}<small>{office.placement}</small></td><td>{areaText(office.area)}</td>
              <td>{obs ? quantity(obs.actual) : '—'}</td><td>{obs ? <Badge tone={obs.status}>{obs.status === 'red' ? 'Приоритет' : 'Стоит проверить'}</Badge> : <Badge tone="gray">Нет оценки</Badge>}</td>
              <td><AppLink className="icon-button" to={officePath(region, office.id)} aria-label={`Открыть ${officeDisplayId(office.id)}`}><ChevronRight size={17} /></AppLink></td>
            </tr>
          })}</tbody>
        </table> : <Empty title="Отделения не найдены" description={profilesFor(region).length ? 'Измените запрос или тип отделения.' : 'Для этого региона пока нет карточек в демонстрационном реестре.'} />}
      </div>
    </div>
  </>
}

function Passport({ office }: { office: OfficeProfile }) {
  const groups: { title: string; rows: [string, string][] }[] = [
    { title: 'Здание и режим работы', rows: [
      ['Почтовый индекс', office.id === 'demo-145' ? 'Не указан' : office.id], ['Адрес', office.address ? `г. ${office.city}, ${office.address}` : 'Не указан'],
      ['Тип отделения', office.type], ['Размещение', office.placement], ['Площадь', areaText(office.area)], ['Отапливаемая площадь', areaText(office.heatedArea)],
      ['Этажность', office.floors?.toString() ?? 'Не указана'], ['Режим работы', office.hours], ['Часовой пояс', office.timezone],
    ] },
    { title: 'Учёт и ответственные', rows: [
      ['Граница учёта тепла', office.scope], ['Состав тепловой нагрузки', office.heatLoad], ['Тип оплаты', office.payment],
      ['Ответственный за отделение', office.manager], ['Ответственный за эксплуатацию', office.engineer], ['Фото отделения', 'Не загружено'],
    ] },
  ]
  return <div className="passport-grid">{groups.map(({ title, rows }) => <section className="panel" key={title}>
    <PanelHeading title={title} subtitle={dataTypeLabel} />
    <dl className="passport-fields">{rows.map(([term, value]) => <div key={term}><dt>{term}</dt><dd>{value}</dd></div>)}</dl>
  </section>)}</div>
}

function Exemplar() {
  return <section className="panel">
    <PanelHeading title="Пример расчёта DS по отоплению" subtitle={`Интервал [${dateLabel(dsExample.period_start)}, ${dateLabel(dsExample.period_end_exclusive)}) / ${dsExample.timezone}`} />
    <dl className="passport-fields">
      <div><dt>Измеренный расход</dt><dd>{quantity(dsExample.actual_consumption)} Гкал</dd></div>
      <div><dt>Ожидание и диапазон</dt><dd>{quantity(dsExample.expected_consumption)} Гкал / {quantity(dsExample.expected_consumption_lower)}–{quantity(dsExample.expected_consumption_upper)} Гкал</dd></div>
      <div><dt>Отклонение</dt><dd>+{quantity(dsExample.deviation_consumption)} Гкал (+{quantity(dsExample.deviation_pct)}%)</dd></div>
      <div><dt>Экономический эффект</dt><dd>{rubles(dsExample.potential_payment_savings_rub)}</dd></div>
      <div><dt>Модель</dt><dd>Базовая / {dsExample.model_version}</dd></div>
      <div><dt>Полнота учёта за интервал</dt><dd>{quantity(dsExample.data_completeness * 100)}%</dd></div>
      <div><dt>Гипотеза</dt><dd>{dsExample.hypotheses[0].description}. {dsExample.hypotheses[0].recommended_action}.</dd></div>
      <div><dt>Основания</dt><dd>{dsExample.hypotheses[0].evidence.join('. ')}.</dd></div>
    </dl>
    <p className="panel-foot">Расход за весь интервал известен по двум накопительным показаниям. Распределение по дням недоступно.</p>
  </section>
}

export function OfficeCard({ profile, slice, onFilter, children }: {
  profile: OfficeProfile; slice: Slice; onFilter: (selection: FilterChange) => void; children?: ReactNode;
}) {
  const [tab, setTab] = useState<'analysis' | 'passport'>('analysis')
  return <>
    <div className="breadcrumbs">
      <AppLink to="/offices" query={{ catalogRegion: profile.regionId }}><ArrowLeft size={15} /> Отделения</AppLink><ChevronRight size={13} />
      <AppLink to={regionPath(profile.regionId)}>{regionNames.get(profile.regionId)}</AppLink><ChevronRight size={13} /><span>{officeDisplayId(profile.id)}</span>
    </div>
    <PageTitle title={`${officeDisplayId(profile.id)} / ${profile.city}`} context={`${resources[slice.resource].name} / ${slice.dates}`}>
      <AppLink to="/compare" className="button" query={{ compareRegion: profile.regionId, compareOffice: profile.id }}><GitCompareArrows size={16} />Сравнить</AppLink>
      <Filters period={slice.period} resource={slice.resource} change={onFilter} />
    </PageTitle>
    <section className="panel office-identity" aria-label="Сведения об отделении">
      <div className="office-address"><Building2 size={20} /><div><strong>{profile.address ? `г. ${profile.city}, ${profile.address}` : profile.city}</strong><span>{profile.type} / {profile.placement}</span></div></div>
      <div><span>Площадь</span><strong>{areaText(profile.area)}</strong></div><div><span>Режим работы</span><strong>{profile.hours}</strong></div>
      <div><span>Учёт / оплата</span><strong>{profile.scope} / {profile.payment}</strong></div>
    </section>
    <div className="section-tabs" aria-label="Разделы карточки">
      <button aria-pressed={tab === 'analysis'} onClick={() => setTab('analysis')}>Аналитика</button>
      <button aria-pressed={tab === 'passport'} onClick={() => setTab('passport')}>Паспорт отделения</button>
    </div>
    {tab === 'passport' ? <Passport office={profile} /> : children ?? <>
      <section className="panel"><Empty title="Нет оценки за выбранный период" description={missingReason(profile, slice.resource)} />
        {profile.payment === 'Фиксированный платёж' && <p className="panel-foot">При неизменном договоре прямой эффект от снижения расхода — 0 ₽.</p>}
      </section>
      {profile.id === 'demo-145' && slice.resource === 'heat' && <Exemplar />}
    </>}
  </>
}

function OfficeSelect({ label, region, id, onChange }: { label: string; region: string; id: string; onChange: (id: string) => void }) {
  const options = profilesFor(region)
  return <label className="field-control"><span>{label}</span><select aria-label={label} value={id} onChange={(event) => onChange(event.target.value)} disabled={!options.length}>
    {options.length ? options.map((office) => <option key={office.id} value={office.id}>{officeDisplayId(office.id)} / {office.city}</option>) : <option value="">Нет отделений</option>}
  </select></label>
}

function PeriodSelect({ label, period, onChange }: { label: string; period: Period; onChange: (value: Period) => void }) {
  return <label className="field-control"><span>{label}</span><select aria-label={label} value={period} onChange={(event) => onChange(event.target.value as Period)}>
    {selectPeriods.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
  </select></label>
}

export function OfficeComparison({ slice, regionId, onFilter }: { slice: Slice; regionId?: string; onFilter: (selection: FilterChange) => void }) {
  const [params] = useSearchParams()
  const requestedRegion = params.get('compareRegion') ?? demoRegion
  const initialRegion = regionId ?? (regionNames.has(requestedRegion) ? requestedRegion : demoRegion)
  const requestedOffice = params.get('compareOffice') ?? (initialRegion === demoRegion ? demoOffice : '')
  const [left, setLeft] = useState(() => ({
    region: initialRegion, id: getProfile(initialRegion, requestedOffice)?.id ?? profilesFor(initialRegion)[0]?.id ?? '',
  }))
  const [right, setRight] = useState(() => ({
    region: initialRegion,
    id: (profilesFor(initialRegion).find((office) => office.id !== left.id && observation(slice, office)) ?? profilesFor(initialRegion).find((office) => office.id !== left.id))?.id ?? '',
  }))
  const [mode, setMode] = useState<'locations' | 'periods'>('locations')
  const [periodB, setPeriodB] = useState<Period>(slice.period === '2026-01' ? '2026-02' : '2026-01')
  const currentResource = resources[slice.resource]
  const leftOffice = getProfile(left.region, left.id)
  const rightOffice = mode === 'periods' ? leftOffice : getProfile(right.region, right.id)
  const actualPeriodB = mode === 'periods' ? periodB : slice.period
  const leftObs = observation(slice, leftOffice)
  const rightObs = observation(getSlice(actualPeriodB, slice.resource), rightOffice)
  const same = !!leftOffice && leftOffice === rightOffice && slice.period === actualPeriodB
  const periodLabel = (value: Period) => periods[value]
  const eligible = (office: OfficeProfile | undefined, reading: Office | undefined) => !!office && !!reading &&
    (slice.resource !== 'heat' || (office.scope === 'Отделение' && office.heatLoad === 'Только отопление' && !!office.heatedArea))
  const validBoth = eligible(leftOffice, leftObs) && eligible(rightOffice, rightObs) && !same

  const value = (obs: Office | undefined, office: OfficeProfile | undefined, key: 'actual' | 'expected' | 'delta' | 'specific' | 'potential') => {
    if (!obs || !office) return '—'
    if (key === 'actual') return `${quantity(obs.actual)} ${currentResource.unit}`
    if (key === 'expected') return `${quantity(obs.expected)} ${currentResource.unit}`
    if (key === 'delta') return `${obs.delta > 0 ? '+' : ''}${quantity(obs.delta)}%`
    if (key === 'potential') return rubles(obs.potential)
    const area = slice.resource === 'heat' ? office.heatedArea : office.area
    return area ? `${specificNumber.format(obs.actual / area)} ${currentResource.unit}/м²` : '—'
  }
  const metricRows = [
    ['Фактический расход', 'actual'], ['Ожидаемый расход', 'expected'], ['Отклонение от ожидания', 'delta'],
    ['Расход на м²', 'specific'], ['Потенциал снижения платежей', 'potential'],
  ] as const
  const firstIn = (region: string) => (profilesFor(region).find((office) => observation(slice, office)) ?? profilesFor(region)[0])?.id ?? ''
  return <>
    <PageTitle title="Сравнение" context="Один ресурс, два объекта или два периода"><Filters period={slice.period} resource={slice.resource} change={onFilter} resourceOnly={mode === 'periods'} /></PageTitle>
    <div className="section-tabs" aria-label="Способ сравнения">
      <button aria-pressed={mode === 'locations'} onClick={() => setMode('locations')}>Разные отделения</button>
      <button aria-pressed={mode === 'periods'} onClick={() => setMode('periods')}>Одно отделение по периодам</button>
    </div>
    <div className="compare-controls">
      <section className="panel">
        <PanelHeading title={mode === 'locations' ? 'Отделение А' : 'Первый период'} end={<MapPin size={18} className="blue-icon" />} />
        <div className="compare-fields">
          <RegionSelect label="Регион А" selected={left.region} regionId={regionId} onChange={(region) => setLeft({ region, id: firstIn(region) })} />
          <OfficeSelect label="Отделение А" region={left.region} id={left.id} onChange={(id) => setLeft({ ...left, id })} />
          {mode === 'periods' && <PeriodSelect label="Первый период" period={slice.period} onChange={(period) => onFilter({ period })} />}
        </div>
      </section>
      <section className="panel">
        <PanelHeading title={mode === 'locations' ? 'Отделение Б' : 'Второй период'} end={<GitCompareArrows size={18} className="blue-icon" />} />
        <div className="compare-fields">{mode === 'locations' ? <>
          <RegionSelect label="Регион Б" selected={right.region} regionId={regionId} onChange={(region) => setRight({ region, id: firstIn(region) })} />
          <OfficeSelect label="Отделение Б" region={right.region} id={right.id} onChange={(id) => setRight({ ...right, id })} />
        </> : <>
          <PeriodSelect label="Второй период" period={periodB} onChange={setPeriodB} />
          <p>{leftOffice ? `${officeDisplayId(leftOffice.id)} / ${leftOffice.city}` : 'Выберите отделение в первой колонке.'}</p>
        </>}</div>
      </section>
    </div>
    <section className="panel">
      <PanelHeading title="Сравнение показателей" subtitle={`Ресурс: ${currentResource.name}. Периоды: ${periodLabel(slice.period)} / ${periodLabel(actualPeriodB)}.`} />
      <div className="table-scroll"><table className="data-table compare-table">
        <thead><tr><th>Показатель</th><th>{leftOffice ? officeDisplayId(leftOffice.id) : 'А'} / {periodLabel(slice.period)}</th><th>{rightOffice ? officeDisplayId(rightOffice.id) : 'Б'} / {periodLabel(actualPeriodB)}</th></tr></thead>
        <tbody>
          <tr><th scope="row">Город / размещение</th>{[leftOffice, rightOffice].map((office, i) => <td key={i}>{office ? `${office.city} / ${office.placement}` : '—'}</td>)}</tr>
          <tr><th scope="row">Площадь для расчёта</th>{[leftOffice, rightOffice].map((office, i) => <td key={i}>{office ? areaText(slice.resource === 'heat' ? office.heatedArea : office.area) : '—'}</td>)}</tr>
          {metricRows.map(([label, key]) => <tr key={key}><th scope="row">{label}</th><td>{value(leftObs, leftOffice, key)}</td><td>{value(rightObs, rightOffice, key)}</td></tr>)}
        </tbody>
      </table></div>
      <div className="comparison-note">
        {same ? <p>Выбран один объект в одном периоде. Выберите другое отделение или месяц.</p> : <>
          {leftOffice && !eligible(leftOffice, leftObs) && <p><strong>{officeDisplayId(leftOffice.id)}:</strong> {missingReason(leftOffice, slice.resource)}</p>}
          {rightOffice && !eligible(rightOffice, rightObs) && <p><strong>{officeDisplayId(rightOffice.id)}:</strong> {missingReason(rightOffice, slice.resource)}</p>}
          {validBoth && <p>{slice.resource === 'heat'
            ? 'Для разных городов ориентируйтесь на отклонение от ожидаемого расхода. Для рабочего сравнения нужны данные о погоде и отапливаемой площади. Здесь показаны демонстрационные ожидания. Группа аналогов пока не рассчитана.'
            : 'Абсолютный расход зависит от размера, режима работы и посещаемости отделения. Расход на м² и отклонение от ожидания помогают сравнить показатели.'}</p>}
        </>}
      </div>
    </section>
  </>
}
