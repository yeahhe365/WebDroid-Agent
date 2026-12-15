import type { ModelTokenUsage } from './openAiTypes'

type RequestCounts = { requests: number; incomplete: number }
export type UsageRow = ModelTokenUsage & Partial<RequestCounts> & {
  day: string; model: string; calls: number; missing: number; legacy?: boolean
}
export type Rates = { model: string; input: number; output: number }
export type UsageData = { rows: UsageRow[]; rates: Rates[]; volatile: boolean }

const databaseName = 'webdroid-model-usage'
const unsaved = new Map<string, UsageRow>()
// Keep row writes and clearing in invocation order. A per-model queue alone
// lets a different model's write overtake a clear that is already pending.
let usageOperations: Promise<void> = Promise.resolve()
const listeners = new Set<() => void>()

function enqueueUsageOperation(operation: () => Promise<void>) {
  const pending = usageOperations.then(operation)
  // Keep the chain usable after a failed IndexedDB operation. The returned
  // promise still carries the failure to the caller.
  usageOperations = pending.catch(() => undefined)
  return pending
}

export function subscribeUsage(listener: () => void) {
  listeners.add(listener)
  window.addEventListener('focus', listener)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('focus', listener)
  }
}

// The day is the user's local calendar day, including across DST transitions.
export function usageDay(date = new Date(), daysAgo = 0) {
  const value = new Date(date.getFullYear(), date.getMonth(), date.getDate() - daysAgo)
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
}

// Each update is a single IndexedDB transaction. Other tabs incrementing the
// same model/day cannot lose each other's changes. No request bodies or URLs.
function transaction<T>(mode: IDBTransactionMode, run: (rows: IDBObjectStore, rates: IDBObjectStore) => () => T) {
  return new Promise<T>((resolve, reject) => {
    const open = indexedDB.open(databaseName, 1)
    open.onupgradeneeded = () => {
      open.result.createObjectStore('rows', { keyPath: ['day', 'model'] })
      open.result.createObjectStore('rates', { keyPath: 'model' })
    }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction(['rows', 'rates'], mode)
        tx.onabort = () => reject(tx.error)
        const result = run(tx.objectStore('rows'), tx.objectStore('rates'))
        tx.oncomplete = () => resolve(result())
      } catch (error) {
        reject(error)
      } finally {
        db.close()
      }
    }
  })
}

function add(a: UsageRow | undefined, b: UsageRow): UsageRow {
  // Older rows counted calls only. Their request count is a lower bound.
  if (!a) return b.requests === undefined ? { ...b, legacy: true, requests: b.calls, incomplete: b.missing } : b
  return {
    day: b.day, model: b.model,
    calls: a.calls + b.calls, missing: a.missing + b.missing,
    requests: (a.requests ?? a.calls) + (b.requests ?? b.calls),
    incomplete: (a.incomplete ?? a.missing) + (b.incomplete ?? b.missing),
    legacy: a.requests === undefined || b.requests === undefined || a.legacy || b.legacy,
    totalTokens: a.totalTokens + b.totalTokens,
    inputTokens: a.inputTokens + b.inputTokens, outputTokens: a.outputTokens + b.outputTokens,
  }
}

export async function recordUsage(model: string, usage?: ModelTokenUsage, date = new Date(), counts?: RequestCounts) {
  const day = usageDay(date)
  const key = `${day} ${model}`
  const row: UsageRow = {
    model, day, calls: 1, missing: usage ? 0 : 1,
    requests: counts?.requests ?? 1,
    incomplete: counts?.incomplete ?? (!usage || usage.partial || usage.inputTokens + usage.outputTokens !== usage.totalTokens ? 1 : 0),
    inputTokens: usage?.inputTokens ?? 0, outputTokens: usage?.outputTokens ?? 0,
    totalTokens: usage?.totalTokens ?? 0,
  }
  await enqueueUsageOperation(async () => {
    const pending = unsaved.get(key)
    try {
      await transaction('readwrite', (rows) => {
        const get = rows.get([day, model])
        get.onsuccess = () => rows.put(add(get.result, pending ? add(pending, row) : row))
        return () => undefined
      })
      if (pending && unsaved.get(key) === pending) unsaved.delete(key)
    } catch {
      unsaved.set(key, add(pending, row))
    }
  })
  listeners.forEach((listener) => listener())
}

export async function readUsage(): Promise<UsageData> {
  try {
    await usageOperations
    const data = await transaction('readonly', (rows, rates) => {
      const values = rows.getAll()
      const prices = rates.getAll()
      return () => ({ rows: values.result as UsageRow[], rates: prices.result as Rates[] })
    })
    return { ...data, rows: [...data.rows, ...unsaved.values()], volatile: unsaved.size > 0 }
  } catch {
    return { rows: [...unsaved.values()], rates: [], volatile: true }
  }
}

export async function setRates(model: string, price: Omit<Rates, 'model'> | null) {
  if (price && ![price.input, price.output].every((value) => Number.isFinite(value) && value >= 0 && value <= 1e9)) {
    throw new RangeError('Invalid rate')
  }
  await transaction('readwrite', (_, rates) => {
    if (price) rates.put({ model, input: price.input, output: price.output })
    else rates.delete(model)
    return () => undefined
  })
  listeners.forEach((listener) => listener())
}

export async function clearUsage() {
  await enqueueUsageOperation(async () => {
    await transaction('readwrite', (rows) => {
      rows.clear()
      return () => undefined
    })
    unsaved.clear()
  })
  listeners.forEach((listener) => listener())
}

export function summarizeUsage(data: UsageData, days: number, date = new Date()) {
  const today = usageDay(date)
  const start = days ? usageDay(date, days - 1) : ''
  const byModel = new Map<string, UsageRow>()
  const byDay = new Map<string, UsageRow>()
  const rates = new Map(data.rates.map((r) => [r.model, r]))
  const totals = { calls: 0, missing: 0, requests: 0, incomplete: 0, legacy: false, tokens: 0, cost: 0, priced: false, partial: data.volatile }
  for (const row of data.rows) {
    if (days && (row.day < start || row.day > today)) continue
    byModel.set(row.model, add(byModel.get(row.model), row))
    byDay.set(row.day, add(byDay.get(row.day), row))
    totals.calls += row.calls
    totals.missing += row.missing
    totals.requests += row.requests ?? row.calls
    totals.incomplete += row.incomplete ?? row.missing
    totals.legacy ||= row.requests === undefined || !!row.legacy
    totals.tokens += row.totalTokens
  }
  const models = [...byModel.values()].sort((a, b) => b.totalTokens - a.totalTokens).map((row) => {
    const rate = rates.get(row.model)
    const split = row.inputTokens + row.outputTokens
    const cost = rate && split > 0 ? (row.inputTokens * rate.input + row.outputTokens * rate.output) / 1e6 : null
    if (cost !== null) {
      totals.cost += cost
      totals.priced = true
    }
    if (cost === null || split !== row.totalTokens || row.missing || row.incomplete || row.legacy) totals.partial = true
    return { ...row, cost, rate }
  })
  const daily = [...byDay.values()].sort((a, b) => b.day.localeCompare(a.day))
  return { models, totals, daily }
}
