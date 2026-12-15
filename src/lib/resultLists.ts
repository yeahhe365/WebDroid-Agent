import { containsSensitiveData } from './sensitiveFilter'

export const RESULT_LIST_KEY = 'webdroid.results.v1'
export const RESULT_TITLE_LIMIT = 100
export const RESULT_BODY_LIMIT = 12000
const MAX_VERSIONS = 10
const MAX_LISTS = 30

type Text = { title: string; body: string }
export type ResultVersion = Text & { version: number; savedAt: number }
export type ResultList = { id: string; versions: ResultVersion[] }

function isValid({ title, body }: Text) {
  return typeof title === 'string' && title.trim() && title.length <= RESULT_TITLE_LIMIT &&
    typeof body === 'string' && body.trim() && body.length <= RESULT_BODY_LIMIT
}

// Treat an unreadable collection as an error. Only a missing key means there
// are no lists and a new collection can safely be created.
export function readResults(): ResultList[] | null {
  try {
    const raw = localStorage.getItem(RESULT_LIST_KEY)
    if (raw === null) return []
    const lists: ResultList[] = JSON.parse(raw)
    if (Array.isArray(lists) && lists.length <= MAX_LISTS &&
        new Set(lists.map(list => list.id)).size === lists.length && lists.every(list =>
          typeof list.id === 'string' && list.id && Array.isArray(list.versions) &&
          list.versions.length && list.versions.length <= MAX_VERSIONS &&
          list.versions.every((entry: ResultVersion, i: number) => isValid(entry) &&
            Number.isFinite(entry.savedAt) && Number.isSafeInteger(entry.version) && entry.version > 0 &&
            (!i || entry.version < list.versions[i - 1].version)))) return lists
  } catch { /* Preserve malformed data for recovery. */ }
  return null
}

type ResultChange = { lists: ResultList[]; id: string } | 'invalid' | 'sensitive' | 'storage' | 'stale' | 'full'

// Omit next to delete the selected list and all its revisions.
export async function changeResult(base?: ResultList, next?: Text): Promise<ResultChange> {
  const commit = (): ResultChange => {
    const existing = readResults()
    if (!existing) return 'storage'
    const current = existing.find(item => item.id === base?.id)
    if (base && current?.versions[0].version !== base.versions[0].version) return 'stale'
    if (!base && !next) return 'invalid'
    const lists = existing.filter(item => item !== current)
    if (next) {
      if (!isValid(next)) return 'invalid'
      if (lists.length >= MAX_LISTS) return 'full'
      if (containsSensitiveData(`${next.title}\n${next.body}`)) return 'sensitive'
      const title = next.title.trim()
      const body = next.body.trim()
      const latest = current?.versions[0]
      if (current && latest?.title === title && latest.body === body) return { lists: existing, id: current.id }
      const revision = { version: (latest?.version ?? 0) + 1, title, body, savedAt: Date.now() }
      lists.unshift({
        id: current?.id ?? crypto.randomUUID(),
        versions: [revision, ...current?.versions ?? []].slice(0, MAX_VERSIONS),
      })
    }
    localStorage.setItem(RESULT_LIST_KEY, JSON.stringify(lists))
    return { lists, id: lists[0]?.id ?? '' }
  }
  try {
    return globalThis.navigator?.locks ? await navigator.locks.request(RESULT_LIST_KEY, commit) : commit()
  } catch {
    return 'storage'
  }
}

function changedLines(next: string[], before: string[]) {
  const counts = new Map<string, number>()
  for (const line of before) counts.set(line, (counts.get(line) ?? 0) + 1)
  return next.filter(line => {
    const count = counts.get(line) ?? 0
    if (!count) return true
    counts.set(line, count - 1)
    return false
  })
}

export function compareResultLines(next: string, before: string) {
  const lines = (text: string) => text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const a = lines(next)
  const b = lines(before)
  const added = changedLines(a, b)
  const removed = changedLines(b, a)
  const reordered = !added.length && !removed.length && a.some((line, i) => line !== b[i])
  return { added, removed, reordered }
}
