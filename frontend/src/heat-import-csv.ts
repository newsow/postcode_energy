export type Kind = 'temperature-schedules' | 'temperature-statements'

export const columns = {
  'temperature-schedules': ['outdoor_temperature_c', 'expected_supply_temperature_c'],
  'temperature-statements': ['date', 'outdoor_temperature_c', 'actual_supply_temperature_c'],
}

const metadata = {
  'temperature-schedules': ['valid_from', 'delivery_point_id', 'delivery_point_name', 'weather_source', 'tolerance_c'],
  'temperature-statements': ['month', 'delivery_point_id', 'weather_source', 'supply_source'],
}

function parseCsv(raw: string) {
  const source = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const separator = source.split('\n', 1)[0].includes(';') ? ';' : ','
  const field = separator === ';' ? /"((?:[^"]|"")*)"|([^;"\n]*)/y : /"((?:[^"]|"")*)"|([^,"\n]*)/y
  const rows: string[][] = []
  let cells: string[] = []
  for (let position = 0; ; position = field.lastIndex + 1) {
    field.lastIndex = position
    const match = field.exec(source)!
    const next = source[field.lastIndex]
    if (next !== separator && next !== '\n' && next !== undefined) {
      throw new Error(`Строка CSV ${rows.length + 1}. Проверьте кавычки и разделители.`)
    }
    cells.push((match[1]?.replaceAll('""', '"') ?? match[2]).trim())
    if (next !== separator) {
      if (cells.some(Boolean)) rows.push(cells)
      cells = []
    }
    if (next === undefined) return rows
  }
}

function csvValue(key: string, input: string, row: number, labels: Record<string, string>) {
  if (key === 'outdoor_temperature_c' || key === 'actual_supply_temperature_c' ||
      key === 'expected_supply_temperature_c' || key === 'tolerance_c') {
    if (!/^[+-]?\d+(?:[.,]\d+)?$/.test(input)) {
      throw new Error(`Строка CSV ${row}. Укажите число в поле «${labels[key]}».`)
    }
    return input.replace(',', '.')
  }
  if (['date', 'month', 'valid_from', 'valid_to'].includes(key)) {
    const local = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(input)
    const value = local ? `${local[3]}-${local[2]}-${local[1]}` : input
    const date = new Date(value + 'T00:00:00Z')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.valueOf()) ||
        date.toISOString().slice(0, 10) !== value || (key === 'month' && !value.endsWith('-01'))) {
      const expected = key === 'month' ? 'Укажите первый день месяца' : 'Проверьте дату'
      throw new Error(`Строка CSV ${row}. ${expected} в поле «${labels[key]}».`)
    }
    return value
  }
  return input
}

export function readHeatCsv(raw: string, kind: Kind, labels: Record<string, string>) {
  const [header, ...rows] = parseCsv(raw)
  const schedule = kind === 'temperature-schedules'
  if (!header || rows.length < (schedule ? 2 : 1)) {
    throw new Error(schedule ? 'Добавьте в CSV хотя бы две точки графика.' : 'Добавьте в CSV хотя бы один день ведомости.')
  }
  const required = [...metadata[kind], ...columns[kind]]
  const optional = schedule ? ['valid_to', 'document_ref'] : ['document_ref']
  if (new Set(header).size !== header.length || required.some(key => !header.includes(key)) ||
      header.some(key => !required.includes(key) && !optional.includes(key))) {
    throw new Error('Проверьте названия столбцов CSV по шаблону выбранного документа.')
  }
  const document: Record<string, unknown> = {}
  const records = rows.map((row, index) => {
    const line = index + 2
    if (row.length !== header.length) throw new Error(`Строка CSV ${line}. Количество ячеек отличается от заголовка.`)
    const values = Object.fromEntries(header.map((key, i) => [key, row[i]]))
    for (const key of [...metadata[kind], ...optional]) {
      if (!values[key]) {
        if (index === 0 && !optional.includes(key)) throw new Error(`Строка CSV ${line}. Заполните поле «${labels[key]}».`)
        continue
      }
      const value = csvValue(key, values[key], line, labels)
      if (index === 0) document[key] = value
      else if (document[key] !== value) throw new Error(`Строка CSV ${line}. Поле «${labels[key]}» отличается от первой строки данных.`)
    }
    return Object.fromEntries(columns[kind].map(key => [key,
      !schedule && key !== 'date' && !values[key] ? null : csvValue(key, values[key], line, labels),
    ]))
  })
  return { ...document, [schedule ? 'points' : 'rows']: records }
}
