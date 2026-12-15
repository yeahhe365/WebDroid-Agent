import { describe, expect, it, vi } from 'vitest'
import { addAutomaticMemory, MAX_MEMORY_ITEMS, loadMemoryItems, rememberMemoryItem, saveMemoryItems, type MemoryStorage } from './memory'

function memoryStorage(initial: Record<string, string> = {}): MemoryStorage {
  const values = { ...initial }
  return {
    getItem: vi.fn((key: string) => values[key] ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values[key] = value
    }),
  }
}

describe('memory persistence', () => {
  it('loads no memory from empty or invalid storage', () => {
    expect(loadMemoryItems(memoryStorage())).toEqual([])
    expect(loadMemoryItems(memoryStorage({ 'webdroid-agent-memory': 'not json' }))).toEqual([])
  })

  it('normalizes saved memory items and strips SMS codes', () => {
    const storage = memoryStorage()

    saveMemoryItems([' Gmail account ', '', 'Gmail account', ' SMS code is 123456 '], storage)

    expect(storage.setItem).toHaveBeenCalledWith(
      'webdroid-agent-memory',
      JSON.stringify(['Gmail account']),
    )
  })

  it('filters sensitive records on load and when handling new entries', () => {
    const notes = ['Use transit', '验证码 １２ ３４', 'password is abcd']
    const storage = memoryStorage({ 'webdroid-agent-memory': JSON.stringify(notes) })
    expect(loadMemoryItems(storage)).toEqual(['Use transit'])
    expect(rememberMemoryItem(notes, '验证码 123456')).toEqual(['Use transit'])
    expect(saveMemoryItems(notes, storage)).toBe(true)
    expect(storage.setItem).toHaveBeenCalledWith('webdroid-agent-memory', '["Use transit"]')
  })

  it('rejects stale edits and leaves unreadable data intact', () => {
    const storage = memoryStorage({ 'webdroid-agent-memory': '["changed"]' })
    expect(saveMemoryItems([], storage, ['original'])).toBe(false)
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(saveMemoryItems([], storage, ['changed'])).toBe(true)
    const bad = memoryStorage({ 'webdroid-agent-memory': '{' })
    expect(saveMemoryItems(['new'], bad)).toBe(false)
    expect(bad.setItem).not.toHaveBeenCalled()
  })

  it('moves repeated memories to the newest position', () => {
    expect(rememberMemoryItem(['first', 'second'], ' first ')).toEqual(['second', 'first'])
  })

  it('keeps every managed entry when automatic memory is full, but still moves duplicates', () => {
    const items = Array.from({ length: MAX_MEMORY_ITEMS }, (_, i) => `note ${i}`)
    expect(addAutomaticMemory(items, 'new')).toBeNull()
    expect(addAutomaticMemory(items, ' note 0 ')).toEqual([...items.slice(1), 'note 0'])
    expect(addAutomaticMemory(items, '验证码 123456')).toEqual(items)
    expect(addAutomaticMemory(items.slice(1), 'new')).toEqual([...items.slice(1), 'new'])
  })

  it('keeps the newest bounded memory items', () => {
    const items = Array.from({ length: 60 }, (_, index) => `memory ${index}`)

    const remembered = rememberMemoryItem(items, 'latest')

    expect(remembered).toHaveLength(48)
    expect(remembered[0]).toBe('memory 13')
    expect(remembered.at(-1)).toBe('latest')
  })
})


describe('memory storage failures', () => {
  it('returns no items when reading storage throws', () => {
    const storage: MemoryStorage = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => undefined,
    }
    expect(loadMemoryItems(storage)).toEqual([])
  })

  it('reports a refused write instead of throwing', () => {
    const storage: MemoryStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError')
      },
    }
    expect(saveMemoryItems(['note'], storage)).toBe(false)
  })
})
