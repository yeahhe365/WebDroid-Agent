import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, readSettingsFromStorageEvent } from './settings'

const KEY = 'webdroid-agent-settings'

function event(key: string | null, value: unknown) {
  return { key, newValue: value === null ? null : JSON.stringify(value) }
}

describe('readSettingsFromStorageEvent', () => {
  it('applies settings another tab wrote', () => {
    const next = readSettingsFromStorageEvent(
      event(KEY, { ...DEFAULT_SETTINGS, themeMode: 'dark', maxSteps: 42 }),
      DEFAULT_SETTINGS,
    )

    expect(next?.themeMode).toBe('dark')
    expect(next?.maxSteps).toBe(42)
  })

  it('ignores unrelated keys, clears, and empty values', () => {
    const current = { ...DEFAULT_SETTINGS, maxSteps: 150 }

    expect(readSettingsFromStorageEvent(event('some-other-key', { maxSteps: 1 }), current)).toBeNull()
    expect(readSettingsFromStorageEvent(event(KEY, null), current)).toBeNull()
    expect(readSettingsFromStorageEvent({ key: KEY, newValue: '' }, current)).toBeNull()
  })

  it('ignores unparseable or non-settings payloads instead of resetting to defaults', () => {
    const current = { ...DEFAULT_SETTINGS, maxSteps: 150 }

    expect(readSettingsFromStorageEvent({ key: KEY, newValue: '{not json' }, current)).toBeNull()
    expect(readSettingsFromStorageEvent(event(KEY, { foo: 1 }), current)).toBeNull()
    expect(readSettingsFromStorageEvent(event(KEY, [1, 2, 3]), current)).toBeNull()
    expect(readSettingsFromStorageEvent(event(KEY, 'text'), current)).toBeNull()
  })

  it('cannot be used by another tab to weaken the safety posture', () => {
    const current = {
      ...DEFAULT_SETTINGS,
      confirmSensitiveActions: true,
      safetyStrictness: 'strict' as const,
      unrestrictedMode: false,
    }
    const next = readSettingsFromStorageEvent(
      event(KEY, {
        unrestrictedMode: true,
        confirmSensitiveActions: false,
        safetyStrictness: 'relaxed',
      }),
      current,
    )

    expect(next).not.toBeNull()
    expect(next?.unrestrictedMode).toBe(false)
    expect(next?.confirmSensitiveActions).toBe(true)
    expect(next?.safetyStrictness).toBe('strict')
  })

  it('propagates an explicit key removal so another tab cannot undo it', () => {
    const current = {
      ...DEFAULT_SETTINGS,
      modelConfig: { ...DEFAULT_SETTINGS.modelConfig, apiKey: 'sk-local' },
    }
    const next = readSettingsFromStorageEvent(event(KEY, DEFAULT_SETTINGS), current)
    expect(next?.modelConfig.apiKey).toBe('')
  })

  it('keeps the API key configured in this tab', () => {
    const current = {
      ...DEFAULT_SETTINGS,
      modelConfig: { ...DEFAULT_SETTINGS.modelConfig, apiKey: 'sk-local' },
    }

    const next = readSettingsFromStorageEvent(event(KEY, { maxSteps: 10 }), current)

    expect(next?.maxSteps).toBe(10)
    expect(next?.modelConfig.apiKey).toBe('sk-local')
  })
})
