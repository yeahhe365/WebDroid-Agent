import { useEffect, useRef, useState } from 'react'
import type { AgentConversationMessage } from '../lib/openAiTypes'
import type { AgentThreadSummary } from '../lib/threadStore'

export type LoadHistoryMessages = (threadId: string) => Promise<AgentConversationMessage[]>
type Hit = { id: string; snippet: string }
type Search = { query: string; rows: AgentThreadSummary[]; hits: Map<string, Hit>; incomplete: boolean; done: boolean }

// Match the most recent visible answer or request. Never search device observations.
function match(messages: AgentConversationMessage[], query: string): Hit | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const { role, id, content } = messages[i]
    if (role !== 'assistant' && role !== 'user') continue
    const index = content.toLocaleLowerCase().indexOf(query)
    if (index < 0) continue
    const start = Math.max(0, index - 10)
    const end = index + Math.min(query.length, 32) + 24
    return { id, snippet: (start ? '…' : '') + content.slice(start, end).replace(/\s+/g, ' ') + (end < content.length ? '…' : '') }
  }
}

export function useHistorySearch(query: string, rows: AgentThreadSummary[], load?: LoadHistoryMessages) {
  const [result, setResult] = useState<Search>()
  const enabled = Boolean(query && load && rows.length)
  // Reuse only text during a search. Replacing the list also invalidates imports
  // or edits with the same updatedAt timestamp. Closing the panel releases it.
  const cache = useRef(new Map<string, AgentConversationMessage[]>())
  useEffect(() => {
    const messages = cache.current
    return () => messages.clear()
  }, [enabled, load, rows])
  useEffect(() => {
    if (!enabled || !load) return
    let cancelled = false
    const timer = setTimeout(async () => {
      const hits = new Map<string, Hit>()
      let incomplete = false
      // Read one record at a time. A thread can contain large screenshots.
      for (let i = 0; i < rows.length; i++) {
        const { id } = rows[i]
        try {
          const messages = cache.current.get(id) ?? await load(id)
          if (cancelled) return
          if (i < 40 && messages.reduce((n, message) => n + message.content.length, 0) <= 24_000) {
            cache.current.set(id, messages)
          }
          const hit = match(messages, query)
          if (hit) hits.set(id, hit)
        } catch {
          if (cancelled) return
          incomplete = true
        }
        const done = i + 1 === rows.length
        if (done || (i + 1) % 12 === 0) {
          setResult({ query, rows, hits: new Map(hits), incomplete, done })
        }
      }
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [enabled, load, query, rows])
  const current = enabled && result?.query === query && result.rows === rows ? result : undefined
  return { hits: current?.hits, searching: enabled && !current?.done, incomplete: current?.incomplete }
}
