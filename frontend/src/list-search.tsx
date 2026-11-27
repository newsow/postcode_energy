import { useState } from 'react'

const words = (text: string) => text.toLocaleLowerCase('ru').replaceAll('ё', 'е').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
export function matchesWords(query: string, ...fields: (string | null | undefined)[]) {
  const terms = words(query)
  if (!terms.length) return true
  const tokens = words(fields.join(' '))
  return terms.every(term => tokens.some(token => /^\d+$/.test(term) ? token.startsWith(term) : token.includes(term)))
}

export function usePages<T>(rows: T[], filters: string[]) {
  const key = JSON.stringify(filters)
  const [selected, select] = useState({ key, index: 0 })
  const size = 20
  const last = Math.max(0, Math.ceil(rows.length / size) - 1)
  const index = selected.key === key ? Math.min(last, selected.index) : 0
  const start = index * size
  return {
    rows: rows.slice(start, start + size),
    controls: rows.length > 0 && <nav className="list-pager" aria-label="Страницы результатов">
      <span aria-live="polite">{start + 1}–{Math.min(start + size, rows.length)} из {rows.length}</span>
      {last > 0 && <><button className="button" disabled={!index} onClick={() => select({ key, index: index - 1 })}>Назад</button>
        <button className="button" disabled={index === last} onClick={() => select({ key, index: index + 1 })}>Далее</button></>}
    </nav>,
  }
}
