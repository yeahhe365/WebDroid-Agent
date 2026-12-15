// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentConversationMessage } from '../lib/openAiTypes'
import type { AgentThreadSummary } from '../lib/threadStore'
import { useHistorySearch, type LoadHistoryMessages } from './useHistorySearch'

const rows: AgentThreadSummary[] = ['a', 'b'].map(id => ({
  id, title: id, task: id, status: 'done', updatedAt: 1, createdAt: 1,
}))
const replies: AgentConversationMessage[] = [
  { id: '1', role: 'user', content: 'Old query' },
  { id: '2', role: 'assistant', content: 'A new QUERY' },
  { id: '3', role: 'observation', content: 'Do not include this query' },
]
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(250) })

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('searches only visible answers and user messages, updating and removing hits with the list', async () => {
  vi.useFakeTimers()
  const load = vi.fn<LoadHistoryMessages>().mockResolvedValue(replies)
  const { result, rerender } = renderHook(list => useHistorySearch('query', list, load), { initialProps: rows })
  expect(result.current.searching).toBe(true)
  await tick()
  expect(result.current.hits?.get('a')).toEqual({ id: '2', snippet: 'A new QUERY' })
  load.mockResolvedValue([replies[0], replies[2]])
  rerender([rows[0]])
  expect(result.current.hits).toBeUndefined()
  await tick()
  expect([...result.current.hits!.keys()]).toEqual(['a'])
  expect(result.current.hits?.get('a')?.id).toBe('1')
  rerender([])
  expect(result.current.hits).toBeUndefined()
})

it('cancels an older scan during a read and ignores a late result when the text changes', async () => {
  vi.useFakeTimers()
  let finish!: (messages: AgentConversationMessage[]) => void
  const load = vi.fn<LoadHistoryMessages>()
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    .mockResolvedValue(replies)
  const { result, rerender } = renderHook(query => useHistorySearch(query, rows, load), { initialProps: 'old' })
  await tick()
  rerender('new')
  await tick()
  await act(async () => finish(replies))
  expect(load.mock.calls.map(([id]) => id)).toEqual(['a', 'a', 'b'])
  expect(result.current.hits?.get('a')?.id).toBe('2')
  rerender('')
  await tick()
  expect(result.current.hits).toBeUndefined()
  expect(load).toHaveBeenCalledTimes(3)
})

it('signals an incomplete scan while retaining matches from readable conversations', async () => {
  vi.useFakeTimers()
  const load = vi.fn<LoadHistoryMessages>().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValue(replies)
  const { result } = renderHook(() => useHistorySearch('query', rows, load))
  await tick()
  expect(result.current.incomplete).toBe(true)
  expect(result.current.searching).toBe(false)
  expect(result.current.hits?.get('b')?.id).toBe('2')
})

it('reuses recent text between queries, then releases it on close', async () => {
  vi.useFakeTimers()
  const load = vi.fn<LoadHistoryMessages>().mockResolvedValue(replies)
  const { result, rerender } = renderHook(query => useHistorySearch(query, rows, load), { initialProps: 'old' })
  await tick()
  rerender('new')
  await tick()
  expect(result.current.hits?.get('a')?.id).toBe('2')
  expect(load).toHaveBeenCalledTimes(2)
  rerender('')
  rerender('old')
  await tick()
  expect(load).toHaveBeenCalledTimes(4)
})
