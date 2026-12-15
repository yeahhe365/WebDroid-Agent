// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_CARDS_KEY, BUILT_IN_APP_CARDS, loadAppCards } from '../lib/appCards'
import { APP_COPY } from '../lib/appCopy'
import { loadSecretRecords } from '../lib/agentResources'
import { appendAuditEntry, loadAuditLog } from '../lib/auditLog'
import { loadMemoryItems, saveMemoryItems } from '../lib/memory'
import { loadSkills, saveSkills } from '../lib/skillStore'
import * as vault from '../lib/secretVault'
import { useLocalResourcesState } from './useLocalResourcesState'

const storageKey = 'webdroid-agent-secrets'
const savedRecord = { id: 'example', label: 'Example', value: 'enc:v1:fixture' }

describe('useLocalResourcesState', () => {
  beforeEach(() => {
    const values = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: vi.fn((key: string) => values.get(key) ?? null),
        setItem: vi.fn((key: string, value: string) => {
          values.set(key, value)
        }),
      },
    })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps editable resource JSON, parsed values, and parse errors together', () => {
    const { result } = renderHook(() => useLocalResourcesState())

    act(() => {
      result.current.updateSecretRecordsJson(
        JSON.stringify([{ id: 'login_password', label: 'Login password', value: 'secret' }]),
      )
    })
    expect(result.current.secretRecords).toEqual([
      { id: 'login_password', label: 'Login password', value: 'secret' },
    ])
    expect(result.current.secretRecordsJsonError).toBeNull()

    act(() => {
      result.current.updateSecretRecordsJson('{')
    })
    expect(result.current.secretRecords).toEqual([
      { id: 'login_password', label: 'Login password', value: 'secret' },
    ])
    expect(result.current.secretRecordsJsonError).toContain('JSON')

    act(() => {
      result.current.resetAppCards()
    })
    expect(result.current.appCards).toEqual(BUILT_IN_APP_CARDS)
    expect(result.current.appCardsJsonError).toBeNull()
  })

  it('never persists initial defaults while restoring records, including in Strict Mode', async () => {
    localStorage.setItem(storageKey, JSON.stringify([savedRecord]))
    vi.mocked(localStorage.setItem).mockClear()
    vi.spyOn(vault, 'decryptSecretValue').mockResolvedValue('restored')
    const { result } = renderHook(() => useLocalResourcesState(), { reactStrictMode: true })

    await waitFor(() => expect(result.current.secretRecords[0]?.value).toBe('restored'))
    expect(localStorage.setItem).not.toHaveBeenCalled()
    expect(loadSecretRecords()).toEqual([savedRecord])
  })

  it('preserves a newer edit when startup finishes late', async () => {
    localStorage.setItem(storageKey, JSON.stringify([savedRecord]))
    let finish!: (value: string) => void
    const deferred = new Promise<string>((resolve) => { finish = resolve })
    const decrypt = vi.spyOn(vault, 'decryptSecretValue').mockReturnValue(deferred)
    const { result } = renderHook(() => useLocalResourcesState())
    await waitFor(() => expect(decrypt).toHaveBeenCalledOnce())

    const draft = JSON.stringify([{ ...savedRecord, value: 'edited' }])
    act(() => result.current.updateSecretRecordsJson(draft))
    await act(async () => { finish('old') })

    expect(result.current.secretRecordsJson).toBe(draft)
    expect(result.current.secretRecords[0]?.value).toBe('edited')
    await waitFor(() => expect(loadSecretRecords()[0]?.value).toBe('edited'))
  })

  it('leaves the stored records untouched when decryption fails', async () => {
    localStorage.setItem(storageKey, JSON.stringify([savedRecord]))
    vi.spyOn(vault, 'decryptSecretValue').mockResolvedValue('')
    const { result } = renderHook(() => useLocalResourcesState())
    await waitFor(() => expect(result.current.secretRecordsJsonError).toBe(APP_COPY['en-US'].secretsLoadFailed))
    expect(result.current.secretRecords).toEqual([])
    expect(loadSecretRecords()).toEqual([savedRecord])
  })

  it('keeps the last valid values while drafts contain invalid or duplicate entries', async () => {
    const { result } = renderHook(() => useLocalResourcesState())
    const tool = { name: 'search', description: 'Search', result: 'ok' }
    const record = { ...savedRecord, value: 'edited' }
    act(() => {
      result.current.updateAppCardsJson('{"example.app":"Card"}')
      result.current.updateCustomToolsJson(JSON.stringify([tool]))
      result.current.updateSecretRecordsJson(JSON.stringify([record]))
    })
    await waitFor(() => expect(loadSecretRecords()).toEqual([record]))
    vi.mocked(localStorage.setItem).mockClear()
    act(() => {
      result.current.updateAppCardsJson('{"new.app":"Edited", "bad": {}}')
      result.current.updateCustomToolsJson(JSON.stringify([tool, tool]))
      result.current.updateSecretRecordsJson('{}')
    })

    expect(result.current.appCardsJsonError).toBeTruthy()
    expect(result.current.appCards['example.app']?.content).toBe('Card')
    expect(result.current.customToolsJsonError).toBeTruthy()
    expect(result.current.customTools).toEqual([tool])
    expect(result.current.secretRecordsJsonError).toBeTruthy()
    expect(result.current.secretRecords).toEqual([record])
    expect(localStorage.setItem).not.toHaveBeenCalled()
  })

  it('updates cards on storage events and preserves newer revisions even before the event arrives', () => {
    localStorage.setItem(APP_CARDS_KEY, '{"my.app":"Initial"}')
    const { result } = renderHook(() => useLocalResourcesState())
    const base = result.current.appCards
    localStorage.setItem(APP_CARDS_KEY, '{"my.app":"Changed"}')
    act(() => { expect(result.current.updateAppCardsJson('{}', base)).toBe(false) })
    expect(result.current.appCardsJsonError).toContain('changed')
    expect(result.current.appCards['my.app'].content).toBe('Changed')
    localStorage.setItem(APP_CARDS_KEY, '{"my.app":"Another edit"}')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: APP_CARDS_KEY })) })
    expect(result.current.appCards['my.app'].content).toBe('Another edit')
    expect(result.current.appCardsJson).toContain('Another edit')
  })

  it('retains the current cards on failed visual edits and retries against the same snapshot', () => {
    const { result } = renderHook(() => useLocalResourcesState())
    const base = result.current.appCards
    vi.mocked(localStorage.setItem).mockImplementationOnce(() => { throw new Error('full') })
    act(() => { expect(result.current.updateAppCardsJson('{}', base)).toBe(false) })
    expect(result.current.appCards).toEqual(BUILT_IN_APP_CARDS)
    expect(result.current.appCardsJsonError).toContain('Could not save')
    act(() => { expect(result.current.updateAppCardsJson('{}', base)).toBe(true) })
    expect(result.current.appCardsJsonError).toBeNull()
    expect(loadAppCards()).toEqual({})
  })

  it('keeps the last persisted snapshot for a settings edit retried after a quota error', () => {
    const { result } = renderHook(() => useLocalResourcesState())
    vi.mocked(localStorage.setItem).mockImplementationOnce(() => { throw new Error('full') })
    act(() => { expect(result.current.updateAppCardsJson('{}')).toBe(false) })
    expect(result.current.appCards).toEqual({})
    expect(loadAppCards()).toEqual(BUILT_IN_APP_CARDS)
    act(() => { expect(result.current.updateAppCardsJson('{}')).toBe(true) })
    expect(loadAppCards()).toEqual({})
  })

  it('uses memory and reports write failures when the browser blocks storage', async () => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new Error('Storage blocked') },
    })
    const copy = APP_COPY['zh-CN']
    const { result } = renderHook(() => useLocalResourcesState(copy))
    expect(result.current.appCards).toEqual(BUILT_IN_APP_CARDS)
    await act(async () => {
      result.current.updateAppCardsJson('{}')
      result.current.updateCustomToolsJson('[]')
      result.current.updateSecretRecordsJson('[]')
    })
    expect(result.current.appCards).toEqual({})
    expect(result.current.appCardsJsonError).toBe(copy.settingsNotSaved)
    expect(result.current.customToolsJsonError).toBe(copy.settingsNotSaved)
    expect(result.current.secretRecordsJsonError).toBe(copy.settingsNotSaved)
    expect(loadMemoryItems()).toEqual([])
    expect(saveMemoryItems(['note'])).toBe(false)
    expect(loadSkills()).toEqual([])
    expect(saveSkills([])).toBe(false)
    const entry = { type: 'sensitive_action_cancelled', timestamp: 1 } as const
    expect(appendAuditEntry(entry)).toEqual([entry])
    expect(loadAuditLog()).toEqual([])
  })
})
