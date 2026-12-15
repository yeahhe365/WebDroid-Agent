import { IDBFactory } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearUsage, readUsage, recordUsage, setRates, summarizeUsage, usageDay } from './usageStats'

const usage = { inputTokens: 2000, outputTokens: 500, totalTokens: 2500 }
const today = new Date(2026, 0, 2, 0, 1)
beforeEach(() => vi.stubGlobal('indexedDB', new IDBFactory()))
afterEach(() => vi.unstubAllGlobals())

describe('local usage metrics', () => {
  it('marks legacy aggregates as a lower bound, including when new requests use the same model', () => {
    const day = usageDay(today)
    const old = { ...usage, day, model: 'a', calls: 3, missing: 0 }
    const data = { rows: [old, { ...old, requests: 4, incomplete: 0 }], rates: [{ model: 'a', input: 1, output: 2 }], volatile: false }
    const summary = summarizeUsage(data, 0, today)
    expect(summary.totals).toMatchObject({ calls: 6, requests: 7, incomplete: 0, legacy: true, partial: true, tokens: 5000 })
    expect(summary.models[0]).toMatchObject({ legacy: true, requests: 7, incomplete: 0 })
  })

  it('flags incomplete pricing for partial input, total-only and volatile readings', async () => {
    await recordUsage('a', { inputTokens: 50, outputTokens: 0, totalTokens: 50, partial: true })
    await recordUsage('b', { inputTokens: 0, outputTokens: 0, totalTokens: 7, partial: true })
    await setRates('a', { input: 1, output: 2 })
    await setRates('b', { input: 1, output: 2 })
    const { models, totals } = summarizeUsage(await readUsage(), 0)
    expect(totals).toMatchObject({ partial: true, cost: 0.00005, tokens: 57, incomplete: 2, missing: 0 })
    expect(models[1].cost).toBeNull()
    expect(summarizeUsage({ rows: [], rates: [], volatile: true }, 0).totals.partial).toBe(true)
  })

  it('groups by local day across a new year, tracking unreported calls separately', async () => {
    expect(usageDay(today, 6)).toBe('2025-12-27')
    await recordUsage('a', usage, today)
    await recordUsage('b', undefined, new Date(2025, 11, 27, 23, 59))
    await recordUsage('a', usage, new Date(2025, 11, 26, 23, 59))
    await recordUsage('c', usage, new Date(2026, 0, 3))
    const data = await readUsage()
    expect(summarizeUsage(data, 1, today).totals).toMatchObject({ calls: 1, missing: 0, tokens: 2500 })
    expect(summarizeUsage(data, 7, today).totals).toMatchObject({ calls: 2, missing: 1, tokens: 2500, partial: true, priced: false })
    expect(summarizeUsage(data, 0, today).daily.map(row => row.day)).toEqual(['2026-01-03', '2026-01-02', '2025-12-27', '2025-12-26'])
    expect(summarizeUsage(data, 0, today).totals).toMatchObject({ calls: 4, tokens: 7500 })
    expect(summarizeUsage(data, 7, today).totals.calls).toBe(2)
  })

  it('preserves concurrent writes and computes costs for priced models only', async () => {
    await Promise.all(Array.from({ length: 20 }, () => recordUsage('a', usage)))
    await setRates('a', { input: 2, output: 6 })
    expect(summarizeUsage(await readUsage(), 0).totals).toMatchObject({ tokens: 50000, cost: 0.14, partial: false })
    await recordUsage('b', usage)
    expect(summarizeUsage(await readUsage(), 0).totals).toMatchObject({ tokens: 52500, cost: 0.14, partial: true })
    await expect(setRates('a', { input: -1, output: 1 })).rejects.toThrow()
    await clearUsage()
    expect(await readUsage()).toEqual({ rows: [], rates: [{ model: 'a', input: 2, output: 6 }], volatile: false })
    await setRates('a', null)
    expect((await readUsage()).rates).toEqual([])
  })

  it('clears writes already queued when the user confirms clearing', async () => {
    const pending = Array.from({ length: 10 }, () => recordUsage('a', usage))
    await clearUsage()
    await Promise.all(pending)
    expect((await readUsage()).rows).toEqual([])
  })

  it.each([
    ['the same model', 'a', 'a'],
    ['different models', 'before', 'after'],
  ])('keeps a write submitted after clearing starts for %s', async (_label, beforeModel, afterModel) => {
    const before = recordUsage(beforeModel, usage)
    const clearing = clearUsage()
    const after = recordUsage(afterModel, usage)

    await Promise.all([before, clearing, after])

    expect((await readUsage()).rows).toEqual([expect.objectContaining({
      model: afterModel, calls: 1, totalTokens: usage.totalTokens,
    })])
  })

  it('keeps temporary counts when IndexedDB is blocked and flags incomplete estimates', async () => {
    vi.stubGlobal('indexedDB', undefined)
    await recordUsage('a', usage)
    const data = await readUsage()
    expect(data.volatile).toBe(true)
    expect(data.rows[0]).toMatchObject(usage)
    await expect(setRates('a', { input: 2, output: 6 })).rejects.toThrow()
  })

  it('recovers buffered counts when IndexedDB becomes available again', async () => {
    await clearUsage()
    vi.stubGlobal('indexedDB', undefined)
    await recordUsage('a', usage, today)
    vi.stubGlobal('indexedDB', new IDBFactory())
    await recordUsage('a', usage, today)
    const data = await readUsage()
    expect(data.volatile).toBe(false)
    expect(data.rows[0]).toMatchObject({ calls: 2, totalTokens: 5000 })
  })
})
