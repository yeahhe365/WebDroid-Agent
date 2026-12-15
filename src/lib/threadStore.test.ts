import { IDBFactory } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import type { DeviceScreenshot } from '../adapters/deviceTypes'
import type { AgentAction } from './actionTypes'
import {
  addThreadEvent,
  createAgentThread,
  recallThreadScreenshot,
  recordThreadScreenshot,
  recordThreadTurnExecution,
  recordThreadUserMessage,
  startThreadTurn,
} from './agentThread'
import {
  createHistorySnapshot,
  createIndexedDbThreadStore,
  ThreadConflictError,
  createMemoryThreadStore,
  createSettingsSnapshot,
} from './threadStore'

const screenshot: DeviceScreenshot = {
  bytes: new Uint8Array([1, 2, 3]),
  dataUrl: 'data:image/png;base64,raw',
  modelDataUrl: 'data:image/png;base64,model',
  modelScreen: { width: 540, height: 1200 },
  screen: { width: 1080, height: 2400 },
}

it('notifies history readers after each successful mutation without posting any content and closes senders', async () => {
  const post = vi.fn(), close = vi.fn()
  vi.stubGlobal('BroadcastChannel', class { postMessage = post; close = close })
  try {
    const store = createIndexedDbThreadStore({ indexedDb: new IDBFactory() })
    const thread = createAgentThread('Private chat')
    await store.save(thread)
    const beforeDelete = await store.load(thread.id)
    await store.delete(thread.id)
    await expect(store.save(beforeDelete!)).rejects.toBeInstanceOf(ThreadConflictError)
    await store.clear()
    expect(post.mock.calls).toEqual([[null], [null], [null]])
    expect(close).toHaveBeenCalledTimes(3)
  } finally {
    vi.unstubAllGlobals()
  }
})

describe.each(['memory', 'IndexedDB'])('%s thread revisions', (kind) => {
  function openStores() {
    if (kind === 'memory') {
      const store = createMemoryThreadStore()
      return [store, store]
    }
    const indexedDb = new IDBFactory()
    return [createIndexedDbThreadStore({ indexedDb }), createIndexedDbThreadStore({ indexedDb })]
  }

  it('accepts exactly one concurrent commit even if the timestamp never changes', async () => {
    const [a, b] = openStores()
    const original = createAgentThread('First version', { now: 100 })
    await a.save(original)
    const left = (await a.loadLatest())!
    const [right] = await b.loadAll()
    left.title = 'First writer'
    right.title = 'Second writer'
    const commits = await Promise.allSettled([a.save(left), b.save(right)])
    expect(commits.filter(c => c.status === 'fulfilled')).toHaveLength(1)
    expect(commits.find(c => c.status === 'rejected')?.reason).toBeInstanceOf(ThreadConflictError)
    const winner = commits[0].status === 'fulfilled' ? left : right
    expect((await a.load(original.id))?.title).toBe(winner.title)
    expect((await b.list())[0].title).toBe(winner.title)
    expect(await b.loadLatest()).not.toHaveProperty('historyRevision')
    expect(winner).not.toHaveProperty('historyRevision')
  })

  it.each(['delete', 'clear'])('rejects stale writes and snapshots after %s', async method => {
    const [a, b] = openStores()
    const thread = createAgentThread('Old chat')
    await a.save(thread)
    const stale = (await b.load(thread.id))!
    if (method === 'delete') await a.delete(thread.id)
    else await a.clear()
    await expect(b.save(createHistorySnapshot(stale))).rejects.toBeInstanceOf(ThreadConflictError)
    await expect(a.save(thread)).rejects.toBeInstanceOf(ThreadConflictError)
    expect(await a.list()).toEqual([])
    const replacement = createAgentThread('Replacement', { id: thread.id })
    await a.save(replacement, { replace: true })
    await expect(b.save(stale)).rejects.toBeInstanceOf(ThreadConflictError)
    expect((await b.loadLatest())?.task).toBe('Replacement')
  })

  it('serializes same-instance saves without granting later writes to an earlier snapshot', async () => {
    const [a, b] = openStores()
    const thread = createAgentThread('Test')
    const first = a.save(thread)
    const earlier = createHistorySnapshot(thread)
    thread.title = 'Second'
    const second = a.save(thread)
    const latest = createHistorySnapshot(thread)
    thread.title = 'Unsaved'
    await Promise.all([first, second])
    expect((await b.loadLatest())?.title).toBe('Second')
    await expect(b.save(earlier)).rejects.toBeInstanceOf(ThreadConflictError)
    latest.title = 'Third'
    await b.save(latest)
    await expect(a.save(thread)).rejects.toBeInstanceOf(ThreadConflictError)
    expect((await a.loadLatest())?.title).toBe('Third')
  })
})

describe('thread store', () => {
  it('reports memory-only mode when the browser has no IndexedDB API', async () => {
    vi.stubGlobal('indexedDB', undefined)
    try {
      const store = createIndexedDbThreadStore()
      expect(store.unavailableReason).toContain('IndexedDB')
      await store.save(createAgentThread('This page only'))
      expect((await store.list())[0].task).toBe('This page only')
      expect(await createIndexedDbThreadStore().list()).toEqual([])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps in-memory history when browser policy blocks access to the IndexedDB getter', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      get() {
        throw new DOMException('IndexedDB disabled', 'SecurityError')
      },
    })
    try {
      const store = createIndexedDbThreadStore()
      const thread = createAgentThread('Temporary conversation')
      expect(store.unavailableReason).toContain('IndexedDB disabled')
      await store.save(thread)
      expect(await store.loadLatest()).toEqual(thread)
      expect((await store.list()).map(({ id }) => id)).toEqual([thread.id])
      await store.clear()
      expect(await store.loadLatest()).toBeNull()
    } finally {
      if (descriptor) {
        Object.defineProperty(globalThis, 'indexedDB', descriptor)
      } else {
        Reflect.deleteProperty(globalThis, 'indexedDB')
      }
    }
  })

  it('upgrades a populated v1 database and backfills summaries for every thread', async () => {
    const indexedDb = new IDBFactory()
    const databaseName = 'history-upgrade'
    const first = createAgentThread('First task', { id: 'thread-1', now: 1000 })
    const latest = createAgentThread('Latest task', { id: 'thread-2', now: 2000 })
    await new Promise<void>((resolve, reject) => {
      const request = indexedDb.open(databaseName, 1)
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('threads', { keyPath: 'id' })
        store.put({
          id: first.id,
          createdAt: first.createdAt,
          updatedAt: first.updatedAt,
          status: first.status,
          messages: first.messages,
          turns: [],
        })
        store.put(latest)
      }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        request.result.close()
        resolve()
      }
    })

    const store = createIndexedDbThreadStore({ indexedDb, databaseName })
    expect((await store.list()).map(({ id }) => id)).toEqual([latest.id, first.id])
    expect(await store.loadLatest()).toEqual(latest)
    expect(await store.load(first.id)).toEqual({ ...first, events: [] })
    expect((await store.list())[1]).toMatchObject({ task: first.task, title: first.title })
    const prior = (await store.load(first.id))!
    const current = (await store.load(first.id))!
    await store.save(current)
    await expect(store.save(prior)).rejects.toBeInstanceOf(ThreadConflictError)
  })

  it('skips corrupt records on restore and export without rewriting or deleting them', async () => {
    const indexedDb = new IDBFactory()
    const databaseName = 'history-damaged'
    const good = createAgentThread('Readable', { now: 1000 })
    const damaged = createAgentThread('Damaged', { now: 2000 })
    const store = createIndexedDbThreadStore({ indexedDb, databaseName })
    await store.save(good)
    await store.save(damaged)
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDb.open(databaseName)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    try {
      const invalid = { ...damaged, turns: [null], events: [null] }
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('threads', 'readwrite')
        transaction.objectStore('threads').put(invalid)
        transaction.oncomplete = () => resolve()
        transaction.onabort = () => reject(transaction.error)
      })
      expect(await store.loadLatest()).toEqual(good)
      expect(await store.load(damaged.id)).toBeNull()
      expect(await store.loadAll()).toEqual([good])
      await store.delete(good.id)
      expect(await store.loadLatest()).toBeNull()
      const original = await new Promise<unknown>((resolve, reject) => {
        const request = database.transaction('threads').objectStore('threads').get(damaged.id)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      expect(original).toEqual(invalid)
    } finally {
      database.close()
    }
  })

  it('saves, loads, lists, deletes, and clears persisted threads', async () => {
    const store = createMemoryThreadStore()
    const first = createAgentThread('First task', { id: 'thread-1', now: 1000 })
    const second = createAgentThread('Second task', { id: 'thread-2', now: 2000 })

    await store.save(first)
    await store.save(second)

    expect(await store.load('thread-1')).toEqual(first)
    expect(await store.loadLatest()).toEqual(second)
    expect(await store.list()).toEqual([
      expect.objectContaining({ id: 'thread-2', title: 'Second task' }),
      expect.objectContaining({ id: 'thread-1', title: 'First task' }),
    ])

    await store.delete('thread-2')

    expect(await store.load('thread-2')).toBeNull()
    expect(await store.loadLatest()).toEqual(first)

    await store.clear()

    expect(await store.load('thread-1')).toBeNull()
    expect(await store.loadLatest()).toBeNull()
    expect(await store.list()).toEqual([])
  })

  it('stores a snapshot clone instead of the mutable source object', async () => {
    const store = createMemoryThreadStore()
    const thread = createAgentThread('Mutable task', { id: 'thread-mutable', now: 1000 })

    await store.save(thread)
    recordThreadUserMessage(thread, 'Follow-up after save', { now: 2000 })

    const loaded = await store.load('thread-mutable')

    expect(loaded?.messages.map((message) => message.content)).toEqual(['Mutable task'])
  })

  it('compacts screenshot media when cloning stored threads', async () => {
    const store = createMemoryThreadStore()
    const thread = createAgentThread('Use screen', { id: 'thread-screenshot', now: 1000 })
    const action: AgentAction = { action: 'tap', x: 100, y: 200 }
    const turn = startThreadTurn(thread, {
      id: 'turn-screenshot',
      index: 1,
      task: 'Use screen',
      promptContext: 'prompt',
      modelOutput: '{"action":"tap","x":100,"y":200}',
      action,
      executionAction: action,
      preview: 'tap (100, 200)',
      deviceSnapshot: {
        currentApp: 'Chrome',
        deviceState: { app: 'Chrome' },
        screenshot,
      },
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
      now: 1100,
    })
    turn.deviceSnapshot.screenshot = screenshot
    const snapshotEvent = thread.events.find((event) => event.type === 'device_snapshot')
    if (snapshotEvent?.type === 'device_snapshot') {
      snapshotEvent.screenshot = screenshot
    }
    thread.lastScreenshot = screenshot
    thread.deviceSnapshot = {
      currentApp: 'Chrome',
      deviceState: { app: 'Chrome' },
      screenshot,
    }
    recordThreadScreenshot(thread, {
      step: 1,
      currentApp: 'Chrome',
      deviceState: { app: 'Chrome' },
      screenshot,
      now: 1200,
    })
    recallThreadScreenshot(thread, { action: 'view_screenshot', step: 1 }, { now: 1300 })

    await store.save(thread)
    const loaded = await store.load('thread-screenshot')

    expect(loaded?.lastScreenshot).toEqual({
      dataUrl: 'data:image/png;base64,model',
      modelScreen: { width: 540, height: 1200 },
      screen: { width: 1080, height: 2400 },
    })
    expect(loaded?.lastScreenshot?.bytes).toBeUndefined()
    expect(loaded?.lastScreenshot?.modelDataUrl).toBeUndefined()
    expect(loaded?.turns[0].deviceSnapshot.screenshot).toBeUndefined()
    expect(loaded?.events.find((event) => event.type === 'device_snapshot')).not.toHaveProperty(
      'screenshot',
    )
    expect(loaded?.events.find((event) => event.type === 'assistant_action')).not.toHaveProperty(
      'modelOutput',
    )
    expect(loaded?.screenshotReferences[0].screenshot).toEqual({
      dataUrl: 'data:image/png;base64,model',
      modelScreen: { width: 540, height: 1200 },
      screen: { width: 1080, height: 2400 },
    })
    expect(loaded?.activeScreenshotRecall?.screenshot).toEqual({
      dataUrl: 'data:image/png;base64,model',
      modelScreen: { width: 540, height: 1200 },
      screen: { width: 1080, height: 2400 },
    })
  })

  it('persists compact thread records instead of retaining old large fields', async () => {
    const store = createMemoryThreadStore()
    const thread = createAgentThread('Long task', { id: 'thread-large', now: 1000 })
    const action: AgentAction = { action: 'wait', ms: 100 }
    const longText = 'x'.repeat(9000)

    for (let index = 1; index <= 14; index += 1) {
      const turn = startThreadTurn(thread, {
        id: `turn-${index}`,
        index,
        task: 'Long task',
        promptContext: `prompt-${index}-${longText}`,
        modelOutput: `model-${index}-${longText}`,
        action,
        executionAction: action,
        preview: `wait ${index}`,
        deviceSnapshot: {
          currentApp: 'Chrome',
          deviceState: { app: 'Chrome' },
        },
        timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
        now: 1000 + index,
      })
      recordThreadTurnExecution(thread, turn.id, {
        executionResult: `result-${index}-${longText}`,
        success: true,
        now: 2000 + index,
      })
    }

    for (let index = 0; index < 260; index += 1) {
      addThreadEvent(
        thread,
        {
          type: 'status_change',
          status: 'running',
          message: `status ${index}`,
        },
        { now: 3000 + index },
      )
    }

    await store.save(thread)
    const loaded = await store.load('thread-large')

    expect(loaded?.turns[0].promptContext).toBe('')
    expect(loaded?.turns[0].modelOutput).toBe('')
    expect(loaded?.turns.at(-1)?.promptContext).toBe('')
    expect(loaded?.turns.at(-1)?.modelOutput).toContain('model-14')
    expect(loaded?.turns.at(-1)?.modelOutput.length).toBeLessThan(thread.turns.at(-1)?.modelOutput.length ?? 0)
    expect(
      loaded?.messages
        .filter((message) => message.role === 'observation')
        .every((message) => message.content.length <= 4000),
    ).toBe(true)
    expect(loaded?.events.length).toBeLessThanOrEqual(240)
  })

  it('creates redacted settings snapshots without API keys', () => {
    const snapshot = createSettingsSnapshot({
      modelConfig: {
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'secret-key',
        model: 'vision-model',
        reasoningEffort: 'xhigh',
        stream: true,
      },
      autoExecute: true,
      maxSteps: 12,
      confirmSensitiveActions: true,
      unrestrictedMode: true,
      preferAdbKeyboard: false,
      actionSettleMs: 700,
      doubleTapIntervalMs: 80,
      keyboardStepMs: 25,
    })

    expect(snapshot).toEqual({
      modelConfig: {
        baseUrl: 'https://api.example.com/v1',
        model: 'vision-model',
        reasoningEffort: 'xhigh',
        stream: true,
      },
      autoExecute: true,
      maxSteps: 12,
      confirmSensitiveActions: true,
      unrestrictedMode: true,
      preferAdbKeyboard: false,
      actionSettleMs: 700,
      doubleTapIntervalMs: 80,
      keyboardStepMs: 25,
    })
    expect(JSON.stringify(snapshot)).not.toContain('secret-key')
  })

  it('loadAll returns every thread newest-first as clones', async () => {
    const store = createMemoryThreadStore()
    const first = createAgentThread('First task', { id: 'thread-1', now: 1000 })
    const second = createAgentThread('Second task', { id: 'thread-2', now: 2000 })

    await store.save(first)
    await store.save(second)

    const all = await store.loadAll()
    expect(all.map((thread) => thread.id)).toEqual(['thread-2', 'thread-1'])

    const loadedFirst = all.find((thread) => thread.id === 'thread-1')
    recordThreadUserMessage(loadedFirst!, 'Mutated after load', { now: 3000 })
    expect((await store.load('thread-1'))?.messages.map((message) => message.content)).toEqual([
      'First task',
    ])
  })

  it('loadAll on an empty store returns an empty array', async () => {
    const store = createMemoryThreadStore()
    expect(await store.loadAll()).toEqual([])
  })
})
