import { Filters } from './legacy-filters'
import { ArrowLeft, ChevronRight, ClipboardCheck, Map as MapIcon, MailCheck, Minus, Plus, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent, PointerEvent } from 'react'
import {
  count, coverage, dateLabel, getNetworkSummary, getSlice, millionRubles, officePath,
  officeKey, quantity, regionPath, regionsGeometry, regionStatusLabel, resources, rubles,
} from './domain'
import type { FilterChange, Office, Region, Resource, Role, Slice } from './domain'
import { AppLink, Badge, Dialog, Empty, MapNote, PageTitle, PanelHeading, Summary } from './ui'
import { lastDay, requestStatus } from './workflow'
import type { DemoState } from './workflow'

type ChangeFilter = (selection: FilterChange) => void

const colors = [
  ['high', 'Требует внимания / высокий потенциал'],
  ['watch', 'Требует внимания'],
  ['ok', 'В пределах критерия'],
  ['none', 'Недостаточно данных'],
] as const

function RegionStatus({ region }: { region: Region }) {
  const tone = { high: 'red', watch: 'yellow', ok: 'green', none: 'gray' } as const
  return <Badge tone={tone[region.status]}>{regionStatusLabel[region.status]}</Badge>
}

function OfficeStatus({ office }: { office: Office }) {
  return <Badge tone={office.status}>{office.status === 'red' ? 'Приоритет' : 'Стоит проверить'}</Badge>
}

function NetworkMap({ regions }: { regions: Region[] }) {
  const [tip, setTip] = useState<{ id: string; x: number; y: number } | null>(null)
  const [zoom, setZoom] = useState(1)
  const byId = new Map(regions.map((region) => [region.id, region]))
  const hovered = tip && byId.get(tip.id)
  const width = 884 / zoom
  const height = 540 / zoom

  function showTip(id: string, target: Element, x: number, y: number) {
    const bounds = target.closest('.map-viewport')?.getBoundingClientRect()
    if (!bounds) return
    setTip({
      id,
      x: Math.max(8, Math.min(x - bounds.left + 14, bounds.width - 267)),
      y: Math.max(8, Math.min(y - bounds.top + 12, bounds.height - 124)),
    })
  }

  function handleMove(id: string, event: PointerEvent<SVGPathElement>) {
    if (event.pointerType !== 'touch') showTip(id, event.currentTarget, event.clientX, event.clientY)
  }

  function changeZoom(level: number) {
    setTip(null)
    setZoom(level)
  }

  return <section className="panel network-map" aria-label="Карта регионов">
    <PanelHeading title="Карта регионов" subtitle="Статус по расчётному потенциалу снижения платежей" end={<MapIcon size={19} className="blue-icon" />} />
    <div className="map-viewport">
      <svg className="country-map" viewBox={`${(884 - width) / 2} ${(540 - height) / 2} ${width} ${height}`} aria-label="Регионы России">
        {regionsGeometry.map((shape) => {
          const region = byId.get(shape.id)
          if (!region) return null
          const label = `${region.name}. ${regionStatusLabel[region.status]}. Потенциал: ${rubles(region.potential)}. Покрытие: ${coverage(region.assessed, region.officesTotal)}.`
          return <AppLink
            to={regionPath(region.id)}
            key={region.id}
            aria-label={label}
            data-region={region.id}
            data-status={region.status}
            className="map-region"
            onBlur={() => setTip(null)}
            onFocus={(event) => {
              const point = event.currentTarget.getBoundingClientRect()
              showTip(region.id, event.currentTarget, point.left + point.width / 2, point.top + point.height / 2)
            }}
          >
            <path className={`region-fill region-fill--${region.status}`} d={shape.path} transform={`translate(${shape.x} ${shape.y})`} onPointerMove={(event) => handleMove(region.id, event)} onPointerLeave={() => setTip(null)} />
          </AppLink>
        })}
      </svg>
      {hovered && tip && <div className="map-tooltip" role="tooltip" style={{ left: tip.x, top: tip.y }}>
        <strong>{hovered.name}</strong>
        <span>Потенциал: {rubles(hovered.potential)}</span>
        <span>Покрытие оценкой: {coverage(hovered.assessed, hovered.officesTotal)}</span>
        <RegionStatus region={hovered} />
      </div>}
      <div className="map-controls" aria-label="Масштаб карты">
        <button title="Приблизить" aria-label="Приблизить" disabled={zoom >= 1.75} onClick={() => changeZoom(zoom + .25)}><Plus size={17} /></button>
        <button title="Отдалить" aria-label="Отдалить" disabled={zoom <= 1} onClick={() => changeZoom(zoom - .25)}><Minus size={17} /></button>
        <button title="Сбросить масштаб" aria-label="Сбросить масштаб" disabled={zoom === 1} onClick={() => changeZoom(1)}><RotateCcw size={15} /></button>
      </div>
    </div>
    <div className="map-legend">{colors.map(([tone, label]) => <span key={tone}><i className={`legend-swatch region-fill--${tone}`} />{label}</span>)}</div>
  </section>
}

export function NetworkOverview({ slice, onFilter }: { slice: Slice; onFilter: ChangeFilter }) {
  const data = getNetworkSummary(slice.regions)
  const [pane, setPane] = useState<'map' | 'ranking'>('map')
  return <>
    <PageTitle title="Мониторинг сети" context={`${resources[slice.resource].name} / ${slice.dates}`}>
      <Filters period={slice.period} resource={slice.resource} change={onFilter} />
    </PageTitle>
    <Summary metrics={[
      { label: 'Начисления', value: millionRubles(data.billed), hint: `За ${slice.dates}`, id: 'billed' },
      { label: 'Потенциал снижения платежей', value: data.potential === null ? rubles(null) : millionRubles(data.potential), hint: 'Оценка для оплаты по счётчику', id: 'potential' },
      { label: 'Регионов требуют внимания', value: count(data.attention), id: 'attention-count' },
      { label: 'Покрытие оценкой', value: coverage(data.assessed, data.total), hint: `${count(data.assessed)} из ${count(data.total)} отделений`, id: 'coverage' },
    ]} />
    <div className="section-tabs network-tabs" aria-label="Представление сети">
      <button aria-pressed={pane === 'map'} onClick={() => setPane('map')}>Карта</button>
      <button aria-pressed={pane === 'ranking'} onClick={() => setPane('ranking')}>Рейтинг регионов</button>
    </div>
    <div className="network-layout" data-pane={pane}>
      <NetworkMap key={`${slice.period}/${slice.resource}`} regions={slice.regions} />
      <section className="panel region-ranking" aria-label="Рейтинг регионов">
        <PanelHeading title="Регионы с наибольшим потенциалом снижения платежей" subtitle="По убыванию расчётной суммы" />
        {data.top.length ? <ol className="ranking-list">{data.top.map((region, index) => <li key={region.id}>
          <AppLink to={regionPath(region.id)} className="ranking-item" data-rank-region={region.id}>
            <span className="rank">{index + 1}</span>
            <span className="rank-name"><strong>{region.name}</strong><span>{region.deviations} с отклонениями <span className="row-separator">/</span> Оценка у {coverage(region.assessed, region.officesTotal)}</span></span>
            <strong className="rank-amount">{rubles(region.potential)}</strong><ChevronRight size={17} className="row-chevron" />
          </AppLink>
        </li>)}</ol> : <Empty title="Регионов с расчётным потенциалом нет" description="Выберите другой период или ресурс." />}
        <div className="ranking-footer"><MapNote>Выберите регион на карте или в рейтинге</MapNote></div>
      </section>
    </div>
  </>
}

function RegionalMap({ region }: { region: Region }) {
  const geography = regionsGeometry.find((entry) => entry.id === region.id)
  const positions: { x: number; y: number }[] = []
  const offsets = [[0, 0], [-16, -20], [18, 19], [23, -14], [-24, 15], [0, 31], [30, 0]]
  const markers = region.offices.map((office) => {
    const options = offsets.map(([dx, dy]) => ({ x: office.x + dx, y: office.y + dy }))
    const position = options.find((point) => positions.every((previous) => Math.hypot(point.x - previous.x, point.y - previous.y) >= 25)) ?? options[0]
    positions.push(position)
    return { office, ...position }
  })
  return <section className="panel">
    <PanelHeading title="Отделения на карте" end={<MapIcon size={18} className="blue-icon" />} />
    <div className="regional-map">
      <svg viewBox="0 0 420 435" aria-label={`Отделения на карте: ${region.name}`}>
        {geography?.outline && <path d={geography.outline} className="region-outline" />}
        {markers.map(({ office, x, y }, index) => {
          return <AppLink className="office-pin" key={office.id} to={officePath(region.id, office.id)} aria-label={`${office.city}, ОПС ${office.id}`}>
            {Math.hypot(x - office.x, y - office.y) > 0 && <line x1={office.x} y1={office.y} x2={x} y2={y} className="pin-guide" />}
            <g transform={`translate(${x} ${y})`}>
              <circle className="pin-halo" r="15" />
              <circle className={`pin-center pin--${office.status}`} r="10" /><text className="pin-index" textAnchor="middle" dy=".35em">{index + 1}</text>
              <title>{office.city}, ОПС {office.id} / +{office.delta}%</title>
            </g>
          </AppLink>
        })}
      </svg>
    </div>
    <div className="regional-legend"><Badge tone="red">Приоритет</Badge><Badge tone="yellow">Стоит проверить</Badge></div>
  </section>
}

function OfficeRows({ region, resource, showIndex }: { region: Region; resource: Resource; showIndex?: boolean }) {
  const { unit } = resources[resource]
  return <div className="table-scroll">
    <table className="data-table offices-table">
      <thead><tr><th>Отделение</th><th>Факт, {unit}</th><th>Модель, {unit}</th><th>Отклонение</th><th>Потенциал</th><th>Статус</th><th><span className="sr-only">Переход</span></th></tr></thead>
      <tbody>{region.offices.map((office, index) => <tr key={office.id}>
        <td><AppLink to={officePath(region.id, office.id)} className="indexed-office">{showIndex && <span className="office-index" aria-hidden="true">{index + 1}</span>}<span className="cell-title"><strong>{office.city}</strong><span>ОПС {office.id}</span><span className="office-mobile-status">{office.status === 'red' ? 'Приоритет' : 'Стоит проверить'}</span></span></AppLink></td>
        <td>{quantity(office.actual)}</td><td>{quantity(office.expected)}</td>
        <td className={office.status === 'red' ? 'text-red' : 'text-yellow'}>+{office.delta}%</td><td>{rubles(office.potential)}</td>
        <td><OfficeStatus office={office} /></td>
        <td><AppLink className="icon-button" to={officePath(region.id, office.id)} aria-label={`Открыть ОПС ${office.id}`}><ChevronRight size={17} /></AppLink></td>
      </tr>)}</tbody>
    </table>
  </div>
}

export function RegionalOverview({ slice, region, role, onFilter }: { slice: Slice; region: Region; role: Role; onFilter: ChangeFilter }) {
  return <>
    <div className="breadcrumbs">
      {role === 'network' ? <><AppLink to="/"><ArrowLeft size={15} /> Мониторинг сети</AppLink><ChevronRight size={13} /><span>{region.name}</span></> : <span>Мой регион</span>}
    </div>
    <PageTitle title={region.name} context={`${resources[slice.resource].name} / ${slice.dates}`}>
      <Filters period={slice.period} resource={slice.resource} change={onFilter} />
    </PageTitle>
    <Summary metrics={[
      { label: 'Начисления', value: rubles(region.billed), hint: 'За выбранный период' },
      { label: 'Потенциал снижения платежей', value: rubles(region.potential), hint: region.potential === null ? 'Недостаточно данных для расчёта' : 'Оценка для оплаты по счётчику' },
      { label: 'Отделений с отклонениями', value: region.status === 'none' ? '—' : count(region.deviations), hint: `Из ${count(region.officesTotal)} отделений` },
      { label: 'Покрытие оценкой', value: coverage(region.assessed, region.officesTotal), hint: `${region.assessed} из ${region.officesTotal} отделений` },
    ]} />
    {region.offices.length > 0 ? <div className="regional-layout">
      <RegionalMap region={region} />
      <section className="panel">
        <PanelHeading title="Отделения с отклонениями" subtitle="Факт, отклонение и оценка снижения платежей" end={<span className="panel-context">Показано {region.offices.length} из {region.deviations}</span>} />
        <OfficeRows region={region} resource={slice.resource} showIndex />
      </section>
    </div> : <section className="panel">
      <PanelHeading title="Отделения с отклонениями" end={<RegionStatus region={region} />} />
      <Empty title={region.status === 'none' ? 'Недостаточно данных' : 'Отклонений за период нет'} description={region.status === 'none' ? 'Для выбранного периода и ресурса пока мало данных. Проверьте другой срез или вернитесь к обзору.' : 'В этом срезе у оценённых отделений нет отклонений, требующих проверки.'} />
    </section>}
    <footer className="data-footer"><span>Период данных — {slice.dates}</span></footer>
  </>
}

function TrendChart({ office, slice }: { office: Office; slice: Slice }) {
  if (!office.actualSeries.length || !office.expectedSeries.length) return <Empty title="Нет данных для графика" description="Нет расхода по интервалам за выбранный период." />
  const maxValue = Math.max(...office.actualSeries, ...office.expectedSeries)
  const gridUnit = maxValue > 10 ? 100 : 1
  const step = Math.max(gridUnit, Math.ceil(maxValue / 4 / gridUnit) * gridUnit)
  const limit = step * 4
  const point = (value: number, i: number) => [65 + i * 193, 26 + (1 - value / limit) * 180]
  const line = (series: number[]) => series.map((value, i) => point(value, i).join(',')).join(' ')
  const labels = ['01–08', '09–15', '16–22', slice.period.endsWith('01') ? '23–31' : '23–28']
  const unit = resources[slice.resource].unit
  return <>
    <div className="chart-key"><span><i />Факт</span><span><i className="expected-key" />Ожидаемый расход</span></div>
    <svg className="trend-chart" viewBox="0 0 680 235" role="img" aria-label={`Фактический и ожидаемый расход за четыре интервала, ${unit}`}>
      {Array.from({ length: 5 }, (_, i) => {
        const y = 26 + i * 45
        return <g key={i}><path d={`M55 ${y}H660`} className="chart-grid" /><text x="45" y={y + 4} textAnchor="end">{quantity(limit - i * step)}</text></g>
      })}
      <polyline points={line(office.expectedSeries)} className="chart-expected" />
      <polyline points={line(office.actualSeries)} className="chart-actual" />
      {office.actualSeries.map((value, i) => {
        const [x, y] = point(value, i)
        return <g key={i}><circle cx={x} cy={y} r="4" className="chart-point"><title>{labels[i]}: {quantity(value)} {unit} (факт)</title></circle><text x={x} y="229" textAnchor="middle">{labels[i]}</text></g>
      })}
    </svg>
  </>
}

export function OfficeDetail({ slice, region, office, state, canManage, onRequest, onAssign }: {
  slice: Slice; region: Region; office: Office; state: DemoState; canManage: boolean;
  onRequest: () => void; onAssign: (due: string) => void;
}) {
  const [dialog, setDialog] = useState<'request' | 'assign' | null>(null)
  const key = officeKey(slice, region.id, office.id)
  const request = state.requests.find((item) => item.key === key)
  const task = state.tasks.find((item) => item.key === key)
  const unit = resources[slice.resource].unit
  const dates = slice.dates
  const heat = slice.resource === 'heat'
  const water = slice.resource === 'water'
  const baseline = heat ? 'В рабочей оценке учитывают наружную температуру и отапливаемую площадь.' : water
    ? 'В рабочей оценке учитывают режим работы и посещаемость.' : 'В рабочей оценке учитывают график работы и площадь отделения.'
  const hypothesis = heat ? 'Возможен сбой режима отопления' : water ? 'Возможны утечка или расход вне графика' : 'Возможна лишняя нагрузка оборудования'
  const action = heat ? 'Если показание верно, инженер проверит температуру и настройки отопления.' : water
    ? 'После сверки показаний проверьте водомерный узел, сантехнику и расход в нерабочие часы.'
    : 'Проверьте график работы оборудования и нагрузку вне рабочих часов.'
  const otherSlice = getSlice(slice.period === '2026-01' ? '2026-02' : '2026-01', slice.resource)
  const otherOffice = otherSlice.regions.find((item) => item.id === region.id)?.offices.find((item) => item.id === office.id)
  const defaultDue = slice.period.endsWith('01') ? '2026-02-03' : '2026-03-03'

  function assign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const due = new FormData(event.currentTarget).get('due')
    if (typeof due !== 'string' || !due) return
    onAssign(due)
    setDialog(null)
  }

  return <>
    <Summary metrics={[
      { label: 'Фактический расход', value: `${quantity(office.actual)} ${unit}`, hint: 'За выбранный период' },
      { label: 'Ожидаемый расход', value: `${quantity(office.expected)} ${unit}`, hint: 'Расчётный ориентир' },
      { label: 'Отклонение', value: `+${office.delta}%`, hint: office.status === 'red' ? 'Приоритетная проверка' : 'Стоит проверить' },
      { label: 'Потенциал снижения платежей', value: rubles(office.potential), hint: 'Оплата по счётчику' },
    ]} />
    <div className="detail-layout">
      <section className="panel">
        <PanelHeading title={`Расход ${resources[slice.resource].caption}, ${unit}`} subtitle={`Факт и ожидаемый расход по интервалам / ${dates}`} />
        <div className="plot"><TrendChart office={office} slice={slice} /></div>
        <div className="panel-body chart-explanation"><h3>Как рассчитано ожидание</h3><p>{baseline} Здесь показан расчётный ориентир из демонстрационного набора.</p></div>
        {task?.result && <div className="panel-body chart-explanation">
          <h3>Проверка результата</h3>
          {otherOffice ? <p>{otherSlice.dates}: отклонение от ожидаемого расхода {otherOffice.delta > 0 ? '+' : ''}{otherOffice.delta}%. Расход и платежи после работы требуют отдельного подтверждения.</p> : <p>Для этого отделения пока нет оценки за другой период.</p>}
        </div>}
      </section>
      <section className="panel">
        <PanelHeading title="Гипотезы и действия" subtitle="Проверьте показания и условия работы оборудования" />
        <div className="hypothesis">
          <h3>Возможная ошибка показания</h3>
          <p>Сверьте запись за {dateLabel(lastDay(slice))} с журналом или снимком счётчика.</p>
          {request ? <Badge tone={request.status === 'pending' ? 'yellow' : 'green'}>{requestStatus[request.status]}</Badge>
            : canManage && <button type="button" className="button button-primary" onClick={() => setDialog('request')}><MailCheck size={16} />Запросить подтверждение</button>}
          {request?.status === 'corrected' && <p className="small-note">Расход в сводке взят из исходного демонстрационного среза.</p>}
        </div>
        <div className="hypothesis">
          <h3>{hypothesis}</h3>
          <p>{action}</p>
          {task ? <>
            <Badge tone={task.result ? 'green' : 'blue'}>{task.result ? 'Проверка выполнена' : `Проверка назначена до ${dateLabel(task.due)}`}</Badge>
            {task.result && <p className="recorded-result">{task.result}</p>}
          </> : canManage && <button type="button" className="button" onClick={() => setDialog('assign')}><ClipboardCheck size={16} />Назначить проверку</button>}
        </div>
      </section>
    </div>
    {dialog === 'request' && <Dialog title="Запросить подтверждение?" onClose={() => setDialog(null)}>
      <p>Сотрудник получит запрос на сверку показания за {dateLabel(lastDay(slice))} для ОПС {office.id}.</p>
      <div className="dialog-actions"><button type="button" className="button" onClick={() => setDialog(null)}>Отмена</button><button type="button" className="button button-primary" onClick={() => { onRequest(); setDialog(null) }}>Отправить запрос</button></div>
    </Dialog>}
    {dialog === 'assign' && <Dialog title="Назначить проверку" onClose={() => setDialog(null)}>
      <form className="form" onSubmit={assign}>
        <p>Инженер региона получит задание для ОПС {office.id} и основание для проверки.</p>
        <label>Срок проверки<input type="date" name="due" defaultValue={defaultDue} required /></label>
        <div className="dialog-actions"><button type="button" className="button" onClick={() => setDialog(null)}>Отмена</button><button className="button button-primary">Назначить инженеру</button></div>
      </form>
    </Dialog>}
  </>
}
