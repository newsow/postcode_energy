import { useCallback, useState } from 'react'
import type { FormEvent } from 'react'
import { apiMessage, decimalText, listAll, officeLocalTime, officeTime, officeUrl, useApiQuery } from './backend'
import type { Api, MeterRecord, OfficeRecord, ReadingRecord } from './backend'
import { Dialog, Empty, PageTitle, PanelHeading } from './ui'

function exportJournal(records: ReadingRecord[]) {
  const rows = records.map((record) => [record.meter_id, record.observed_at, record.value ?? ''])
  const csvCell = (value: string | number) => {
    const text = String(value)
    const safe = /^[=+\-@\t\r]/.test(text) ? "'" + text : text
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  const body = [['Прибор', 'Дата и время UTC', 'Показание'], ...rows].map((row) => row.map(csvCell).join(';')).join('\r\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF', body], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'Показания.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}


export function LiveReadings({ api, officeId }: { api: Api; officeId: string }) {
  const [adding, setAdding] = useState(false)
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const load = useCallback((signal: AbortSignal) => Promise.all([
    listAll<ReadingRecord>(api, '/readings', signal),
    listAll<MeterRecord>(api, '/meters', signal),
    api<OfficeRecord>(officeUrl(officeId), { signal }),
  ]), [api, officeId, revision])
  const query = useApiQuery(load)
  const [records, meters, office] = query?.data ?? [[], [], undefined]
  const readingTime = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeStyle: 'short', timeZone: office?.timezone ?? 'UTC' })
  const byId = new Map(meters.map((meter) => [meter.id, meter.serial_number]))

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const observedAt = office && officeTime(String(data.get('observed_at')), office.timezone)
    const value = String(data.get('value')).trim().replace(',', '.')
    if (!/^\d+(\.\d+)?$/.test(value) || !observedAt) {
      setError('Введите неотрицательное значение и существующие дату и время.'); return
    }
    if (Date.parse(observedAt) > Date.now()) {
      setError('Дата показания не может быть в будущем.'); return
    }
    setError('')
    setBusy(true)
    try {
      await api('/readings', { method: 'POST', body: JSON.stringify({
        meter_id: data.get('meter_id'), observed_at: observedAt, value,
      }) })
      setAdding(false)
      setRevision((current) => current + 1)
    } catch (problem) {
      setError(apiMessage(problem))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <PageTitle title="Ввод показаний" context="Запишите значение, которое показывает счётчик.">
      {records.length > 0 && <button className="button" onClick={() => exportJournal(records)}>Выгрузить CSV</button>}
      {meters.length > 0 && <button className="button button-primary" onClick={() => { setError(''); setAdding(true) }}>Внести показание</button>}
    </PageTitle>
    <section className="panel">
      <PanelHeading title="Журнал показаний" />
      {!query ? <p className="panel-foot" role="status">Загружаем журнал…</p> : query.error ? <p className="panel-foot" role="alert">{apiMessage(query.error)}</p>
        : records.length ? <div className="table-scroll"><table className="data-table"><thead><tr><th>Счётчик</th><th>Дата и местное время</th><th>Показание</th></tr></thead>
          <tbody>{[...records].sort((a, b) => b.observed_at.localeCompare(a.observed_at)).map((entry) => <tr key={entry.id}><td>{byId.get(entry.meter_id) ?? entry.meter_id}</td>
            <td>{readingTime.format(new Date(entry.observed_at))}</td><td>{entry.value == null ? 'Нет показания' : decimalText(entry.value)}</td></tr>)}</tbody>
        </table></div> : <Empty title={meters.length ? "Записей пока нет" : "Нет счётчиков для ввода"} description={meters.length ? "Нажмите «Внести показание», чтобы добавить первое значение." : "Попросите администратора добавить счётчик для вашего отделения."} />}
    </section>
    {adding && <Dialog title="Новое показание" onClose={() => setAdding(false)}>
      <form className="form" onSubmit={add}>
        <label>Счётчик<select name="meter_id" required>{meters.map((meter) => <option key={meter.id} value={meter.id}>{meter.serial_number}</option>)}</select></label>
        <label>Дата и местное время<input name="observed_at" type="datetime-local" max={office && officeLocalTime(new Date(), office.timezone)} required /></label>
        <label>Показание<input name="value" inputMode="decimal" required /></label>
        {error && <p role="alert" className="form-error">{error}</p>}
        <div className="dialog-actions"><button type="button" className="button" onClick={() => setAdding(false)}>Отмена</button>
          <button className="button button-primary" disabled={busy}>Сохранить показание</button></div>
      </form>
    </Dialog>}
  </>
}
