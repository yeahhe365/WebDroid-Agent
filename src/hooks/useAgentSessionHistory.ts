import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { TakeOverKind } from '../lib/actionTypes'
import {
  createAgentThread,
  recoverInterruptedThread,
  withoutDeviceBinding,
  type AgentThread,
  type AgentThreadStatus,
  type ReviewKind,
} from '../lib/agentThread'
import type { FailureClass } from '../lib/failureTaxonomy'
import { createStreakReporter, type StreakReporter } from '../lib/streakReporter'
import type { AppCopy } from '../lib/appCopy'
import { buildInteractionStream } from '../lib/interactionStream'
import type { AgentConversationMessage } from '../lib/openAiTypes'
import type { LogEntryInput } from '../lib/runLogEntries'
import { toLogScreenshot } from '../lib/runLogEntries'
import type { AppSettings } from '../lib/settings'
import { getThreadRun, taskTurns } from '../lib/taskRuns'
import { withThreadRunLock } from '../lib/threadRunLock'
import {
  createHistorySnapshot,
  createIndexedDbThreadStore,
  createSettingsSnapshot,
  ThreadConflictError,
  toThreadSummary,
  type AgentThreadSummary,
} from '../lib/threadStore'
import { useLatestValue } from './useLatestValue'

type UseAgentSessionHistoryInput = {
  addLog: (entry: LogEntryInput) => void
  copy: AppCopy
  currentSettings: AppSettings
  initialSettings: AppSettings
  onSessionStateChange: (session: AgentThread) => void
  getDraft?: (id: string) => string
}

type DeleteHistoryThreadResult = {
  deleted: boolean
  resetActiveThread: boolean
}

// A pending or failed write is newer than the copy on disk. Keep a separate
// identity per save because successive updates mutate the same session object.
type LocalWrite = { session: AgentThread }
type SavePurpose = 'before_device_write' | 'claim_exchange'

function includeLocalWrites<T extends AgentThreadSummary>(
  rows: T[],
  writes: Map<string, LocalWrite>,
  snapshot: (thread: AgentThread) => T,
) {
  if (!writes.size) return rows
  const merged = rows.filter((row) => !writes.has(row.id))
  for (const { session } of writes.values()) merged.push(snapshot(session))
  return merged.sort((left, right) => right.updatedAt - left.updatedAt)
}

export type AgentSessionSummary = {
  status: AgentThreadStatus
  stepNumber: number
  turnCount: number
  pendingUserMessageCount: number
  contextCompactedThroughStep: number
  latestStatusMessage?: string
  latestFailureClass?: FailureClass
  /** Structured reason from the latest takeover turn, when the model provided one. */
  latestTakeoverKind?: TakeOverKind
  /** Structured reason from the latest review status/turn. */
  latestReviewKind?: ReviewKind
  /** Wall-clock start of the latest run, estimated for legacy chats. */
  runStartedAt?: number
  /** Wall-clock end of the latest run, once it is no longer running. */
  runFinishedAt?: number
  runStepCount: number
  /** Sum of provider-reported token usage across the latest run. */
  runTokenCount?: number
  updatedAt: number
}

export function useAgentSessionHistory({
  addLog,
  copy,
  currentSettings,
  initialSettings,
  onSessionStateChange,
  getDraft,
}: UseAgentSessionHistoryInput) {
  const initialSession = useMemo(() => createSessionWithSettings(initialSettings), [initialSettings])
  const sessionRef = useRef<AgentThread>(initialSession)
  const [conversation, setConversation] = useState<AgentConversationMessage[]>(() => [
    ...initialSession.messages,
  ])
  const [interactionItems, setInteractionItems] = useState(() =>
    buildInteractionStream(initialSession),
  )
  const [sessionSummary, setSessionSummary] = useState(() => summarizeSession(initialSession))
  const threadStore = useMemo(() => createIndexedDbThreadStore(), [])
  const [threadSummaries, setThreadSummaries] = useState<AgentThreadSummary[]>([])
  const [activeThreadId, setActiveThreadId] = useState(initialSession.id)
  // The store opens IndexedDB on each request. Saves can start immediately,
  // even while loadLatest() is pending, so early messages survive a new chat.
  // A newer user action supersedes pending restores. Lists have an independent
  // sequence because a save can refresh the sidebar without changing selection.
  const sessionRequest = useRef(0)
  const listRequest = useRef(0)
  const localWrites = useRef(new Map<string, LocalWrite>())
  const copyRef = useLatestValue(copy)
  const settingsRef = useLatestValue(currentSettings)
  const onSessionStateChangeRef = useLatestValue(onSessionStateChange)
  const addLogRef = useLatestValue(addLog)
  // Storage that stays broken (private mode, blocked IndexedDB) fails on every step.
  // Reporting each attempt filled the 80-entry run log with identical warnings and
  // pushed the actual run progress out of it, so a streak is reported once. The
  // reporter is created on first use, never during render.
  const storageFailureReporterRef = useRef<StreakReporter | null>(null)
  const reportStorageFailure = useCallback(
    (caught: unknown) => {
      storageFailureReporterRef.current ??= createStreakReporter((detail) => {
        addLogRef.current({ tone: 'warn', title: copyRef.current.agentContextRestoreSkipped, detail })
      })
      storageFailureReporterRef.current.fail(
        caught instanceof Error ? caught.message : String(caught),
      )
    },
    [addLogRef, copyRef],
  )

  const refreshThreadSummaries = useCallback(async () => {
    const request = ++listRequest.current
    try {
      const summaries = await threadStore.list()
      if (request === listRequest.current) {
        const rows = includeLocalWrites(summaries, localWrites.current, toThreadSummary)
        setThreadSummaries(rows.filter(isVisibleThreadSummary))
      }
    } catch (caught) {
      if (request === listRequest.current) {
        reportStorageFailure(caught)
      }
    }
  }, [reportStorageFailure, threadStore])

  const applySessionState = useCallback(
    (session: AgentThread) => {
      const switched = sessionRef.current !== session
      sessionRef.current = session
      setActiveThreadId(session.id)
      setConversation([...session.messages])
      setInteractionItems(buildInteractionStream(session))
      setSessionSummary(summarizeSession(session))
      // A text update in the current chat must not replay a device snapshot.
      if (switched) {
        onSessionStateChangeRef.current(session)
      }
    },
    [onSessionStateChangeRef],
  )

  const persistSession = useCallback(
    (session: AgentThread, purpose?: SavePurpose, previous?: AgentThread) => {
      if (!sessionHasHistoryContent(session)) {
        return
      }
      session.settingsSnapshot = createSettingsSnapshot(settingsRef.current)
      const pending = localWrites.current.get(session.id)
      const write = { session }
      localWrites.current.set(session.id, write)
      return threadStore
        .save(session)
        .then(() => {
          if (localWrites.current.get(session.id) !== write) return
          localWrites.current.delete(session.id)
          storageFailureReporterRef.current?.succeed()
          void refreshThreadSummaries()
        })
        .catch(async (caught) => {
          if (caught instanceof ThreadConflictError) {
            // Conflicts must not enter the fallback for a failed disk write.
            // That fallback shadows disk in both the sidebar and chat exports.
            if (localWrites.current.get(session.id) === write) {
              localWrites.current.delete(session.id)
              addLogRef.current({ tone: 'warn', title: copyRef.current.threadChanged })
              const request = sessionRequest.current
              if (sessionRef.current === session) {
                const latest = await threadStore.load(session.id).catch(reportStorageFailure)
                if (sessionRef.current === session && request === sessionRequest.current) {
                  const replacement = latest && latest.status !== 'running'
                    ? latest : createSessionWithSettings(settingsRef.current)
                  caught.draftId = replacement.id
                  applySessionState(replacement)
                }
              }
              void refreshThreadSummaries()
            }
          } else if (localWrites.current.get(session.id) === write) {
            reportStorageFailure(caught)
            if (previous) {
              // Unaccepted text goes back to the composer, never into history,
              // the export fallback or a runnable paused task.
              if (pending) localWrites.current.set(session.id, pending)
              else localWrites.current.delete(session.id)
              for (const key of Object.keys(session) as (keyof AgentThread)[]) {
                if (!(key in previous)) Reflect.deleteProperty(session, key)
              }
              Object.assign(session, previous)
              if (sessionRef.current === session) applySessionState(session)
              throw caught
            }
            try {
              // Detach the temporary copy from callbacks on the old session.
              // Keep it reachable even if listing IndexedDB also fails.
              write.session = createHistorySnapshot(session)
              const summary = toThreadSummary(write.session)
              setThreadSummaries((rows) => [summary, ...rows.filter((row) => row.id !== summary.id)])
            } catch {
              // An uncloneable record cannot safely be exported or restored.
              localWrites.current.delete(session.id)
            }
          }
          // A regular history update is best effort. The command sender must
          // know if saving the pre-dispatch marker actually failed.
          if (purpose) throw caught
        })
    },
    [addLogRef, applySessionState, copyRef, refreshThreadSummaries, reportStorageFailure, settingsRef, threadStore],
  )

  const syncConversation = useCallback((purpose?: SavePurpose, previous?: AgentThread) => {
    sessionRequest.current += 1
    applySessionState(sessionRef.current)
    return persistSession(sessionRef.current, purpose, previous)
  }, [applySessionState, persistSession])

  const startNewSession = useCallback(() => {
    sessionRequest.current += 1
    applySessionState(createSessionWithSettings(settingsRef.current))
  }, [applySessionState, settingsRef])

  const restoreSession = useCallback(
    async (thread: AgentThread, request: number) => {
      const show = () => {
        applySessionState(thread)
        addLogRef.current({
          tone: 'info',
          title: copyRef.current.agentContextRestored,
          detail: thread.title,
          screenshot: toLogScreenshot(thread.lastScreenshot ?? thread.deviceSnapshot?.screenshot),
        })
        return true
      }
      if (thread.status !== 'running') return show()
      // A stored running status can mean another tab still owns the task. Only
      // recover an interrupted run after acquiring its lock. A stale snapshot
      // that lost a race with the last commit is rejected by the store.
      return withThreadRunLock(thread.id, async () => {
        if (request !== sessionRequest.current) return false
        recoverInterruptedThread(thread, copyRef.current.previousRunInterrupted)
        show()
        if (typeof globalThis.navigator?.locks?.request === 'function') await persistSession(thread)
        return sessionRef.current === thread
      }, () => {
        if (request === sessionRequest.current) {
          addLogRef.current({ tone: 'warn', title: copyRef.current.chatThreadBusy })
        }
        return false
      })
    },
    [addLogRef, applySessionState, copyRef, persistSession],
  )

  const loadHistoryMessages = useCallback(async (id: string) => {
    const session = localWrites.current.get(id)?.session ?? await threadStore.load(id)
    if (!session) return []
    return buildInteractionStream(session).flatMap(item =>
      item.type === 'message' && item.message.role !== 'observation' ? [item.message] : [])
  }, [threadStore])

  const selectHistoryThread = useCallback(
    async (threadId: string) => {
      const request = ++sessionRequest.current
      try {
        const local = localWrites.current.get(threadId)
        const selectedThread = local ? createHistorySnapshot(local.session) : await threadStore.load(threadId)
        if (request !== sessionRequest.current) {
          return false
        }
        if (!selectedThread) {
          void refreshThreadSummaries()
          return false
        }
        return await restoreSession(selectedThread, request)
      } catch (caught) {
        if (request === sessionRequest.current) {
          reportStorageFailure(caught)
        }
        return false
      }
    },
    [refreshThreadSummaries, reportStorageFailure, restoreSession, threadStore],
  )

  const deleteHistoryThread = useCallback(
    async (threadId: string): Promise<DeleteHistoryThreadResult> => {
      const request = ++sessionRequest.current
      try {
        await threadStore.delete(threadId)
      } catch (caught) {
        reportStorageFailure(caught)
        return { deleted: false, resetActiveThread: false }
      }
      localWrites.current.delete(threadId)
      const resetActiveThread = request === sessionRequest.current && threadId === sessionRef.current.id
      if (resetActiveThread) {
        startNewSession()
      }
      setThreadSummaries((rows) => rows.filter((row) => row.id !== threadId))
      // A failed refresh cannot undo a committed delete.
      await refreshThreadSummaries()
      return { deleted: true, resetActiveThread }
    },
    [refreshThreadSummaries, reportStorageFailure, startNewSession, threadStore],
  )

  const clearHistoryThreads = useCallback(async () => {
    const request = ++sessionRequest.current
    try {
      await threadStore.clear()
      localWrites.current.clear()
      if (request === sessionRequest.current) {
        startNewSession()
      }
      listRequest.current += 1
      setThreadSummaries([])
      addLog({ tone: 'info', title: copyRef.current.chatHistoryCleared })
      return true
    } catch (caught) {
      reportStorageFailure(caught)
      return false
    }
  }, [addLog, copyRef, reportStorageFailure, startNewSession, threadStore])

  const exportChatHistory = useCallback(async () => {
    try {
      const threads = includeLocalWrites(await threadStore.loadAll(), localWrites.current, createHistorySnapshot)
      return { count: threads.length, threads: threads.map(withoutDeviceBinding) }
    } catch (caught) {
      reportStorageFailure(caught)
      return null
    }
  }, [reportStorageFailure, threadStore])

  const importChatHistory = useCallback(
    async (threads: AgentThread[]) => {
      const request = ++sessionRequest.current
      const activeId = sessionRef.current.id
      let imported = 0
      let replacement: AgentThread | undefined
      for (const input of threads) {
        const thread = withoutDeviceBinding(input)
        try {
          await threadStore.save(thread, { replace: true })
          localWrites.current.delete(thread.id)
          imported += 1
          if (thread.id === activeId) {
            replacement = thread
          }
        } catch (caught) {
          reportStorageFailure(caught)
          break
        }
      }
      if (replacement && request === sessionRequest.current) {
        // The write already succeeded. A second read could fail and leave the
        // old conversation active, overwriting the import on the next message.
        await restoreSession(createHistorySnapshot(replacement), request)
      }
      if (imported > 0) {
        await refreshThreadSummaries()
        addLog({ tone: 'info', title: copyRef.current.chatHistoryImported(imported) })
      }
      return imported
    },
    [addLog, copyRef, refreshThreadSummaries, reportStorageFailure, restoreSession, threadStore],
  )

  useEffect(() => {
    const request = ++sessionRequest.current
    let cancelled = false
    if (threadStore.unavailableReason) {
      reportStorageFailure(threadStore.unavailableReason)
    }
    void (async () => {
      try {
        const restored = await threadStore.loadLatest()
        // A user can already be composing in a new chat while IndexedDB opens.
        // Keep that chat selected and still populate the history sidebar.
        if (request === sessionRequest.current && restored && !getDraft?.(sessionRef.current.id)) {
          await restoreSession(restored, request)
        }
      } catch (caught) {
        if (request === sessionRequest.current) {
          reportStorageFailure(caught)
        }
      }
      if (!cancelled) {
        await refreshThreadSummaries()
      }
    })()

    return () => {
      cancelled = true
      sessionRequest.current += 1
      listRequest.current += 1
    }
  }, [getDraft, refreshThreadSummaries, reportStorageFailure, restoreSession, threadStore])

  return {
    activeThreadId,
    historyPersistent: !threadStore.unavailableReason,
    clearHistoryThreads,
    conversation,
    deleteHistoryThread,
    ensureSession: () => sessionRef.current,
    exportChatHistory,
    importChatHistory,
    interactionItems,
    loadHistoryMessages,
    refreshThreadSummaries,
    selectHistoryThread,
    sessionSummary,
    startNewSession,
    syncConversation,
    threadSummaries,
  }
}

export function summarizeSession(session: AgentThread): AgentSessionSummary {
  // A supplement is another user event in the same run. A resume starts a new
  // run without necessarily adding a user event. Prefer the stored boundaries.
  const runId = session.currentRunId ?? session.runs?.findLast((run) => run.taskId === session.taskId)?.runId
  const run = runId ? getThreadRun(session, runId) : undefined
  const latestStatusEvent = session.events.findLast((event) =>
    event.type === 'status_change' && event.taskId === session.taskId && (!run || event.runId === run.runId),
  )
  const turns = run?.turns ?? taskTurns(session)
  const latestTurn = turns.at(-1)
  const latestAction = latestTurn?.action
  const latestTakeoverKind =
    session.status === 'awaiting_takeover'
      ? latestTurn?.takeoverKind ??
        (latestAction?.action === 'take_over' ? latestAction.kind : undefined)
      : undefined
  const latestTakeoverMessage =
    session.status === 'awaiting_takeover' && latestAction?.action === 'take_over'
      ? latestAction.message
      : undefined
  const latestStatusMessage =
    (latestStatusEvent?.type === 'status_change' ? latestStatusEvent.message : undefined) ??
    latestTakeoverMessage
  const latestReviewKind =
    session.status === 'awaiting_review'
      ? latestStatusEvent?.type === 'status_change' && latestStatusEvent.reviewKind
        ? latestStatusEvent.reviewKind
        : latestTurn?.reviewKind
      : undefined
  const runStartedAt = run?.startedAt ?? session.events.findLast((event) =>
    event.type === 'user_message' && event.taskId === session.taskId,
  )?.createdAt ?? turns[0]?.createdAt
  const runTurns = run || runStartedAt === undefined
    ? turns
    : turns.filter((turn) => turn.createdAt >= runStartedAt)
  const runTokenCount = runTurns.reduce(
    (total, turn) => total + (turn.usage?.totalTokens ?? 0),
    0,
  )
  const runFinishedAt = run?.endedAt ?? (latestStatusEvent?.type === 'status_change' &&
    (runStartedAt === undefined || latestStatusEvent.createdAt >= runStartedAt) &&
    latestStatusEvent.status !== 'running' &&
    latestStatusEvent.status !== 'idle'
    ? latestStatusEvent.createdAt
    : undefined)

  return {
    status: session.status,
    stepNumber: session.stepNumber,
    turnCount: session.turns.length,
    pendingUserMessageCount: session.pendingUserMessages.length,
    contextCompactedThroughStep: session.contextCompactedThroughStep,
    ...(latestStatusMessage ? { latestStatusMessage } : {}),
    ...(latestStatusEvent?.type === 'status_change' && latestStatusEvent.failureClass
      ? { latestFailureClass: latestStatusEvent.failureClass }
      : {}),
    ...(latestTakeoverKind ? { latestTakeoverKind } : {}),
    ...(latestReviewKind ? { latestReviewKind } : {}),
    ...(runStartedAt !== undefined ? { runStartedAt } : {}),
    ...(runFinishedAt !== undefined ? { runFinishedAt } : {}),
    runStepCount: runTurns.length,
    ...(runTokenCount > 0 ? { runTokenCount } : {}),
    updatedAt: session.updatedAt,
  }
}

function createSessionWithSettings(settings: AppSettings) {
  return createAgentThread('', { settingsSnapshot: createSettingsSnapshot(settings) })
}

function sessionHasHistoryContent(session: AgentThread) {
  return (
    session.task.trim().length > 0 ||
    session.messages.length > 0 ||
    session.turns.length > 0 ||
    session.history.length > 0
  )
}

function isVisibleThreadSummary(summary: AgentThreadSummary) {
  return (
    summary.task.trim().length > 0 ||
    summary.status !== 'idle' ||
    summary.createdAt !== summary.updatedAt
  )
}
