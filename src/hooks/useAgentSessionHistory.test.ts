// @vitest-environment jsdom

import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeviceScreenshot } from '../adapters/deviceTypes'
import {
  createAgentThread,
  recordThreadStatus,
  recordThreadTurnExecution,
  recordThreadUserMessage,
  type AgentThread,
  startThreadTurn,
} from '../lib/agentThread'
import { APP_COPY } from '../lib/appCopy'
import { DEFAULT_SETTINGS } from '../lib/settings'
import { beginThreadRun } from '../lib/taskRuns'
import * as stores from '../lib/threadStore'
import { summarizeSession, useAgentSessionHistory } from './useAgentSessionHistory'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function renderHistory(store: stores.AgentThreadStore) {
  vi.spyOn(stores, 'createIndexedDbThreadStore').mockReturnValue(store)
  const addLog = vi.fn()
  const onSessionStateChange = vi.fn()
  const history = renderHook((currentSettings) => useAgentSessionHistory({
    addLog,
    copy: APP_COPY['en-US'],
    currentSettings,
    initialSettings: DEFAULT_SETTINGS,
    onSessionStateChange,
  }), { initialProps: DEFAULT_SETTINGS })
  return { ...history, addLog, onSessionStateChange }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('useAgentSessionHistory', () => {
  it('loads searchable text only, without switching chats or restoring a device snapshot', async () => {
    const first = createAgentThread('Earlier request', { now: 1 })
    const latest = createAgentThread('Current', { now: 2 })
    first.messages.push({ id: 'obs', role: 'observation', content: 'private screen' })
    const store = stores.createMemoryThreadStore([first, latest])
    const { result, onSessionStateChange } = renderHistory(store)
    await act(async () => {})
    onSessionStateChange.mockClear()
    expect(await result.current.loadHistoryMessages(first.id)).toEqual([first.messages[0]])
    expect(result.current.activeThreadId).toBe(latest.id)
    expect(onSessionStateChange).not.toHaveBeenCalled()
  })

  it('refreshes an older tab on conflict without masking newer records in backups', async () => {
    const original = createAgentThread('First')
    const store = stores.createMemoryThreadStore([original])
    const a = renderHistory(store)
    const b = renderHistory(store)
    await act(async () => {})
    await act(async () => {
      recordThreadUserMessage(a.result.current.ensureSession(), 'Latest reply')
      await a.result.current.syncConversation()
      recordThreadStatus(b.result.current.ensureSession(), 'stopped', 'Old request timed out')
      await expect(b.result.current.syncConversation('claim_exchange')).rejects.toBeInstanceOf(stores.ThreadConflictError)
    })
    expect(b.addLog).toHaveBeenCalledWith(expect.objectContaining({ tone: 'warn', title: APP_COPY['en-US'].threadChanged }))
    expect(b.result.current.conversation.at(-1)?.content).toBe('Latest reply')
    expect((await b.result.current.exportChatHistory())?.threads[0].messages.at(-1)?.content).toBe('Latest reply')
    await act(async () => {
      await store.clear()
      await b.result.current.syncConversation()
    })
    expect(b.result.current.activeThreadId).not.toBe(original.id)
    expect(b.result.current.threadSummaries).toEqual([])
    expect((await b.result.current.exportChatHistory())?.count).toBe(0)
  })

  it('only recovers interrupted work when no other tab owns the run', async () => {
    const running = createAgentThread('Still active')
    recordThreadStatus(running, 'running')
    const store = stores.createMemoryThreadStore([running])
    let owned = true
    const request = vi.fn(async (_: string, options: { ifAvailable: boolean }, use: (lock: unknown) => unknown) => {
      expect(options.ifAvailable).toBe(true)
      return use(owned ? null : {})
    })
    vi.stubGlobal('navigator', { locks: { request } })
    const { result, addLog } = renderHistory(store)
    await act(async () => {})
    expect(result.current.activeThreadId).not.toBe(running.id)
    expect(addLog).toHaveBeenCalledWith(expect.objectContaining({ title: APP_COPY['en-US'].chatThreadBusy }))
    expect((await store.loadLatest())?.status).toBe('running')
    owned = false
    await act(async () => {
      expect(await result.current.selectHistoryThread(running.id)).toBe(true)
    })
    expect(result.current.activeThreadId).toBe(running.id)
    expect((await store.loadLatest())?.status).toBe('stopped')
  })

  it('reports failed saves to the command sender while regular history updates remain best effort', async () => {
    const store = stores.createMemoryThreadStore()
    const rejection = new Error('Quota exceeded')
    vi.spyOn(store, 'save').mockRejectedValue(rejection)
    const { result, addLog } = renderHistory(store)
    await act(async () => {
      recordThreadUserMessage(result.current.ensureSession(), 'Go back')
      await result.current.syncConversation()
      await expect(result.current.syncConversation('before_device_write')).rejects.toBe(rejection)
    })
    expect(addLog).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tone: 'warn', detail: 'Quota exceeded' }))
  })

  it('accepts a successful write checkpoint in memory-only mode', async () => {
    const store = { ...stores.createMemoryThreadStore(), unavailableReason: 'Private browser window' }
    const { result } = renderHistory(store)
    const session = result.current.ensureSession()
    await act(async () => {
      recordThreadUserMessage(session, 'Go back')
      await result.current.syncConversation('before_device_write')
    })
    expect((await store.load(session.id))?.task).toBe('Go back')
  })

  it('keeps the newest conversation available to switch back to and export after a failed save', async () => {
    const old = createAgentThread('First request', { now: 200 })
    const other = createAgentThread('Other thread', { now: 100 })
    const store = stores.createMemoryThreadStore([old, other])
    vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('Quota exceeded'))
    const { result } = renderHistory(store)
    await act(async () => {})
    await act(async () => {
      const thread = result.current.ensureSession()
      recordThreadUserMessage(thread, 'Keep this follow-up')
      addWaitTurn(thread, 300, 10).promptContext = 'Runtime prompt'
      await result.current.syncConversation()
      expect(await result.current.selectHistoryThread(other.id)).toBe(true)
    })
    const exported = await result.current.exportChatHistory()
    expect(exported?.count).toBe(2)
    expect(exported?.threads[0].messages.at(-1)?.content).toBe('Keep this follow-up')
    expect(exported?.threads[0].turns[0].promptContext).toBe('')
    await act(async () => {
      expect(await result.current.selectHistoryThread(old.id)).toBe(true)
    })
    expect(result.current.conversation.at(-1)?.content).toBe('Keep this follow-up')
    await act(async () => {
      recordThreadUserMessage(result.current.ensureSession(), 'Saving works again')
      await result.current.syncConversation()
    })
    expect((await store.load(old.id))?.messages.map(({ content }) => content)).toEqual([
      'First request', 'Keep this follow-up', 'Saving works again',
    ])
    await store.delete(old.id)
    expect((await result.current.exportChatHistory())?.count).toBe(1)
  })

  it.each(['delete', 'clear'])('removes a memory-only conversation on %s', async (action) => {
    const store = stores.createMemoryThreadStore()
    vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('Quota exceeded'))
    const { result } = renderHistory(store)
    const thread = result.current.ensureSession()
    await act(async () => {
      recordThreadUserMessage(thread, 'Temporary chat')
      await result.current.syncConversation()
      result.current.startNewSession()
    })
    expect(result.current.threadSummaries.map(({ id }) => id)).toEqual([thread.id])
    await act(async () => {
      if (action === 'clear') await result.current.clearHistoryThreads()
      else await result.current.deleteHistoryThread(thread.id)
      expect(await result.current.selectHistoryThread(thread.id)).toBe(false)
    })
    expect(result.current.threadSummaries).toEqual([])
    expect((await result.current.exportChatHistory())?.count).toBe(0)
  })

  it('does not bring a deleted chat back when an older save fails late', async () => {
    const old = createAgentThread('First request')
    const store = stores.createMemoryThreadStore([old])
    const saving = deferred<void>()
    vi.spyOn(store, 'save').mockImplementationOnce(async () => {
      await saving.promise
      throw new Error('Quota exceeded')
    })
    const { result } = renderHistory(store)
    await act(async () => {})
    await act(async () => {
      const pending = result.current.syncConversation()
      await result.current.deleteHistoryThread(old.id)
      saving.resolve()
      await pending
    })
    expect(result.current.threadSummaries).toEqual([])
    expect((await result.current.exportChatHistory())?.count).toBe(0)
  })

  it('preserves a failed save across a late success from the same mutable thread', async () => {
    const store = stores.createMemoryThreadStore()
    const saving = deferred<void>()
    vi.spyOn(store, 'save').mockReturnValueOnce(saving.promise).mockRejectedValueOnce(new Error('Quota exceeded'))
    const { result } = renderHistory(store)
    const thread = result.current.ensureSession()
    await act(async () => {
      recordThreadUserMessage(thread, 'First')
      const first = result.current.syncConversation()
      recordThreadUserMessage(thread, 'Second')
      await result.current.syncConversation()
      result.current.startNewSession()
      saving.resolve()
      await first
    })
    recordThreadUserMessage(thread, 'Old callback')
    expect((await result.current.exportChatHistory())?.threads[0].messages.map(({ content }) => content))
      .toEqual(['First', 'Second'])
  })

  it('keeps the phone binding local, even for an active chat replaced by an import', async () => {
    const original = createAgentThread('Find a train')
    original.deviceBinding = { taskId: original.taskId, key: 'sha256:' + 'a'.repeat(64) }
    const store = stores.createMemoryThreadStore([original])
    const { result } = renderHistory(store)
    await act(async () => {})
    expect(result.current.ensureSession().deviceBinding).toEqual(original.deviceBinding)
    expect((await result.current.exportChatHistory())?.threads[0]).not.toHaveProperty('deviceBinding')
    expect((await store.load(original.id))?.deviceBinding).toEqual(original.deviceBinding)
    await act(async () => { expect(await result.current.importChatHistory([original])).toBe(1) })
    expect(result.current.ensureSession()).not.toHaveProperty('deviceBinding')
    expect((await store.load(original.id))).not.toHaveProperty('deviceBinding')
    expect(original.deviceBinding).toBeDefined()
  })

  it('uses the committed import even when reading back the active chat fails', async () => {
    const old = createAgentThread('Old version')
    const store = stores.createMemoryThreadStore([old])
    const { result } = renderHistory(store)
    await act(async () => {})
    const updated = createAgentThread('Imported', { id: old.id })
    const load = vi.spyOn(store, 'load').mockRejectedValueOnce(new Error('Read failed'))
    await act(async () => {
      expect(await result.current.importChatHistory([updated])).toBe(1)
    })
    load.mockRestore()
    await act(async () => {
      recordThreadUserMessage(result.current.ensureSession(), 'Continue')
      await result.current.syncConversation()
    })
    expect((await store.load(old.id))?.messages.map(({ content }) => content)).toEqual(['Imported', 'Continue'])
    expect(updated.messages).toHaveLength(1)
  })

  it('persists early messages even if another chat starts before restoration completes', async () => {
    const old = createAgentThread('Previous session')
    const store = stores.createMemoryThreadStore([old])
    const restoring = deferred<AgentThread>()
    vi.spyOn(store, 'loadLatest').mockReturnValue(restoring.promise)
    const { result } = renderHistory(store)
    const first = result.current.ensureSession()
    act(() => {
      recordThreadUserMessage(first, 'Early message')
      result.current.syncConversation()
      result.current.startNewSession()
    })
    const nextId = result.current.activeThreadId
    await act(async () => restoring.resolve(old))
    expect(result.current.activeThreadId).toBe(nextId)
    expect(result.current.conversation).toEqual([])
    expect((await store.load(first.id))?.task).toBe('Early message')
  })

  it('accepts only the most recent selection and ignores older results after new messages', async () => {
    const store = stores.createMemoryThreadStore()
    const first = createAgentThread('First')
    const second = createAgentThread('Second')
    const slow = deferred<AgentThread>()
    vi.spyOn(store, 'load').mockReturnValueOnce(slow.promise).mockResolvedValueOnce(second)
    const { result, onSessionStateChange } = renderHistory(store)
    const olderSelection = result.current.selectHistoryThread(first.id)
    await act(async () => {
      expect(await result.current.selectHistoryThread(second.id)).toBe(true)
      slow.resolve(first)
      expect(await olderSelection).toBe(false)
    })
    const late = deferred<AgentThread>()
    vi.mocked(store.load).mockReturnValueOnce(late.promise)
    const switching = result.current.selectHistoryThread(first.id)
    await act(async () => {
      recordThreadUserMessage(result.current.ensureSession(), 'Stay here')
      result.current.syncConversation()
      late.resolve(first)
      expect(await switching).toBe(false)
    })
    expect(result.current.activeThreadId).toBe(second.id)
    expect(result.current.conversation.at(-1)?.content).toBe('Stay here')
    expect(onSessionStateChange).toHaveBeenCalledTimes(1)
  })

  it('discards a delayed history list and selection once history is cleared', async () => {
    const old = createAgentThread('Deleted')
    const store = stores.createMemoryThreadStore([old])
    const summaries = await store.list()
    const listing = deferred<stores.AgentThreadSummary[]>()
    vi.spyOn(store, 'list').mockReturnValueOnce(listing.promise)
    const selecting = deferred<AgentThread>()
    vi.spyOn(store, 'load').mockReturnValueOnce(selecting.promise)
    const { result } = renderHistory(store)
    await act(async () => {})
    const selection = result.current.selectHistoryThread(old.id)
    await act(async () => {
      expect(await result.current.clearHistoryThreads()).toBe(true)
      listing.resolve(summaries)
      selecting.resolve(old)
      expect(await selection).toBe(false)
    })
    expect(result.current.threadSummaries).toEqual([])
    expect(result.current.conversation).toEqual([])
    expect(await store.loadAll()).toEqual([])
  })

  it('keeps a successful delete even when the next list request fails', async () => {
    const old = createAgentThread('Delete me')
    const store = stores.createMemoryThreadStore([old])
    const { result } = renderHistory(store)
    await act(async () => {})
    vi.spyOn(store, 'list').mockRejectedValueOnce(new Error('Could not list threads'))
    await act(async () => {
      expect(await result.current.deleteHistoryThread(old.id)).toEqual({
        deleted: true, resetActiveThread: true,
      })
    })
    expect(result.current.threadSummaries).toEqual([])
    expect(result.current.conversation).toEqual([])
  })

  it('reloads an imported replacement of the active thread and keeps later messages on it', async () => {
    const old = createAgentThread('Old version')
    const store = stores.createMemoryThreadStore([old])
    const { result } = renderHistory(store)
    await act(async () => {})
    await act(async () => {
      const updated = createAgentThread('Imported', { id: old.id })
      expect(await result.current.importChatHistory([updated])).toBe(1)
    })
    expect(result.current.conversation[0].content).toBe('Imported')
    await act(async () => {
      recordThreadUserMessage(result.current.ensureSession(), 'Continue')
      result.current.syncConversation()
    })
    expect((await store.load(old.id))?.messages.map(({ content }) => content)).toEqual([
      'Imported', 'Continue',
    ])
  })

  it('does not resurrect a thread removed by another tab on a settings change', async () => {
    const old = createAgentThread('Removed elsewhere')
    const store = stores.createMemoryThreadStore([old])
    const { rerender } = renderHistory(store)
    await act(async () => {})
    await store.clear()
    await act(async () => rerender({ ...DEFAULT_SETTINGS, themeMode: 'dark' }))
    expect(await store.list()).toEqual([])
  })
})

const screenshot: DeviceScreenshot = {
  bytes: new Uint8Array([1, 2, 3]),
  dataUrl: 'data:image/png;base64,abc',
  screen: { width: 1080, height: 2400 },
}

function addWaitTurn(thread: AgentThread, now: number, tokens: number) {
  const action = { action: 'wait' as const, ms: 100 }
  return startThreadTurn(thread, {
    index: thread.turns.length + 1,
    task: thread.task,
    promptContext: '',
    modelOutput: JSON.stringify(action),
    action,
    executionAction: action,
    preview: 'wait',
    deviceSnapshot: { currentApp: 'Settings', deviceState: { app: 'Settings' } },
    timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
    usage: { inputTokens: tokens - 1, outputTokens: 1, totalTokens: tokens },
    now,
  })
}

describe('summarizeSession', () => {
  it('keeps earlier steps and tokens when the user adds instructions mid-run', () => {
    const thread = createAgentThread('Find trains', { now: 100 })
    beginThreadRun(thread, { modelConfig: { model: 'model' }, now: 150 })
    recordThreadStatus(thread, 'running', undefined, { now: 151 })
    addWaitTurn(thread, 160, 15)
    recordThreadUserMessage(thread, 'Only direct trains', { now: 170 })
    addWaitTurn(thread, 180, 23)
    recordThreadStatus(thread, 'paused', 'Paused', { now: 190 })
    // Retention can remove the status event while the run record survives.
    thread.events = thread.events.filter((event) => event.type !== 'status_change')
    expect(summarizeSession(thread)).toMatchObject({
      runStartedAt: 150, runFinishedAt: 190, runStepCount: 2, runTokenCount: 38,
    })
  })

  it('starts fresh on resume even when both runs share a timestamp and user message', () => {
    const thread = createAgentThread('Find trains', { now: 100 })
    beginThreadRun(thread, { modelConfig: { model: 'model' }, now: 120 })
    addWaitTurn(thread, 150, 10)
    recordThreadStatus(thread, 'paused', 'Paused', { now: 150 })
    beginThreadRun(thread, { modelConfig: { model: 'model' }, now: 150 })
    const starting = summarizeSession(thread)
    expect(starting.runStepCount).toBe(0)
    expect(starting.runTokenCount).toBeUndefined()
    expect(starting.runFinishedAt).toBeUndefined()
    expect(starting.latestStatusMessage).toBeUndefined()
    addWaitTurn(thread, 150, 20)
    recordThreadStatus(thread, 'done', 'Complete', { now: 180 })
    expect(summarizeSession(thread)).toMatchObject({
      runStartedAt: 150, runFinishedAt: 180, runStepCount: 1, runTokenCount: 20, turnCount: 2,
    })
    recordThreadUserMessage(thread, 'Check battery', { now: 190 })
    const next = summarizeSession(thread)
    expect(next.runStepCount).toBe(0)
    expect(next.runFinishedAt).toBeUndefined()
    expect(next.latestStatusMessage).toBeUndefined()
  })

  it('estimates run timing and counts from messages and events in legacy chats', () => {
    const thread = createAgentThread('First request', { now: 100 })
    addWaitTurn(thread, 140, 10)
    recordThreadUserMessage(thread, 'Second request', { now: 150 })
    addWaitTurn(thread, 170, 20)
    recordThreadStatus(thread, 'done', 'Complete', { now: 180 })
    expect(summarizeSession(thread)).toMatchObject({
      runStartedAt: 150, runFinishedAt: 180, runStepCount: 1, runTokenCount: 20,
    })
  })

  it('carries the structured takeover kind into the session summary', () => {
    const thread = createAgentThread('Enter the code', { now: 1000 })
    const action = {
      action: 'take_over' as const,
      kind: 'captcha' as const,
      message: 'Enter the one-time code.',
    }
    startThreadTurn(thread, {
      index: 1,
      task: 'Enter the code',
      promptContext: 'Task: Enter the code',
      modelOutput: '{"action":"take_over","kind":"captcha"}',
      action,
      executionAction: action,
      preview: 'take over: Enter the one-time code.',
      deviceSnapshot: {
        currentApp: 'Chrome',
        deviceState: { app: 'Chrome', packageName: 'com.android.chrome' },
        screenshot,
      },
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
      now: 1100,
    })
    recordThreadStatus(thread, 'awaiting_takeover', undefined, { now: 1200 })

    const summary = summarizeSession(thread)

    expect(summary.latestTakeoverKind).toBe('captcha')
    expect(summary.latestStatusMessage).toBe('Enter the one-time code.')
  })

  it('uses the kind recorded by the local safety policy', () => {
    const thread = createAgentThread('Sign in', { now: 2000 })
    const action = { action: 'input_text' as const, text: 'hunter2' }
    const turn = startThreadTurn(thread, {
      index: 1,
      task: 'Sign in',
      promptContext: 'Task: Sign in',
      modelOutput: '{"action":"input_text","text":"hunter2"}',
      action,
      executionAction: action,
      preview: 'input text "hunter2"',
      deviceSnapshot: {
        currentApp: 'Chrome',
        deviceState: { app: 'Chrome', packageName: 'com.android.chrome' },
        screenshot,
      },
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
      now: 2100,
    })
    recordThreadTurnExecution(thread, turn.id, {
      executionResult:
        'Safety policy requires manual takeover for login, password, captcha, or verification-code steps.',
      safetyDecision: 'take_over',
      takeoverKind: 'login',
      success: false,
      now: 2200,
    })
    recordThreadStatus(thread, 'awaiting_takeover', 'Safety policy requires manual takeover.', {
      now: 2300,
    })

    const summary = summarizeSession(thread)

    expect(summary.latestTakeoverKind).toBe('login')
  })

  it('carries the structured review kind into the session summary', () => {
    const thread = createAgentThread('Choose an account', { now: 3000 })
    recordThreadStatus(thread, 'awaiting_review', 'Which account should I use', {
      reviewKind: 'answer',
      now: 3100,
    })

    const summary = summarizeSession(thread)

    expect(summary.latestReviewKind).toBe('answer')
  })
})
