import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS,
  createSettingsExportData,
  mergeImportedSettings,
  parseSettingsFile,
} from './settings'

describe('parseSettingsFile', () => {
  it('rejects files that are not settings files at all', () => {
    // Previously these were normalized into a full set of defaults, so picking the
    // wrong file silently reset the model, theme and language.
    for (const junk of [{ foo: 1 }, { threads: [] }, {}, [], null, 'text', 42]) {
      expect(parseSettingsFile(junk)).toBeNull()
    }
  })

  it('rejects an envelope without a data object', () => {
    expect(parseSettingsFile({ type: 'webdroid-agent-settings' })).toBeNull()
    expect(parseSettingsFile({ type: 'webdroid-agent-settings', data: 'x' })).toBeNull()
  })

  it('rejects empty, malformed and unrelated envelopes', () => {
    for (const data of [{}, { foo: true }, { modelConfig: null }, { maxSteps: '42' }]) {
      expect(parseSettingsFile({ type: 'webdroid-agent-settings', data })).toBeNull()
    }
    expect(parseSettingsFile({ type: 'other', maxSteps: 20 })).toBeNull()
  })

  it('preserves unspecified preferences and model fields when importing partial settings', () => {
    const current = {
      ...DEFAULT_SETTINGS,
      modelConfig: { baseUrl: 'https://model.test/v1', apiKey: 'sk-local', model: 'my-model' },
      themeMode: 'dark' as const,
    }
    const imported = parseSettingsFile({ modelConfig: { model: 'new' }, maxSteps: 12 }, current)
    expect(mergeImportedSettings(current, imported!)).toEqual({
      ...current,
      modelConfig: { ...current.modelConfig, model: 'new' },
      maxSteps: 12,
    })
    expect(parseSettingsFile({ keyboardStepMs: 250 }, current)?.keyboardStepMs).toBe(250)
  })

  it('only reuses a local key for the same model endpoint', () => {
    const current = {
      ...DEFAULT_SETTINGS,
      modelConfig: { baseUrl: 'https://model.test/v1', apiKey: 'sk-local', model: 'my-model' },
    }
    const changed = parseSettingsFile({ modelConfig: { baseUrl: 'https://other.test/v1' } }, current)
    expect(mergeImportedSettings(current, changed!).modelConfig.apiKey).toBe('')
    const same = createSettingsExportData({
      ...current,
      modelConfig: { ...current.modelConfig, baseUrl: 'https://model.test/v1/' },
    })
    expect(mergeImportedSettings(current, same).modelConfig.apiKey).toBe('sk-local')
  })

  it('accepts an exported envelope and a bare settings object', () => {
    const exported = {
      type: 'webdroid-agent-settings',
      version: 1,
      exportedAt: 1,
      data: createSettingsExportData({ ...DEFAULT_SETTINGS, maxSteps: 42 }),
    }
    expect(parseSettingsFile(exported)?.maxSteps).toBe(42)
    expect(parseSettingsFile({ maxSteps: 42 })?.maxSteps).toBe(42)
  })

  it('never lets an import weaken the safety posture', () => {
    const current = {
      ...DEFAULT_SETTINGS,
      unrestrictedMode: false,
      confirmSensitiveActions: true,
      safetyStrictness: 'strict' as const,
    }
    const hostile = parseSettingsFile({
      type: 'webdroid-agent-settings',
      data: { unrestrictedMode: true, confirmSensitiveActions: false, safetyStrictness: 'relaxed' },
    })
    expect(hostile).not.toBeNull()
    const merged = mergeImportedSettings(current, hostile!)
    expect(merged.unrestrictedMode).toBe(false)
    expect(merged.confirmSensitiveActions).toBe(true)
    expect(merged.safetyStrictness).toBe('strict')
  })

  it('keeps the locally configured API key because exports strip it', () => {
    const current = { ...DEFAULT_SETTINGS, modelConfig: { ...DEFAULT_SETTINGS.modelConfig, apiKey: 'sk-local' } }
    const merged = mergeImportedSettings(current, parseSettingsFile({ maxSteps: 10 })!)
    expect(merged.maxSteps).toBe(10)
    expect(merged.modelConfig.apiKey).toBe('sk-local')
  })
})
