// @vitest-environment jsdom

import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings, type SettingsStorage } from '../lib/settings'
import { usePersistedSettings } from './usePersistedSettings'

function memoryStorage(): SettingsStorage {
  return {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
  }
}

describe('usePersistedSettings', () => {
  it('saves the current settings and resaves when they change', () => {
    const storage = memoryStorage()
    const initialSettings: AppSettings = DEFAULT_SETTINGS
    const { rerender } = renderHook(
      ({ settings }) => usePersistedSettings(settings, storage),
      {
        initialProps: {
          settings: initialSettings,
        },
      },
    )

    expect(storage.setItem).toHaveBeenLastCalledWith(
      'webdroid-agent-settings',
      JSON.stringify(initialSettings),
    )

    const nextSettings: AppSettings = {
      ...initialSettings,
      maxSteps: 12,
      streamResponses: true,
    }
    rerender({ settings: nextSettings })

    expect(storage.setItem).toHaveBeenLastCalledWith(
      'webdroid-agent-settings',
      JSON.stringify(nextSettings),
    )
  })

  it('reports a refused write once instead of on every change', () => {
    let full = true
    const storage: SettingsStorage = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => {
        if (full) {
          throw new Error('QuotaExceededError')
        }
      }),
    }
    const onPersistFailed = vi.fn()
    const { rerender } = renderHook(
      ({ settings }) => usePersistedSettings(settings, storage, onPersistFailed),
      { initialProps: { settings: DEFAULT_SETTINGS } },
    )

    expect(onPersistFailed).toHaveBeenCalledTimes(1)

    // Further changes keep failing; the user must not be warned again each time.
    rerender({ settings: { ...DEFAULT_SETTINGS, maxSteps: 11 } })
    rerender({ settings: { ...DEFAULT_SETTINGS, maxSteps: 12 } })
    expect(onPersistFailed).toHaveBeenCalledTimes(1)

    // Once a write succeeds the flag clears, so a later failure is reported again.
    full = false
    rerender({ settings: { ...DEFAULT_SETTINGS, maxSteps: 13 } })
    expect(onPersistFailed).toHaveBeenCalledTimes(1)

    full = true
    rerender({ settings: { ...DEFAULT_SETTINGS, maxSteps: 14 } })
    expect(onPersistFailed).toHaveBeenCalledTimes(2)
  })

  it('stays silent while writes succeed', () => {
    const onPersistFailed = vi.fn()
    const storage = memoryStorage()

    renderHook(({ settings }) => usePersistedSettings(settings, storage, onPersistFailed), {
      initialProps: { settings: DEFAULT_SETTINGS },
    })

    expect(onPersistFailed).not.toHaveBeenCalled()
  })
})
