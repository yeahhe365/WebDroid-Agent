// @vitest-environment jsdom

import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings } from '../lib/settings'
import { useCrossTabSettings } from './useCrossTabSettings'

const KEY = 'webdroid-agent-settings'

function storageEvent(value: unknown, key = KEY) {
  return new StorageEvent('storage', {
    key,
    newValue: value === null ? null : JSON.stringify(value),
  })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useCrossTabSettings', () => {
  it('applies settings written by another tab', () => {
    const apply = vi.fn()
    renderHook(() => useCrossTabSettings(DEFAULT_SETTINGS, apply))

    window.dispatchEvent(storageEvent({ ...DEFAULT_SETTINGS, themeMode: 'dark' }))

    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][0].themeMode).toBe('dark')
  })

  it('ignores stale queued events and writes from session storage', () => {
    const apply = vi.fn()
    renderHook(() => useCrossTabSettings(DEFAULT_SETTINGS, apply))
    const first = JSON.stringify({ ...DEFAULT_SETTINGS, maxSteps: 30 })
    const latest = JSON.stringify({ ...DEFAULT_SETTINGS, maxSteps: 31 })
    const local = { getItem: () => latest }
    vi.stubGlobal('localStorage', local)
    function dispatch(storageArea: object, newValue: string) {
      const event = new StorageEvent('storage', { key: KEY, newValue })
      Object.defineProperty(event, 'storageArea', { value: storageArea })
      window.dispatchEvent(event)
    }
    dispatch(local, first)
    dispatch({ getItem: () => first }, first)
    expect(apply).not.toHaveBeenCalled()
    dispatch(local, latest)
    expect(apply).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ maxSteps: 31 }))
  })

  it('ignores storage events for other keys', () => {
    const apply = vi.fn()
    renderHook(() => useCrossTabSettings(DEFAULT_SETTINGS, apply))

    window.dispatchEvent(storageEvent({ maxSteps: 1 }, 'unrelated'))

    expect(apply).not.toHaveBeenCalled()
  })

  it('merges against the latest settings, not the ones captured on mount', () => {
    const apply = vi.fn()
    const { rerender } = renderHook(
      ({ current }: { current: AppSettings }) => useCrossTabSettings(current, apply),
      { initialProps: { current: DEFAULT_SETTINGS } },
    )
    // A later render brings a stricter local posture; the merge must use it.
    rerender({
      current: {
        ...DEFAULT_SETTINGS,
        confirmSensitiveActions: true,
        safetyStrictness: 'strict' as const,
      },
    })

    window.dispatchEvent(storageEvent({ confirmSensitiveActions: false, safetyStrictness: 'relaxed' }))

    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply.mock.calls[0][0].confirmSensitiveActions).toBe(true)
    expect(apply.mock.calls[0][0].safetyStrictness).toBe('strict')
  })

  it('stops listening once unmounted', () => {
    const apply = vi.fn()
    const { unmount } = renderHook(() => useCrossTabSettings(DEFAULT_SETTINGS, apply))

    unmount()
    window.dispatchEvent(storageEvent({ ...DEFAULT_SETTINGS, themeMode: 'light' }))

    expect(apply).not.toHaveBeenCalled()
  })
})
