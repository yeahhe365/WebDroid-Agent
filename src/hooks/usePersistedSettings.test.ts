// @vitest-environment jsdom

import { useState } from 'react'
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type AppSettings, type SettingsStorage } from '../lib/settings'
import { usePersistedSettings } from './usePersistedSettings'

function memoryStorage(): SettingsStorage {
  return {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
  }
}

afterEach(cleanup)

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

  it('merges unreceived updates from another tab and avoids echoing the result', () => {
    const key = 'webdroid-agent-settings'
    let value = JSON.stringify(DEFAULT_SETTINGS)
    const storage: SettingsStorage = {
      getItem: () => value,
      setItem: vi.fn((_key, next) => { value = next }),
    }
    const apply = vi.fn()
    const { rerender } = renderHook(
      (settings: AppSettings) => usePersistedSettings(settings, storage, undefined, apply),
      { initialProps: DEFAULT_SETTINGS },
    )
    // The write already landed, but the storage event is still in the queue.
    value = JSON.stringify({ ...DEFAULT_SETTINGS, themeMode: 'dark', unrestrictedMode: true })
    rerender({ ...DEFAULT_SETTINGS, maxSteps: 17 })
    const merged: AppSettings = { ...DEFAULT_SETTINGS, themeMode: 'dark', maxSteps: 17 }
    expect(apply).toHaveBeenCalledExactlyOnceWith(merged)
    expect(storage.setItem).toHaveBeenCalledExactlyOnceWith(key, JSON.stringify(merged))
    rerender(merged)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(storage.setItem).toHaveBeenCalledTimes(1)
  })

  it('does not replay a delayed render over a newer edit from the same remote field', () => {
    const key = 'webdroid-agent-settings'
    let value = JSON.stringify(DEFAULT_SETTINGS)
    const storage: SettingsStorage = { getItem: () => value, setItem: vi.fn() }
    const apply = vi.fn()
    const { rerender } = renderHook(
      (settings: AppSettings) => usePersistedSettings(settings, storage, undefined, apply),
      { initialProps: DEFAULT_SETTINGS },
    )
    const first = { ...DEFAULT_SETTINGS, maxSteps: 11 }
    const latest = { ...DEFAULT_SETTINGS, maxSteps: 112 }
    value = JSON.stringify(first)
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
    expect(apply).toHaveBeenLastCalledWith(first)
    value = JSON.stringify(latest)
    rerender(first)
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(apply).toHaveBeenLastCalledWith(latest)
    rerender(latest)
    expect(storage.setItem).not.toHaveBeenCalled()
  })

  it('keeps unsaved local edits through remote updates and retries once storage recovers', () => {
    const key = 'webdroid-agent-settings'
    let value = JSON.stringify(DEFAULT_SETTINGS)
    let full = true
    const storage: SettingsStorage = {
      getItem: () => value,
      setItem: (_key, next) => {
        if (full) throw new Error('QuotaExceededError')
        value = next
      },
    }
    const warn = vi.fn()
    const { result } = renderHook(() => {
      const [settings, setSettings] = useState(DEFAULT_SETTINGS)
      usePersistedSettings(settings, storage, warn, setSettings)
      return { settings, setSettings }
    })
    function receive(next: AppSettings) {
      value = JSON.stringify(next)
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }))
    }
    const local = { ...DEFAULT_SETTINGS, maxSteps: 24 }
    act(() => result.current.setSettings(local))
    expect(warn).toHaveBeenCalledTimes(1)
    act(() => {
      receive({ ...DEFAULT_SETTINGS, themeMode: 'dark' })
      receive({ ...DEFAULT_SETTINGS, themeMode: 'dark', languageMode: 'zh-CN' })
    })
    expect(result.current.settings).toEqual({ ...local, themeMode: 'dark', languageMode: 'zh-CN' })
    expect(warn).toHaveBeenCalledTimes(1)
    full = false
    act(() => receive({ ...DEFAULT_SETTINGS, themeMode: 'light', languageMode: 'zh-CN' }))
    expect(result.current.settings).toEqual({ ...local, themeMode: 'light', languageMode: 'zh-CN' })
    expect(JSON.parse(value)).toEqual(result.current.settings)
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('accepts a newer remote value for the same field and starts a new warning period', () => {
    const key = 'webdroid-agent-settings'
    let value = JSON.stringify(DEFAULT_SETTINGS)
    const storage: SettingsStorage = {
      getItem: () => value,
      setItem: () => { throw new Error('QuotaExceededError') },
    }
    const warn = vi.fn()
    const { result } = renderHook(() => {
      const [settings, setSettings] = useState(DEFAULT_SETTINGS)
      usePersistedSettings(settings, storage, warn, setSettings)
      return { settings, setSettings }
    })
    act(() => result.current.setSettings({ ...DEFAULT_SETTINGS, maxSteps: 18 }))
    expect(warn).toHaveBeenCalledTimes(1)
    value = JSON.stringify({ ...DEFAULT_SETTINGS, maxSteps: 32 })
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key, newValue: value })) })
    expect(result.current.settings.maxSteps).toBe(32)
    act(() => result.current.setSettings({ ...DEFAULT_SETTINGS, maxSteps: 41 }))
    expect(warn).toHaveBeenCalledTimes(2)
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
