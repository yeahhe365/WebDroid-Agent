// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deleteTaskTemplate,
  fillTaskTemplate,
  readTaskTemplates,
  saveTaskTemplate,
  taskTemplateFields,
} from './taskTemplates'

const STORAGE_KEY = 'webdroid.taskTemplates.v1'

function createTestStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, String(value)),
  }
}

beforeEach(() => {
  vi.stubGlobal('localStorage', createTestStorage())
  localStorage.clear()
})

afterEach(() => vi.unstubAllGlobals())

describe('task templates', () => {
  it('stores reusable prompts locally and removes an existing entry', () => {
    expect(saveTaskTemplate('Train', 'Check {{date}} from {{origin}}.', { id: 'train', now: 123 })).toEqual({
      id: 'train',
      name: 'Train',
      prompt: 'Check {{date}} from {{origin}}.',
      createdAt: 123,
    })
    expect(readTaskTemplates()).toHaveLength(1)
    expect(deleteTaskTemplate('train')).toBe(true)
    expect(readTaskTemplates()).toEqual([])
  })

  it('returns unique placeholders and fills all repeated occurrences without mutating the prompt', () => {
    const prompt = 'Compare {{ date }} from {{city}} with other places in {{city}}.'
    const fields = taskTemplateFields(prompt)
    expect(fields).toEqual(['date', 'city'])
    expect(fillTaskTemplate(prompt, { date: 'Friday', city: 'Taipei' })).toBe(
      'Compare Friday from Taipei with other places in Taipei.',
    )
    expect(prompt).toBe('Compare {{ date }} from {{city}} with other places in {{city}}.')
  })

  it('does not overwrite saved templates after a transient read failure', () => {
    const first = saveTaskTemplate('Train', 'Check tomorrow', { id: 'train' })
    const getItem = vi.spyOn(localStorage, 'getItem')
    const fail = () => { throw new Error('Read failed') }
    getItem.mockImplementationOnce(fail)
    expect(saveTaskTemplate('Flight', 'Check today')).toBeNull()
    getItem.mockImplementationOnce(fail)
    expect(deleteTaskTemplate('train')).toBe(false)
    expect(readTaskTemplates()).toEqual([first])
  })

  it.each(['{', '{}', '', '[null]'])('preserves unreadable template data during edits (%s)', (value) => {
    localStorage.setItem(STORAGE_KEY, value)
    expect(saveTaskTemplate('Train', 'Check tomorrow')).toBeNull()
    expect(deleteTaskTemplate('train')).toBe(false)
    expect(localStorage.getItem(STORAGE_KEY)).toBe(value)
  })

  it('never claims to have saved or removed a template without a storage backend', () => {
    vi.stubGlobal('localStorage', undefined)
    expect(saveTaskTemplate('Train', 'Check tomorrow')).toBeNull()
    expect(deleteTaskTemplate('train')).toBe(false)
  })

  it('ignores malformed stored records and rejects blank templates', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([{ id: 'bad', prompt: 9 }, null]))
    expect(readTaskTemplates()).toEqual([])
    expect(saveTaskTemplate('   ', 'Task')).toBeNull()
    expect(saveTaskTemplate('Task', ' ')).toBeNull()
  })
})
