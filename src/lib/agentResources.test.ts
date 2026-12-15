import { afterEach, describe, expect, it, vi } from 'vitest'
import * as vault from './secretVault'
import {
  customToolDescriptors,
  loadCustomToolDefinitions,
  loadSecretRecords,
  normalizeCustomToolDefinitions,
  normalizeSecretRecords,
  parseCustomToolDefinitionsJson,
  parseSecretRecordsJson,
  resolveCustomTool,
  resolveSecretValue,
  saveCustomToolDefinitions,
  saveSecretRecords,
  secretDescriptors,
} from './agentResources'

function memoryStorage(initial: Record<string, string>) {
  return {
    getItem: (key: string) => initial[key] ?? null,
    setItem: () => undefined,
  }
}

describe('agent resources', () => {
  afterEach(() => vi.restoreAllMocks())

  it('rejects malformed edits atomically while keeping legacy reads tolerant', () => {
    const record = { id: 'fixture', label: 'Fixture', value: 'value' }
    const tool = { name: 'fixture', description: 'Test', result: 'ok' }
    const secrets = JSON.stringify([record, record])
    const tools = JSON.stringify([tool, { ...tool, name: '' }])
    const storage = memoryStorage({
      'webdroid-agent-secrets': secrets,
      'webdroid-agent-custom-tools': tools,
    })
    expect(loadSecretRecords(storage)).toEqual([record])
    expect(loadCustomToolDefinitions(storage)).toEqual([tool])
    expect(() => parseSecretRecordsJson(secrets)).toThrow(TypeError)
    expect(() => parseCustomToolDefinitionsJson(tools)).toThrow(TypeError)
    expect(() => parseCustomToolDefinitionsJson('{}')).toThrow(TypeError)
    expect(parseSecretRecordsJson('[]')).toEqual([])
    expect(parseCustomToolDefinitionsJson('[]')).toEqual([])
  })

  it('skips superseded saves even if an earlier write is still preparing its value', async () => {
    const storage = { getItem: () => null, setItem: vi.fn() }
    const item = { id: 'example', label: 'Example', value: 'first' }
    let finish!: (ids: string[]) => void
    const deferred = new Promise<string[]>((resolve) => { finish = resolve })
    const encrypt = vi.spyOn(vault, 'encryptSecretValues').mockReturnValueOnce(deferred)
    const first = saveSecretRecords([item], storage)
    await vi.waitFor(() => expect(encrypt).toHaveBeenCalledOnce())
    const second = saveSecretRecords([{ ...item, value: 'second' }], storage)
    const clear = saveSecretRecords([], storage)
    finish([])

    await expect(Promise.all([first, second, clear])).resolves.toEqual([false, false, true])
    expect(storage.setItem).toHaveBeenCalledExactlyOnceWith('webdroid-agent-secrets', '[]')
  })

  it('recovers after a failed asynchronous save without replacing stored data', async () => {
    const storage = { getItem: () => null, setItem: vi.fn() }
    vi.spyOn(vault, 'encryptSecretValues').mockRejectedValueOnce(new Error('Unavailable'))
    const item = { id: 'example', label: 'Example', value: 'first' }
    await expect(saveSecretRecords([item], storage)).resolves.toBe(false)
    expect(storage.setItem).not.toHaveBeenCalled()
    await expect(saveSecretRecords([], storage)).resolves.toBe(true)
    expect(storage.setItem).toHaveBeenCalledOnce()
  })

  it('normalizes secrets and exposes prompt-safe descriptors', () => {
    const records = normalizeSecretRecords([
      { id: 'gmail_password', label: 'Gmail password', value: 'secret' },
      { id: 'bad id', label: 'Bad', value: 'skip' },
      { id: 'empty_secret', label: 'Empty', value: '' },
    ])

    expect(records).toEqual([
      { id: 'gmail_password', label: 'Gmail password', value: 'secret' },
    ])
    expect(secretDescriptors(records)).toEqual([
      { id: 'gmail_password', label: 'Gmail password' },
    ])
    expect(resolveSecretValue(records, 'gmail_password')).toBe('secret')
  })

  it('normalizes configured custom tools', () => {
    const tools = normalizeCustomToolDefinitions([
      {
        name: 'lookup_order',
        description: 'Lookup a local fixture.',
        result: 'Order is ready.',
      },
      {
        name: 'bad tool',
        description: 'Invalid name.',
        result: 'skip',
      },
    ])

    expect(customToolDescriptors(tools)).toEqual([
      { name: 'lookup_order', description: 'Lookup a local fixture.' },
    ])
    expect(resolveCustomTool(tools, 'lookup_order')?.result).toBe('Order is ready.')
  })

  it('reports a refused write instead of throwing from a mount effect', async () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError') } }

    expect(saveCustomToolDefinitions([], storage)).toBe(false)
    await expect(saveSecretRecords([], storage)).resolves.toBe(false)
  })

  it('falls back to empty editable resources when stored JSON is invalid', () => {
    const storage = memoryStorage({
      'webdroid-agent-secrets': '{bad json',
      'webdroid-agent-custom-tools': '{bad json',
    })

    expect(loadSecretRecords(storage)).toEqual([])
    expect(loadCustomToolDefinitions(storage)).toEqual([])
  })
})
