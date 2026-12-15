import {
  MAX_THREAD_SCREENSHOT_REFERENCES,
  completeLegacyThread,
  isAgentThread,
  type AgentRecalledScreenshot,
  type AgentScreenshotReference,
  type AgentSettingsSnapshot,
  type AgentThread,
  type AgentTurn,
} from './agentThread'
import { actionPairRecordsSecretValue } from './actionSecrets'
import type { ModelConfig } from './openAiTypes'
import { compactScreenshotForMemory } from './screenshot'
import { truncateOptionalRetainedText, truncateRetainedText } from './textRetention'

const DATABASE_NAME = 'webdroid-agent-threads'
// Notify other open history panels after a commit. No thread data or IDs
// travel on the channel. Opening or focusing the panel works without it.
export function historyChannel(name = DATABASE_NAME) {
  try {
    return new BroadcastChannel(name)
  } catch {
    return undefined
  }
}

function historyChanged(name: string) {
  const channel = historyChannel(name)
  try {
    channel?.postMessage(null)
  } catch {
    // Notifications are optional. A successful write must remain successful.
  } finally {
    channel?.close()
  }
}

const DATABASE_VERSION = 2
const THREAD_STORE = 'threads'
const THREAD_SUMMARY_STORE = 'threadSummaries'
const UPDATED_AT_INDEX = 'updatedAt'
const PERSISTED_FULL_TURN_COUNT = 12
const MAX_PERSISTED_EVENTS = 240
const MAX_PERSISTED_HISTORY_ITEMS = 160
const MAX_PERSISTED_MESSAGES = 320
const MAX_PERSISTED_TURNS = 200
const MAX_PERSISTED_ACTION_OUTCOMES = 200
const MAX_PERSISTED_ERROR_DESCRIPTIONS = 100
const MAX_PERSISTED_MODEL_OUTPUT_CHARS = 8000
const MAX_PERSISTED_MESSAGE_CHARS = 12000
const MAX_PERSISTED_OBSERVATION_CHARS = 4000
const MAX_PERSISTED_EXECUTION_RESULT_CHARS = 4000
const MAX_PERSISTED_LAST_EXECUTION_RESULT_CHARS = 4000

export type AgentThreadSummary = {
  id: string
  title: string
  status: AgentThread['status']
  task: string
  createdAt: number
  updatedAt: number
}

export type AgentThreadStore = {
  /** Browser policy blocked persistent storage. This store lasts until reload. */
  readonly unavailableReason?: string
  save(thread: AgentThread, options?: { replace: true }): Promise<void>
  load(threadId: string): Promise<AgentThread | null>
  loadAll(): Promise<AgentThread[]>
  loadLatest(): Promise<AgentThread | null>
  list(): Promise<AgentThreadSummary[]>
  delete(threadId: string): Promise<void>
  clear(): Promise<void>
}

export class ThreadConflictError extends Error {
  draftId?: string
  constructor() {
    super('This chat has changed or was deleted in another tab.')
    this.name = 'ThreadConflictError'
  }
}

// A missing row, an unversioned legacy row and a committed revision must all
// compare differently. Timestamps alone can collide on rapid successive writes.
type StoredThread = AgentThread & { historyRevision?: string }
type Revision = { value?: string | null; pending?: Promise<void> }
const revisions = new WeakMap<AgentThread, Map<object, Revision>>()

function revisionFor(thread: AgentThread, scope: object) {
  let byStore = revisions.get(thread)
  if (!byStore) revisions.set(thread, byStore = new Map())
  let state = byStore.get(scope)
  if (!state) byStore.set(scope, state = {})
  return state
}

function storedRevision(row?: StoredThread) {
  return row ? row.historyRevision ?? null : undefined
}

function loadSnapshot(row: StoredThread, scope: object) {
  const thread: StoredThread = cloneThreadForRuntime(row)
  delete thread.historyRevision
  revisionFor(thread, scope).value = storedRevision(row)
  return thread
}

export type CreateSettingsSnapshotInput = Omit<AgentSettingsSnapshot, 'modelConfig'> & {
  modelConfig?: ModelConfig
}

export function createSettingsSnapshot({
  modelConfig,
  ...rest
}: CreateSettingsSnapshotInput): AgentSettingsSnapshot {
  return {
    ...rest,
    ...(modelConfig
      ? {
          modelConfig: {
            baseUrl: modelConfig.baseUrl,
            model: modelConfig.model,
            reasoningEffort: modelConfig.reasoningEffort,
            stream: modelConfig.stream,
          },
        }
      : {}),
  }
}

export function createMemoryThreadStore(initialThreads: readonly AgentThread[] = []): AgentThreadStore {
  const scope = {}
  const threads = new Map<string, StoredThread>()
  const load = (row: StoredThread) => loadSnapshot(row, scope)
  const summaries = new Map<string, AgentThreadSummary>()
  for (const thread of initialThreads) {
    const persistedThread: StoredThread = cloneThreadForPersistence(thread)
    persistedThread.historyRevision = crypto.randomUUID()
    revisionFor(thread, scope).value = persistedThread.historyRevision
    threads.set(thread.id, persistedThread)
    summaries.set(thread.id, toThreadSummary(persistedThread))
  }

  return {
    async save(thread, options) {
      const revision = revisionFor(thread, scope)
      if (!options?.replace && revision.value !== storedRevision(threads.get(thread.id))) {
        throw new ThreadConflictError()
      }
      const persistedThread: StoredThread = cloneThreadForPersistence(thread)
      revision.value = persistedThread.historyRevision = crypto.randomUUID()
      threads.set(thread.id, persistedThread)
      summaries.set(thread.id, toThreadSummary(persistedThread))
    },
    async load(threadId) {
      const thread = threads.get(threadId)
      return thread ? load(thread) : null
    },
    async loadAll() {
      return sortedThreads([...threads.values()].map(load))
    },
    async loadLatest() {
      const [latestSummary] = sortedSummaries([...summaries.values()])
      const latest = latestSummary ? threads.get(latestSummary.id) : undefined
      return latest ? load(latest) : null
    },
    async list() {
      return sortedSummaries([...summaries.values()]).map(cloneSummary)
    },
    async delete(threadId) {
      threads.delete(threadId)
      summaries.delete(threadId)
    },
    async clear() {
      threads.clear()
      summaries.clear()
    },
  }
}

// Different handles on the same database must agree on the origin of a
// snapshot, even if the caller hands a loaded thread to another store.
const databaseScopes = new WeakMap<IDBFactory, Map<string, object>>()

export function createIndexedDbThreadStore(
  options: {
    indexedDb?: IDBFactory
    databaseName?: string
  } = {},
): AgentThreadStore {
  let indexedDb: IDBFactory
  try {
    indexedDb = options.indexedDb ?? globalThis.indexedDB
  } catch (caught) {
    // In a sandboxed or storage-disabled browser the property itself can throw.
    return { ...createMemoryThreadStore(), unavailableReason: String(caught) }
  }
  const databaseName = options.databaseName ?? DATABASE_NAME

  if (!indexedDb) {
    return {
      ...createMemoryThreadStore(),
      unavailableReason: 'IndexedDB unavailable. Chat history is kept only until this page reloads.',
    }
  }

  let scopes = databaseScopes.get(indexedDb)
  if (!scopes) databaseScopes.set(indexedDb, scopes = new Map())
  const scope = scopes.get(databaseName) ?? {}
  scopes.set(databaseName, scope)
  const load = (row: StoredThread) => loadSnapshot(row, scope)

  return {
    async save(thread, options) {
      // Freeze the payload now. Rapid publications on one mutable session use
      // the revision from the last successful commit in invocation order.
      const row: StoredThread = cloneThreadForPersistence(thread)
      const revision = revisionFor(thread, scope)
      const next = row.historyRevision = crypto.randomUUID()
      const commit = async () => {
        let conflict = false
        await withDatabase(indexedDb, databaseName, database =>
          runThreadStoresTransaction(database, 'readwrite', transaction => {
            const store = transaction.objectStore(THREAD_STORE)
            const current = store.get(row.id)
            current.onsuccess = () => {
              if (!options?.replace && storedRevision(current.result) !== revision.value) {
                conflict = true
                return
              }
              store.put(row)
              transaction.objectStore(THREAD_SUMMARY_STORE).put(toThreadSummary(row))
            }
          }),
        )
        if (conflict) throw new ThreadConflictError()
        revision.value = next
        historyChanged(databaseName)
      }
      const saving = revision.pending ? revision.pending.then(commit, commit) : commit()
      revision.pending = saving
      try {
        await saving
      } finally {
        if (revision.pending === saving) delete revision.pending
      }
    },
    async load(threadId) {
      const result = await withDatabase(indexedDb, databaseName, (database) =>
        runObjectStoreRequest<AgentThread | undefined>(database, THREAD_STORE, 'readonly', (store) =>
          store.get(threadId),
        ),
      )
      return isAgentThread(result) ? load(result) : null
    },
    async loadAll() {
      const result = await withDatabase(indexedDb, databaseName, (database) =>
        runObjectStoreRequest<AgentThread[]>(database, THREAD_STORE, 'readonly', (store) =>
          store.getAll(),
        ),
      )
      return sortedThreads(result.filter(isAgentThread).map(load))
    },
    async loadLatest() {
      const result = await withDatabase(indexedDb, databaseName, loadLatestThread)
      return result ? load(result) : null
    },
    async list() {
      return withDatabase(indexedDb, databaseName, listThreadSummaries)
    },
    async delete(threadId) {
      await withDatabase(indexedDb, databaseName, (database) =>
        runThreadStoresTransaction(database, 'readwrite', (transaction) => {
          transaction.objectStore(THREAD_STORE).delete(threadId)
          transaction.objectStore(THREAD_SUMMARY_STORE).delete(threadId)
        }),
      )
      historyChanged(databaseName)
    },
    async clear() {
      await withDatabase(indexedDb, databaseName, (database) =>
        runThreadStoresTransaction(database, 'readwrite', (transaction) => {
          transaction.objectStore(THREAD_STORE).clear()
          transaction.objectStore(THREAD_SUMMARY_STORE).clear()
        }),
      )
      historyChanged(databaseName)
    },
  }
}

async function withDatabase<Result>(
  indexedDb: IDBFactory,
  databaseName: string,
  run: (database: IDBDatabase) => Promise<Result>,
) {
  const database = await openDatabase(indexedDb, databaseName)
  try {
    return await run(database)
  } finally {
    database.close()
  }
}

function openDatabase(indexedDb: IDBFactory, databaseName: string) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDb.open(databaseName, DATABASE_VERSION)
    request.onupgradeneeded = (event) => {
      const database = request.result
      const store = database.objectStoreNames.contains(THREAD_STORE)
        ? request.transaction?.objectStore(THREAD_STORE)
        : database.createObjectStore(THREAD_STORE, { keyPath: 'id' })
      if (store && !store.indexNames.contains(UPDATED_AT_INDEX)) {
        store.createIndex(UPDATED_AT_INDEX, 'updatedAt')
      }
      const summaryStore = database.objectStoreNames.contains(THREAD_SUMMARY_STORE)
        ? request.transaction?.objectStore(THREAD_SUMMARY_STORE)
        : database.createObjectStore(THREAD_SUMMARY_STORE, { keyPath: 'id' })
      if (summaryStore && !summaryStore.indexNames.contains(UPDATED_AT_INDEX)) {
        summaryStore.createIndex(UPDATED_AT_INDEX, 'updatedAt')
      }
      if (store && summaryStore && event.oldVersion < 2) {
        backfillThreadSummaries(store, summaryStore)
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Failed to open thread store.'))
  })
}

function runObjectStoreRequest<Result = undefined>(
  database: IDBDatabase,
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<Result>,
) {
  return new Promise<Result>((resolve, reject) => {
    const transaction = database.transaction(storeName, mode)
    const store = transaction.objectStore(storeName)
    const request = run(store)
    request.onerror = () => reject(request.error ?? new Error('Thread store request failed.'))
    transaction.oncomplete = () => resolve(request.result)
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Thread store transaction failed.'))
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Thread store transaction aborted.'))
  })
}

function runThreadStoresTransaction(
  database: IDBDatabase,
  mode: IDBTransactionMode,
  run: (transaction: IDBTransaction) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction([THREAD_STORE, THREAD_SUMMARY_STORE], mode)
    transaction.oncomplete = () => resolve()
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Thread store transaction failed.'))
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Thread store transaction aborted.'))

    try {
      run(transaction)
    } catch (caught) {
      transaction.abort()
      reject(caught)
    }
  })
}

function listThreadSummaries(database: IDBDatabase) {
  return new Promise<AgentThreadSummary[]>((resolve, reject) => {
    const transaction = database.transaction(THREAD_SUMMARY_STORE, 'readonly')
    const store = transaction.objectStore(THREAD_SUMMARY_STORE)
    const index = store.indexNames.contains(UPDATED_AT_INDEX)
      ? store.index(UPDATED_AT_INDEX)
      : null
    const source = index ?? store
    const summaries: AgentThreadSummary[] = []
    const request = source.openCursor(null, index ? 'prev' : 'next')

    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        resolve(index ? summaries : summaries.sort((left, right) => right.updatedAt - left.updatedAt))
        return
      }

      summaries.push(cloneSummary(cursor.value as AgentThreadSummary))
      cursor.continue()
    }
    request.onerror = () => reject(request.error ?? new Error('Failed to list thread summaries.'))
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Failed to list thread summaries.'))
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Thread store transaction aborted.'))
  })
}

function loadLatestThread(database: IDBDatabase) {
  return new Promise<AgentThread | undefined>((resolve, reject) => {
    const transaction = database.transaction([THREAD_SUMMARY_STORE, THREAD_STORE], 'readonly')
    const summaryStore = transaction.objectStore(THREAD_SUMMARY_STORE)
    const threadStore = transaction.objectStore(THREAD_STORE)
    const index = summaryStore.indexNames.contains(UPDATED_AT_INDEX)
      ? summaryStore.index(UPDATED_AT_INDEX)
      : null

    transaction.onerror = () => reject(transaction.error ?? new Error('Failed to load latest thread.'))
    transaction.onabort = () => reject(transaction.error ?? new Error('Failed to load latest thread.'))

    const request = (index ?? summaryStore).openCursor(null, index ? 'prev' : 'next')
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) {
        void loadLegacyLatestThread(database).then(resolve, reject)
        return
      }

      const summary = cursor.value as AgentThreadSummary
      const threadRequest = threadStore.get(summary.id)
      threadRequest.onsuccess = () => {
        const result = threadRequest.result as AgentThread | undefined
        if (isAgentThread(result)) {
          resolve(result)
          return
        }
        // A missing or damaged record must not hide older readable threads.
        cursor.continue()
      }
      threadRequest.onerror = () =>
        reject(threadRequest.error ?? new Error('Failed to load latest thread.'))
    }
    request.onerror = () => reject(request.error ?? new Error('Failed to load latest thread.'))
  })
}

function backfillThreadSummaries(threadStore: IDBObjectStore, summaryStore: IDBObjectStore) {
  const cursorRequest = threadStore.openCursor()
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result
    if (!cursor) {
      return
    }

    if (!isAgentThread(cursor.value)) {
      cursor.continue()
      return
    }
    // Reading `error` while the put is pending throws InvalidStateError and
    // aborts the entire upgrade. IDB aborts the transaction on request failure.
    const putRequest = summaryStore.put(toThreadSummary(completeLegacyThread(cursor.value)))
    putRequest.onsuccess = () => cursor.continue()
  }
}

function sortedSummaries(summaries: AgentThreadSummary[]) {
  return [...summaries].sort((left, right) => right.updatedAt - left.updatedAt)
}

function sortedThreads(threads: AgentThread[]) {
  return [...threads].sort((left, right) => right.updatedAt - left.updatedAt)
}

export function toThreadSummary(thread: AgentThread): AgentThreadSummary {
  return {
    id: thread.id,
    title: thread.title,
    status: thread.status,
    task: thread.task,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
  }
}

function cloneSummary(summary: AgentThreadSummary): AgentThreadSummary {
  // A legacy summary may already have been written without a title or task.
  const task = typeof summary.task === 'string' ? summary.task : ''
  const title = typeof summary.title === 'string' ? summary.title : task
  return { ...summary, task, title }
}

function cloneThreadForRuntime(thread: AgentThread): AgentThread {
  return compactThreadForMemory(completeLegacyThread(cloneValue(thread)))
}

/** A detached copy with the same retention rules as a save followed by a load. */
export function createHistorySnapshot(thread: AgentThread): AgentThread {
  const snapshot = cloneThreadForRuntime(cloneThreadForPersistence(thread))
  const source = revisions.get(thread)
  if (source) {
    for (const [scope, revision] of source) {
      const copy = revisionFor(snapshot, scope)
      copy.value = revision.value
      if (revision.pending) {
        copy.pending = revision.pending.then(() => { copy.value = revision.value }, () => {})
      }
    }
  }
  return snapshot
}

function cloneThreadForPersistence(thread: AgentThread): AgentThread {
  const fullTurnIds = new Set(
    thread.turns.slice(-PERSISTED_FULL_TURN_COUNT).map((turn) => turn.id),
  )
  const clone: AgentThread = {
    ...thread,
    ...(thread.deviceBinding ? { deviceBinding: { ...thread.deviceBinding } } : {}),
    deviceState: cloneValue(thread.deviceState),
    visitedPackages: [...thread.visitedPackages],
    visitedActivities: [...thread.visitedActivities],
    actionOutcomes: thread.actionOutcomes.slice(-MAX_PERSISTED_ACTION_OUTCOMES),
    taskEvidence: cloneValue(thread.taskEvidence ?? []),
    runs: cloneValue(thread.runs ?? []),
    errorDescriptions: thread.errorDescriptions
      .slice(-MAX_PERSISTED_ERROR_DESCRIPTIONS)
      .map((value) => truncateRetainedText(value, MAX_PERSISTED_EXECUTION_RESULT_CHARS)),
    lastExecutionResult: thread.lastExecutionResult
      ? truncateRetainedText(thread.lastExecutionResult, MAX_PERSISTED_LAST_EXECUTION_RESULT_CHARS)
      : thread.lastExecutionResult,
    memory: thread.memory.map((value) => truncateRetainedText(value, MAX_PERSISTED_MESSAGE_CHARS)),
    screenshotReferences: cloneScreenshotReferences(thread.screenshotReferences ?? []),
    history: thread.history.slice(-MAX_PERSISTED_HISTORY_ITEMS).map((item) => ({
      ...item,
      executionResult: truncateOptionalRetainedText(
        item.executionResult,
        MAX_PERSISTED_EXECUTION_RESULT_CHARS,
      ),
    })),
    messages: thread.messages.slice(-MAX_PERSISTED_MESSAGES).map((message) => ({
      ...message,
      content: truncateRetainedText(
        message.content,
        message.role === 'observation'
          ? MAX_PERSISTED_OBSERVATION_CHARS
          : MAX_PERSISTED_MESSAGE_CHARS,
      ),
    })),
    pendingUserMessages: thread.pendingUserMessages.map((message) => ({ ...message })),
    turns: thread.turns.slice(-MAX_PERSISTED_TURNS).map((turn) => {
      const clone = {
        ...turn,
        action: cloneValue(turn.action),
        executionAction: cloneValue(turn.executionAction),
        ...(turn.review ? { review: cloneValue(turn.review) } : {}),
        ...(turn.progress ? { progress: cloneValue(turn.progress) } : {}),
        promptContext: '',
        modelOutput: fullTurnIds.has(turn.id)
          ? truncateRetainedText(turn.modelOutput, MAX_PERSISTED_MODEL_OUTPUT_CHARS)
          : '',
        executionResult: truncateOptionalRetainedText(
          turn.executionResult,
          MAX_PERSISTED_EXECUTION_RESULT_CHARS,
        ),
        deviceSnapshot: {
          currentApp: turn.deviceSnapshot.currentApp,
          deviceState: cloneValue(turn.deviceSnapshot.deviceState),
        },
      }
      // Defence in depth: a thread written by a version that forwarded the argv
      // of `type_secret` carries the resolved secret here, so the write path
      // drops it by action shape before it can reach IndexedDB or an export.
      deleteSecretDeviceCommands(clone)
      return clone
    }),
    events: compactThreadEvents(thread.events),
    ...(thread.settingsSnapshot ? { settingsSnapshot: cloneValue(thread.settingsSnapshot) } : {}),
  }

  if (thread.lastScreenshot) {
    clone.lastScreenshot = compactScreenshotForMemory(thread.lastScreenshot)
  } else {
    delete clone.lastScreenshot
  }

  if (thread.deviceSnapshot) {
    clone.deviceSnapshot = {
      currentApp: thread.deviceSnapshot.currentApp,
      deviceState: cloneValue(thread.deviceSnapshot.deviceState),
      ...(thread.deviceSnapshot.screenshot
        ? { screenshot: compactScreenshotForMemory(thread.deviceSnapshot.screenshot) }
        : {}),
    }
  } else {
    delete clone.deviceSnapshot
  }

  if (thread.activeScreenshotRecall) {
    clone.activeScreenshotRecall = cloneRecalledScreenshot(thread.activeScreenshotRecall)
  } else {
    delete clone.activeScreenshotRecall
  }

  return compactThreadForMemory(clone)
}

function cloneScreenshotReferences(references: readonly AgentScreenshotReference[]) {
  return references.slice(-MAX_THREAD_SCREENSHOT_REFERENCES).map((reference) => ({
    ...reference,
    deviceState: cloneValue(reference.deviceState),
    screenshot: compactScreenshotForMemory(reference.screenshot),
  }))
}

function cloneRecalledScreenshot(recall: AgentRecalledScreenshot): AgentRecalledScreenshot {
  return {
    ...recall,
    deviceState: cloneValue(recall.deviceState),
    screenshot: compactScreenshotForMemory(recall.screenshot),
  }
}

function compactThreadEvents(events: AgentThread['events']) {
  return events.slice(-MAX_PERSISTED_EVENTS).map((event) => {
    if (event.type === 'device_snapshot') {
      return {
        id: event.id,
        type: event.type,
        ...(event.taskId ? { taskId: event.taskId } : {}),
        ...(event.runId ? { runId: event.runId } : {}),
        ...(event.turnId ? { turnId: event.turnId } : {}),
        currentApp: event.currentApp,
        deviceState: cloneValue(event.deviceState),
        createdAt: event.createdAt,
      }
    }

    if (event.type === 'assistant_action') {
      return {
        id: event.id,
        type: event.type,
        ...(event.taskId ? { taskId: event.taskId } : {}),
        ...(event.runId ? { runId: event.runId } : {}),
        turnId: event.turnId,
        actionPreview: event.actionPreview,
        createdAt: event.createdAt,
      }
    }

    if (event.type === 'action_execution') {
      return {
        ...event,
        executionResult: truncateRetainedText(
          event.executionResult,
          MAX_PERSISTED_EXECUTION_RESULT_CHARS,
        ),
      }
    }

    if (event.type === 'user_message' || event.type === 'assistant_message') {
      return {
        ...event,
        message: truncateRetainedText(event.message, MAX_PERSISTED_MESSAGE_CHARS),
      }
    }

    if (event.type === 'context_compaction') {
      return {
        ...event,
        summary: truncateRetainedText(event.summary, MAX_PERSISTED_MESSAGE_CHARS),
      }
    }

    return { ...event }
  })
}

function cloneValue<Value>(value: Value): Value {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as Value)
}

/**
 * Drops the recorded argv of a secret-bearing turn.
 *
 * The tool registry used to forward `onDeviceCommand` while resolving a
 * `type_secret` into an `input_text` command, so turns persisted by that
 * version hold the cleartext secret in `deviceCommands`. Removing it here — on
 * the write path *and* on the read path that `compactThreadForMemory` serves —
 * is what stops those already-stored threads from propagating: the read path is
 * where `loadAll()` (and therefore the chat-history export) gets its data.
 */
function deleteSecretDeviceCommands(turn: AgentTurn) {
  if (turn.deviceCommands && actionPairRecordsSecretValue(turn.action, turn.executionAction)) {
    delete turn.deviceCommands
  }
  return turn
}

function compactThreadForMemory(thread: AgentThread): AgentThread {
  if (thread.lastScreenshot) {
    thread.lastScreenshot = compactScreenshotForMemory(thread.lastScreenshot)
  }
  if (thread.deviceSnapshot?.screenshot) {
    thread.deviceSnapshot = {
      ...thread.deviceSnapshot,
      screenshot: compactScreenshotForMemory(thread.deviceSnapshot.screenshot),
    }
  }
  thread.screenshotReferences = cloneScreenshotReferences(thread.screenshotReferences ?? [])
  if (thread.activeScreenshotRecall) {
    thread.activeScreenshotRecall = cloneRecalledScreenshot(thread.activeScreenshotRecall)
  }

  for (const turn of thread.turns) {
    deleteSecretDeviceCommands(turn)
    if (turn.deviceSnapshot.screenshot) {
      turn.deviceSnapshot = {
        currentApp: turn.deviceSnapshot.currentApp,
        deviceState: turn.deviceSnapshot.deviceState,
      }
    }
    if (turn.compacted) {
      turn.promptContext = ''
      turn.modelOutput = ''
      turn.executionResult = truncateOptionalRetainedText(
        turn.executionResult,
        MAX_PERSISTED_EXECUTION_RESULT_CHARS,
      )
    }
  }

  for (const event of thread.events) {
    if (event.type === 'device_snapshot') {
      delete event.screenshot
    }
    if (event.type === 'assistant_action') {
      delete event.modelOutput
    }
  }

  return thread
}

function loadLegacyLatestThread(database: IDBDatabase) {
  return new Promise<AgentThread | undefined>((resolve, reject) => {
    const transaction = database.transaction(THREAD_STORE, 'readonly')
    const store = transaction.objectStore(THREAD_STORE)
    const index = store.indexNames.contains(UPDATED_AT_INDEX)
      ? store.index(UPDATED_AT_INDEX)
      : null

    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Failed to load latest thread.'))
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Thread store transaction aborted.'))

    if (!index) {
      const request = store.getAll()
      request.onsuccess = () => resolve(sortedThreads(request.result.filter(isAgentThread))[0])
      request.onerror = () => reject(request.error ?? new Error('Failed to load latest thread.'))
      return
    }

    const request = index.openCursor(null, 'prev')
    request.onsuccess = () => {
      const cursor = request.result
      if (cursor && !isAgentThread(cursor.value)) {
        cursor.continue()
        return
      }
      resolve(cursor?.value)
    }
    request.onerror = () => reject(request.error ?? new Error('Failed to load latest thread.'))
  })
}
