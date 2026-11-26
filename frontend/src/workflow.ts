import { useEffect, useState } from 'react'
import { demoOffice, demoRegion, officeKey } from './domain'
import type { Office, Region, Resource, Slice } from './domain'

export interface Reading {
  id: string
  resource: Resource
  date: string
  value: number | null
  source: 'Ручной ввод' | 'Импорт'
  correction?: { value: number; reason: string }
}

export interface ReadingRequest {
  key: string
  region: string
  office: string
  readingId: string
  status: 'pending' | 'confirmed' | 'corrected'
  resource: Resource
  date: string
}

export interface Task {
  id: string
  key?: string
  region: string
  office: string
  city: string
  address?: string
  title: string
  due: string
  reason: string
  result?: string
  priority?: boolean
  equipment: string
}

export interface DemoState {
  version: 1
  readings: Reading[]
  requests: ReadingRequest[]
  tasks: Task[]
}

const storageKey = 'postcode-energy.demo.v1'

const initial: DemoState = {
  version: 1,
  readings: [
    { id: 'heat/2026-01-31', resource: 'heat', date: '2026-01-31', value: 1248.6, source: 'Ручной ввод' },
    { id: 'electricity/2026-01-31', resource: 'electricity', date: '2026-01-31', value: 24870, source: 'Ручной ввод' },
    { id: 'heat/2025-12-31', resource: 'heat', date: '2025-12-31', value: 1221.8, source: 'Ручной ввод' },
    { id: 'water/2026-01-31', resource: 'water', date: '2026-01-31', value: 1248.6, source: 'Ручной ввод' },
    { id: 'water/2025-12-31', resource: 'water', date: '2025-12-31', value: 1200, source: 'Ручной ввод' },
    { id: 'water/2026-02-28', resource: 'water', date: '2026-02-28', value: 1288.8, source: 'Ручной ввод' },
    { id: 'electricity/2025-12-31', resource: 'electricity', date: '2025-12-31', value: 21640, source: 'Ручной ввод' },
    { id: 'heat/2026-02-28', resource: 'heat', date: '2026-02-28', value: 1268.3, source: 'Ручной ввод' },
    { id: 'electricity/2026-02-28', resource: 'electricity', date: '2026-02-28', value: 27950, source: 'Ручной ввод' },
  ],
  requests: [],
  tasks: [
    { id: 'thermoschedule', title: 'Сверить температурный график', region: demoRegion, office: '184606', city: 'Североморск', due: '2026-02-05', reason: 'Расход тепла выше ожидаемого для выбранного периода.', equipment: 'Узел учёта тепла' },
    { id: 'heat-meter', title: 'Поверить узел учёта тепла', region: demoRegion, office: '184209', city: 'Апатиты', due: '2026-02-09', reason: 'Плановая поверка оборудования.', equipment: 'Теплосчётчик' },
    { id: 'lighting', title: 'Проверить нагрузку освещения', region: demoRegion, office: '184042', city: 'Кандалакша', due: '2026-02-12', reason: 'Проверка режима работы освещения.', equipment: 'Щит освещения' },
    { id: 'maintenance', title: 'Осмотреть узел учёта', region: demoRegion, office: demoOffice, city: 'Мурманск', due: '2026-01-29', reason: 'Плановое техническое обслуживание.', equipment: 'Узел учёта тепла', result: 'Пломбы и показания сверены. Замечаний нет.' },
  ],
}

function readState(): DemoState {
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved) {
      const candidate = JSON.parse(saved) as Partial<DemoState>
      if (candidate.version === 1 && Array.isArray(candidate.readings) && Array.isArray(candidate.requests) && Array.isArray(candidate.tasks)) {
        return candidate as DemoState
      }
    }
  } catch {
    // The demo remains usable when persistent storage is disabled.
  }
  return initial
}

export function useDemoState() {
  const [state, setState] = useState(readState)
  const [stored, setStored] = useState(true)

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(state))
      setStored(true)
    } catch {
      setStored(false)
    }
  }, [state])

  return { state, setState, stored }
}

export const requestStatus: Record<ReadingRequest['status'], string> = {
  pending: 'Ожидает подтверждения',
  confirmed: 'Показание подтверждено',
  corrected: 'Показание уточнено',
}

export function lastDay(slice: Slice) {
  return `${slice.period}-${slice.period.endsWith('01') ? '31' : '28'}`
}

export function createRequest(slice: Slice, region: Region, office: Office): ReadingRequest {
  const date = lastDay(slice)
  return {
    key: officeKey(slice, region.id, office.id),
    region: region.id,
    office: office.id,
    status: 'pending',
    resource: slice.resource,
    date,
    readingId: `${slice.resource}/${date}`,
  }
}

export function createTask(slice: Slice, region: Region, office: Office, due: string): Task {
  const key = officeKey(slice, region.id, office.id)
  return {
    id: key,
    key,
    region: region.id,
    office: office.id,
    city: office.city,
    title: slice.resource === 'heat' ? 'Проверить режим отопления' : slice.resource === 'water' ? 'Проверить утечки и узел водоснабжения' : 'Проверить нагрузку оборудования',
    due,
    reason: `Расход за выбранный период на ${office.delta}% выше ожидаемого.`,
    equipment: slice.resource === 'heat' ? 'Узел учёта тепла' : slice.resource === 'water' ? 'Водомерный узел' : 'Электрооборудование',
    priority: office.status === 'red',
  }
}

export function upsertReading(readings: Reading[], reading: Reading) {
  return readings.some((r) => r.id === reading.id)
    ? readings.map((r) => r.id === reading.id ? reading : r)
    : [reading, ...readings]
}
