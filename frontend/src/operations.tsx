import { CalendarDays, ChevronRight, ClipboardCheck, Download, FileUp, Plus, Wrench } from 'lucide-react'
import { useState } from 'react'
import type { FormEvent } from 'react'
import { dateLabel, demoOffice, demoRegion, periods, quantity, resources } from './domain'
import type { Period } from './domain'
import { Badge, Dialog, Empty, PageTitle, PanelHeading, Summary } from './ui'
import { requestStatus } from './workflow'
import type { DemoState, Reading, ReadingRequest, Task } from './workflow'

const meters = { ...resources, water: { name: 'Холодная вода', unit: 'м³' } }
const asReading = (resource: Reading['resource'], date: string, value: number, source: Reading['source']): Reading => ({ id: `${resource}/${date}`, resource, date, value, source })

function readValue(s: string) {
  return /^\d+(?:[,.]\d+)?$/.test(s.trim()) ? Number(s.trim().replace(',', '.')) : Number.NaN
}

function parseCsv(input: string, readings: Reading[]) {
  const lines = input.replace(/^\uFEFF/, '').trim().split(/\r?\n/)
  const errors: string[] = []
  const imported: Reading[] = []
  const occupied = new Set(readings.filter((r) => r.value !== null).map((r) => r.id))
  if (lines[0]?.trim() !== 'Ресурс;Дата;Показание') return { errors: ['Первая строка должна быть «Ресурс;Дата;Показание».'], imported }
  for (const [index, line] of lines.slice(1).entries()) {
    if (!line.trim()) continue
    const fields = line.split(';')
    const [label = '', date = '', raw = ''] = fields.map((s) => s.trim().replace(/^"(.*)"$/, '$1'))
    const resource = (Object.keys(meters) as Reading['resource'][]).find((key) => meters[key].name.toLowerCase() === label.toLowerCase())
    const value = readValue(raw)
    const parsedDate = new Date(date + 'T00:00:00Z')
    const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(parsedDate.valueOf()) && parsedDate.toISOString().startsWith(date)
    if (fields.length !== 3 || !resource || !validDate || !Number.isFinite(value)) {
      errors.push(`Строка ${index + 2}. Проверьте ресурс, дату и значение.`)
      continue
    }
    const record = asReading(resource, date, value, 'Импорт')
    if (occupied.has(record.id)) errors.push(`Строка ${index + 2}. Показание по этому ресурсу и дате уже есть.`)
    else {
      occupied.add(record.id)
      imported.push(record)
    }
  }
  if (!errors.length && !imported.length) errors.push('Добавьте в файл хотя бы одно показание.')
  return { errors, imported }
}

function exportReadings(readings: Reading[]) {
  const rows = readings.map((r) => [meters[r.resource].name, r.date, r.correction?.value ?? r.value ?? ''].join(';'))
  const url = URL.createObjectURL(new Blob(['\uFEFF', ['Ресурс;Дата;Показание', ...rows].join('\r\n')], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'Показания-183038.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

type ReadingMode = 'new' | 'confirm' | 'correct' | 'import'

export function ReadingsScreen({ state, period, canEdit, requestsFirst = false, onAdd, onVerify }: {
  state: DemoState; period: Period; canEdit: boolean; requestsFirst?: boolean; onAdd: (readings: Reading[]) => void;
  onVerify: (request: ReadingRequest, correction?: Reading['correction']) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null)
  const [journalScope, setJournalScope] = useState('month')
  const [mode, setMode] = useState<ReadingMode | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [preview, setPreview] = useState<{ errors: string[]; imported: Reading[] } | null>(null)
  const monthRecords = state.readings.filter((r) => r.date.startsWith(period))
  const records = [...(journalScope === 'all' ? state.readings : monthRecords)].sort((a, b) => b.date.localeCompare(a.date))
  const requests = state.requests.filter((r) => r.region === demoRegion && r.office === demoOffice)
  const pending = requests.filter((r) => r.status === 'pending')
  const active = requests.find((r) => r.key === selected) ?? pending[0] ?? requests[0]
  const current = state.readings.find((record) => active?.readingId === record.id)
  const recordValue = current?.correction?.value ?? current?.value
  const verifiedCount = requests.filter((r) => r.status !== 'pending').length

  function open(next: ReadingMode) {
    setError('')
    setPreview(null)
    setMode(next)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    if (mode === 'new') {
      const resource = values.get('resource') as Reading['resource']
      const date = String(values.get('date'))
      const record = asReading(resource, date, readValue(String(values.get('value'))), 'Ручной ввод')
      if (!Number.isFinite(record.value)) { setError('Введите неотрицательное число.'); return }
      if (state.readings.some((r) => r.id === record.id && r.value !== null)) { setError('Показание по этому ресурсу и дате уже есть.'); return }
      onAdd([record])
      if (!date.startsWith(period)) setJournalScope('all')
      setNotice('Показание сохранено в журнале.')
    } else if (active && mode === 'correct') {
      const value = readValue(String(values.get('value')))
      const reason = String(values.get('reason') ?? '').trim()
      if (!Number.isFinite(value) || !reason) { setError('Укажите значение и причину корректировки.'); return }
      setSelected(active.key)
      onVerify(active, { value, reason })
      setNotice('Уточнённое показание сохранено. Исходное значение осталось в журнале.')
    }
    setMode(null)
  }

  async function previewFile(file: File | undefined) {
    if (!file) { setPreview(null); return }
    try {
      setPreview(parseCsv(await file.text(), state.readings))
    } catch {
      setPreview({ errors: ['Не удалось прочитать файл. Попробуйте выбрать его снова.'], imported: [] })
    }
  }

  return <>
    <PageTitle title={requestsFirst ? 'Запросы отделения' : 'Показания отделения'} context={`ОПС 183038 / Мурманск / ${periods[period]}`}>
      {canEdit && <button className="button" onClick={() => open('import')}><FileUp size={16} />Импорт CSV</button>}
      <button className="button" onClick={() => exportReadings(records)}><Download size={16} />Выгрузить CSV</button>
      {canEdit && <button className="button button-primary" onClick={() => open('new')}><Plus size={16} />Внести показание</button>}
    </PageTitle>
    {notice && <p className="notice" role="status">{notice}</p>}
    <Summary metrics={[
      { label: 'Нужно подтвердить', value: pending.length, hint: 'Запросы от руководителя' },
      { label: 'Внесено за выбранный месяц', value: monthRecords.filter((r) => r.value !== null || r.correction !== undefined).length, hint: 'По всем ресурсам' },
      { label: 'Показаний подтверждено или уточнено', value: verifiedCount, hint: 'Ответы сотрудника' },
    ]} />
    <div className={`readings-layout ${requestsFirst ? "readings-layout--requests" : ""}`}>
      <section className="panel">
        <PanelHeading title="Журнал показаний" subtitle={journalScope === 'month' ? periods[period] : 'Все зарегистрированные показания'}
          end={<select aria-label="Период журнала" className="simple-select" value={journalScope} onChange={(event) => setJournalScope(event.target.value)}><option value="month">Выбранный месяц</option><option value="all">Весь журнал</option></select>} />
        {records.length ? <div className="table-scroll"><table className="data-table">
          <thead><tr><th>Ресурс</th><th>Дата</th><th>Показание</th><th>Источник</th><th>Статус</th></tr></thead>
          <tbody>{records.map((reading) => {
            const request = requests.find((r) => r.readingId === reading.id)
            const value = reading.correction?.value ?? reading.value
            const meter = meters[reading.resource]
            return <tr key={reading.id} className={request?.key === active?.key && !!request ? 'selected-row' : ''}>
              <td><strong>{meter.name}</strong></td><td>{dateLabel(reading.date)}</td>
              <td>{value === null ? '—' : `${quantity(value)} ${meter.unit}`}{reading.correction && <small className="old-reading" title={reading.correction.reason}>Было: {reading.value === null ? '—' : quantity(reading.value)}</small>}</td>
              <td>{value === null ? '—' : reading.source}</td>
              <td>{request?.status === 'pending' ? <button className="text-button" onClick={() => setSelected(request.key)}>Открыть запрос</button>
                : <Badge tone={value === null ? 'gray' : 'green'}>{request?.status === 'corrected' ? 'Уточнено' : value === null ? 'Ожидается' : 'Принято'}</Badge>}</td>
            </tr>
          })}</tbody>
        </table></div> : <Empty title="Журнал за этот месяц пуст" description="Внесите показание или загрузите CSV." />}
        <div className="panel-foot">В журнале сохраняются дата, источник и история корректировки.</div>
      </section>
      <section className="panel">
        <PanelHeading title="Запросы на подтверждение" subtitle="От руководителя отделения или региона" />
        {active ? <div className="panel-body request-panel">
          {requests.length > 1 && <label className="form">Запрос<select aria-label="Выбор запроса" value={active.key} onChange={(event) => setSelected(event.target.value)}>
            {requests.map((r) => <option key={r.key} value={r.key}>{meters[r.resource].name} / {dateLabel(r.date)}</option>)}</select></label>}
          <Badge tone={active.status === 'pending' ? 'yellow' : 'green'}>{requestStatus[active.status]}</Badge>
          <h3>Сверить показание по ресурсу «{meters[active.resource].name}»</h3>
          <p>{dateLabel(active.date)} / ОПС {active.office}</p>
          <div className="reading-number"><span>Показание счётчика</span><strong>{recordValue == null ? 'Нет записи' : `${quantity(recordValue)} ${meters[active.resource].unit}`}</strong></div>
          {canEdit && active.status === 'pending' && <>
            <p>Сверьте запись с журналом или фото счётчика за указанную дату.</p>
            <div className="inline-actions">
              {recordValue != null && <button className="button button-primary" onClick={() => open('confirm')}>Подтвердить показание</button>}
              <button className="button" onClick={() => open('correct')}>Указать верное показание</button>
            </div>
          </>}
        </div> : <Empty title="Запросов пока нет" description="Если руководитель попросит сверить показание, запрос появится здесь." />}
      </section>
    </div>
    {mode === 'confirm' && active && <Dialog title="Подтвердить показание?" onClose={() => setMode(null)}>
      <p>Руководитель увидит отметку о том, что запись сверена.</p>
      <div className="dialog-actions"><button className="button" onClick={() => setMode(null)}>Отмена</button><button className="button button-primary" onClick={() => { setSelected(active.key); onVerify(active); setNotice('Показание подтверждено.'); setMode(null) }}>Подтвердить</button></div>
    </Dialog>}
    {(mode === 'new' || mode === 'correct') && <Dialog title={mode === 'new' ? 'Новое показание' : 'Указать верное показание'} onClose={() => setMode(null)}>
      <form className="form" onSubmit={submit}>
        {mode === 'new' ? <>
          <label>Ресурс<select name="resource">{Object.entries(meters).map(([key, meter]) => <option value={key} key={key}>{meter.name} ({meter.unit})</option>)}</select></label>
          <label>Дата показания<input type="date" name="date" required defaultValue={period === '2026-01' ? '2026-01-31' : '2026-02-28'} /></label>
        </> : <p>Исходная запись сохранится в истории журнала.</p>}
        <label>Показание<input name="value" inputMode="decimal" required placeholder="Например, 1248,6" /></label>
        {mode === 'correct' && <label>Причина корректировки<textarea name="reason" required rows={3} /></label>}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions"><button type="button" className="button" onClick={() => setMode(null)}>Отмена</button><button className="button button-primary">Сохранить показание</button></div>
      </form>
    </Dialog>}
    {mode === 'import' && <Dialog title="Импорт показаний из CSV" onClose={() => setMode(null)}>
      <div className="form">
        <p>Столбцы файла — «Ресурс;Дата;Показание». Дата в формате ГГГГ-ММ-ДД.</p>
        <label>Файл CSV<input type="file" accept=".csv,text/csv" onChange={(event) => { void previewFile(event.target.files?.[0]) }} /></label>
        {preview && (preview.errors.length ? <ul className="form-error" role="alert">{preview.errors.map((error) => <li key={error}>{error}</li>)}</ul> : <p>Проверено записей: {preview.imported.length}.</p>)}
        <div className="dialog-actions"><button className="button" onClick={() => setMode(null)}>Отмена</button><button className="button button-primary" disabled={!preview || !!preview.errors.length} onClick={() => {
          if (!preview || preview.errors.length) return
          onAdd(preview.imported)
          if (preview.imported.some((reading) => !reading.date.startsWith(period))) setJournalScope('all')
          setNotice(`Импортировано записей: ${preview.imported.length}.`); setMode(null)
        }}>Сохранить импорт</button></div>
      </div>
    </Dialog>}
  </>
}

const sortDue = (a: Task, b: Task) => a.due.localeCompare(b.due)

export function WorkScreen({ tasks, canComplete, onComplete }: { tasks: Task[]; canComplete: boolean; onComplete: (id: string, result: string) => void }) {
  const [status, setStatus] = useState('open')
  const [selected, setSelected] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [error, setError] = useState('')
  const openTasks = tasks.filter((task) => !task.result).sort(sortDue)
  const done = tasks.length - openTasks.length
  const visible = status === 'open' ? openTasks : tasks.filter((task) => status === 'all' || !!task.result).sort(sortDue)
  const task = visible.find((item) => item.id === selected) ?? visible[0]

  function complete(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const result = String(new FormData(event.currentTarget).get('result') ?? '').trim()
    if (!result) { setError('Опишите результат проверки.'); return }
    onComplete(task.id, result)
    setSelected(task.id)
    setStatus('all')
    setOpen(false)
  }

  return <>
    <PageTitle title="Работы и проверки" context={canComplete ? 'Мурманская область / Назначено мне' : 'Назначенные работы'} />
    <Summary metrics={[
      { label: 'Открытые проверки', value: openTasks.length, hint: 'В доступной зоне' },
      { label: 'Следующий срок', value: openTasks[0] ? dateLabel(openTasks[0].due) : '—', hint: 'По открытым заданиям' },
      { label: 'Выполнено', value: done, hint: 'Записан результат' },
    ]} />
    <div className="work-layout">
      <section className="panel">
        <PanelHeading title={canComplete ? 'Мои работы' : 'Список работ'} subtitle="Ближайшие сроки вверху" end={<select aria-label="Статус работ" className="simple-select" value={status} onChange={(event) => setStatus(event.target.value)}><option value="open">Открытые</option><option value="all">Все</option><option value="done">Выполненные</option></select>} />
        {visible.length ? <ul className="task-list">{visible.map((item) => <li key={item.id}>
          <button className={`task-row ${item.id === task?.id ? 'selected-row' : ''}`} aria-pressed={item.id === task?.id} onClick={() => setSelected(item.id)}>
            <span className={`task-dot ${item.priority ? 'task-dot--red' : ''}`} />
            <span className="row-label"><strong>{item.title}</strong><small>{item.city} / ОПС {item.office}</small></span>
            <span className="task-date"><strong>До {dateLabel(item.due)}</strong><small>{item.result ? 'Выполнена' : item.priority ? 'Приоритет' : 'Назначена'}</small></span>
            <ChevronRight size={17} />
          </button>
        </li>)}</ul> : <Empty title="Работ в этом статусе нет" description="Выберите другой статус, чтобы посмотреть задания." />}
      </section>
      <section className="panel">
        {task ? <>
          <PanelHeading title="Карточка работы" end={<Badge tone={task.result ? 'green' : task.priority ? 'red' : 'yellow'}>{task.result ? 'Выполнена' : task.priority ? 'Приоритет' : 'Назначена'}</Badge>} />
          <div className="panel-body task-detail">
            <h3>{task.title}</h3>
            <p>{task.city} / ОПС {task.office} / {task.equipment}</p>
            <div><h4>Почему назначена работа</h4><p>{task.reason}</p></div>
            {task.result ? <div><h4>Результат проверки</h4><p className="recorded-result">{task.result}</p></div> : <>
              <div><h4>Что проверить</h4><ul><li>Сверить показание и настройки оборудования.</li><li>Проверить работу в часы, указанные в графике отделения.</li><li>Записать наблюдения и выполненные действия.</li></ul></div>
              {canComplete && <button className="button button-primary" onClick={() => { setError(''); setOpen(true) }}><ClipboardCheck size={16} />Записать результат</button>}
            </>}
          </div>
        </> : <Empty title="Карточка работы" description="Выберите работу в списке, чтобы посмотреть её детали." />}
      </section>
    </div>
    {open && task && <Dialog title="Результат проверки" onClose={() => setOpen(false)}>
      <form className="form" onSubmit={complete}>
        <p>ОПС {task.office} / {task.title}</p>
        <label>Что обнаружили и что сделали<textarea name="result" rows={4} required placeholder="Опишите причину и выполненные действия" /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="dialog-actions"><button className="button" type="button" onClick={() => setOpen(false)}>Отмена</button><button className="button button-primary">Сохранить результат</button></div>
      </form>
    </Dialog>}
  </>
}

export function OperationsList({ tasks, mode }: { tasks: Task[]; mode: 'calendar' | 'equipment' }) {
  const title = mode === 'calendar' ? 'Календарь работ' : 'Оборудование'
  const list = mode === 'calendar' ? [...tasks].sort(sortDue) : [...tasks].sort((a, b) => a.equipment.localeCompare(b.equipment, 'ru'))
  return <>
    <PageTitle title={title} context="Мурманская область / Демонстрационные данные" />
    <section className="panel">
      <PanelHeading title={mode === 'calendar' ? 'Сроки и результаты' : 'Оборудование в назначенных работах'} />
      {list.length ? <ul className="agenda">{list.map((task) => <li key={task.id}>
        {mode === 'calendar' ? <CalendarDays size={20} /> : <Wrench size={20} />}
        <span className="row-label"><strong>{mode === 'calendar' ? dateLabel(task.due) : task.equipment}</strong><small>{task.title} / ОПС {task.office}</small></span>
        <Badge tone={task.result ? 'green' : 'blue'}>{task.result ? 'Выполнена' : 'Назначена'}</Badge>
      </li>)}</ul> : <Empty title="Список пуст" description="Позиции появятся после назначения работ." />}
    </section>
  </>
}
