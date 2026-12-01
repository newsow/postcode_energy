import geography from './data/geography.json'

export const resources = {
  heat: { name: 'Отопление', unit: 'Гкал', caption: 'тепла' },
  electricity: { name: 'Электричество', unit: 'кВт·ч', caption: 'электричества' },
  water: { name: 'Вода', unit: 'м³', caption: 'воды' },
} as const

export type Resource = keyof typeof resources

export const regionsGeometry = geography
const integer = new Intl.NumberFormat('ru-RU')
const decimal = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 1 })
const shortDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'short', timeZone: 'UTC' })

export const quantity = (value: number) => decimal.format(value)
export const count = (value: number) => integer.format(value)
export const rubles = (value: number | null) => value === null ? 'Нет оценки' : `${integer.format(value)} ₽`
export const coverage = (assessed: number, total: number) => total ? `${decimal.format(assessed * 100 / total)}%` : 'Нет оценки'
// The postal directory also supplies names entirely in uppercase.
export function regionLabel(name: string) {
  if (name !== name.toLocaleUpperCase('ru')) return name
  return name.toLocaleLowerCase('ru').replace(/[а-яё]+/g, (word, index: number) =>
    index && ['область', 'край', 'автономная', 'автономный', 'округ', 'республика'].includes(word)
      ? word : word[0].toLocaleUpperCase('ru') + word.slice(1))
}
export const dateLabel = (iso: string) => shortDate.format(new Date(`${iso}T00:00:00Z`))
