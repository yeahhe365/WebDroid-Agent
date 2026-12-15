import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lazyWithRetry } from './lazyWithRetry'

// Drive the loader React would call without invoking a real navigation.
vi.mock('react', () => ({ lazy: (load: unknown) => load }))
const load = (error?: Error) => {
  const factory = lazyWithRetry(async () => {
    if (error) throw error
    return { default: () => null }
  }) as unknown as () => Promise<unknown>
  return factory()
}

const reload = vi.fn()
const failure = new TypeError('Failed to fetch dynamically imported module: /assets/Settings.js')

beforeEach(() => {
  const values = new Map<string, string>()
  vi.stubGlobal('window', { location: { reload } })
  vi.stubGlobal('navigator', { onLine: true })
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  reload.mockClear()
})

describe('lazyWithRetry', () => {
  it.each([failure, new Error('Unable to preload CSS for /assets/menu.css'),
    new TypeError('error loading dynamically imported module: /menu.js'),
    new TypeError('Importing a module script failed.')])('reloads only once despite unrelated successful imports (%s)', async error => {
    void load(error)
    await load()
    expect(reload).toHaveBeenCalledOnce()
    await expect(load(error)).rejects.toBe(error)
    expect(reload).toHaveBeenCalledOnce()
  })

  it('allows a later deployment to recover in the same tab', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100)
    void load(failure)
    await load()
    clock.mockReturnValue(61_000)
    void load(failure)
    await load()
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it.each(['getItem', 'setItem'] as const)('avoids a reload loop when storage.%s fails', async method => {
    vi.spyOn(sessionStorage, method).mockImplementation(() => { throw new Error('blocked') })
    await expect(load(failure)).rejects.toBe(failure)
    expect(reload).not.toHaveBeenCalled()
  })

  it('does not reload for application errors or when the browser is offline', async () => {
    const error = new TypeError('Cannot read properties of undefined')
    await expect(load(error)).rejects.toBe(error)
    vi.stubGlobal('navigator', { onLine: false })
    await expect(load(failure)).rejects.toBe(failure)
    expect(reload).not.toHaveBeenCalled()
  })
})
