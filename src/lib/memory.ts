import { containsSensitiveData } from './sensitiveFilter'
import { truncateRetainedText } from './textRetention'

export type MemoryStorage = Pick<Storage, 'getItem' | 'setItem'>

export const MEMORY_KEY = 'webdroid-agent-memory'
export const MAX_MEMORY_ITEMS = 48
export const MEMORY_ITEM_MAX_LENGTH = 1200

export function isSensitiveMemory(value: string) {
  // “SMS code” is a common label on Android notifications, including copies
  // with spaces between digits. Check before truncating or normalizing notes.
  return containsSensitiveData(value) || /(?:\bsms\s*code|短信码)\s*(?:is|[:=：为是])?(?:\s*\d){4,}/i.test(value.normalize('NFKC'))
}

export function loadMemoryItems(storage?: MemoryStorage): string[] {
  let raw: string | null
  try {
    raw = (storage ?? globalThis.localStorage).getItem(MEMORY_KEY)
  } catch {
    // Storage can throw (private mode / disabled storage); boot with no items.
    return []
  }
  if (!raw) {
    return []
  }

  try {
    return normalizeMemoryItems(JSON.parse(raw))
  } catch {
    return []
  }
}

/** Returns false when the browser refused the write (quota / disabled storage). */
export function saveMemoryItems(
  memoryItems: readonly string[],
  storage?: MemoryStorage,
  expected?: readonly string[],
): boolean {
  try {
    const target = storage ?? globalThis.localStorage
    // A failed read or concurrent edit must never turn an empty view into a
    // replacement for a newer library. The comparison uses normalized rows.
    const raw = target.getItem(MEMORY_KEY)
    const current: unknown = raw === null ? [] : JSON.parse(raw)
    if (!Array.isArray(current)) return false
    if (expected && JSON.stringify(normalizeMemoryItems(current)) !== JSON.stringify(expected)) return false
    target.setItem(MEMORY_KEY, JSON.stringify(normalizeMemoryItems(memoryItems)))
    return true
  } catch {
    return false
  }
}

// Automatic suggestions must never evict a user-managed entry.
export function addAutomaticMemory(items: readonly string[], information: string) {
  const content = normalizeMemoryItem(information)
  if (content && items.length >= MAX_MEMORY_ITEMS && !items.includes(content)) return null
  return rememberMemoryItem(items, content)
}

export function rememberMemoryItem(
  currentItems: readonly string[],
  information: string,
): string[] {
  const content = normalizeMemoryItem(information)
  if (!content) {
    return normalizeMemoryItems(currentItems)
  }

  return normalizeMemoryItems([
    ...currentItems.filter((item) => normalizeMemoryItem(item) !== content),
    content,
  ])
}

function normalizeMemoryItems(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }

  const items: string[] = []
  for (const item of value) {
    const normalized = normalizeMemoryItem(item)
    if (!normalized || items.includes(normalized)) {
      continue
    }
    items.push(normalized)
  }

  return items.slice(-MAX_MEMORY_ITEMS)
}

function normalizeMemoryItem(value: unknown) {
  return typeof value === 'string' && !isSensitiveMemory(value)
    ? truncateRetainedText(value.trim(), MEMORY_ITEM_MAX_LENGTH)
    : ''
}
