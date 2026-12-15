import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { DeviceBackend } from '../adapters/deviceTypes'
import type { AgentRunResult, AgentRunStatus, AgentSession, AgentStep } from '../lib/agent'
import {
  hasUnconfirmedWrite,
  recordThreadStatus,
  recordThreadUserMessage as addUserMessage,
  queueThreadUserMessage as queueUserMessage,
} from '../lib/agentThread'
import { ThreadConflictError } from '../lib/threadStore'
import { withThreadRunLock } from '../lib/threadRunLock'
import { beginThreadRun, startThreadTask, threadWriteCheckpoint } from '../lib/taskRuns'
import type { ChatSubmissionMode, ChatSupplement, ExchangeOutcome } from '../lib/chatInteraction'
import { classifyThrownFailure, isDeviceWriteOutcomeUnknown } from '../lib/failureTaxonomy'
import type { AgentAction } from '../lib/actionTypes'
import { DEFAULT_SAFETY_STRICTNESS, type SafetyStrictness } from '../lib/actionRisk'
import type { AppCopy } from '../lib/appCopy'
import type { ActionProtocol } from '../lib/actionProtocol'
import type { AppCardMap } from '../lib/appCards'
import type { CustomToolDefinition, SecretRecord } from '../lib/agentResources'
import { delayWithAbort, isAbortError, throwIfAborted } from '../lib/abortSignal'
import type { BusyTask, BusyTaskId } from '../lib/busyTask'
import type { OpenAiClient, ModelConfig } from '../lib/openAiTypes'
import type { LogEntryInput } from '../lib/runLogEntries'
import {
  buildAgentStepTimeline,
  formatAgentStepDetail,
  toLogScreenshot,
} from '../lib/runLogEntries'
import type { ActionToolRegistry } from '../lib/toolRegistry'
import { selectMemoryItems } from '../lib/memoryIndex'
import { beginSkillRun, finishSkillRun, formatSkillsForPrompt } from '../lib/skillStore'
import { observeSkillStep } from '../lib/skillLearning'
import {
  currentExchange, settleSupplements, taskSupplements, updatePendingSupplement,
  type ChatQueue, type QueueItem,
} from './agentRunInteraction'
import { useLatestValue } from './useLatestValue'
import type { DeviceSnapshotUpdate } from './useDeviceController'

type QueuedChatMessage = { session: AgentSession; backend: DeviceBackend; signal?: AbortSignal; item: QueueItem }
export type ChatReceipt = { draftId?: string; status: 'unsent' | 'accepted' | 'saved' | 'queued' }
type AutomationReceipt = { status: AutomationResult; canContinue?: () => boolean }
type AutomationResult = 'done' | 'paused' | 'failed' | 'busy'

// Starting an independent task replaces run state and appends to these three
// arrays. Keep their previous contents for a failed first commit, without
// duplicating screenshots or losing the store's revision on the live object.
function beforeSubmission(session: AgentSession): AgentSession {
  return { ...session, messages: session.messages.slice(), events: session.events.slice(), runs: session.runs?.slice() }
}

function acceptsAutomation(session: AgentSession) {
  return session.status !== 'running' && session.status !== 'paused' &&
    session.status !== 'awaiting_review' && session.status !== 'awaiting_takeover' &&
    !session.pendingUserMessages.length && !hasUnconfirmedWrite(session)
}

type RunTask = (id: BusyTaskId, label: string, action: () => Promise<void>) => Promise<void>

const COORDINATE_ACTION_PREVIEW_MS = 2000

/**
 * Retrieval beats dumping the whole store: 48 items injected into every prompt
 * crowds out the screen, and most of them are irrelevant to the task at hand.
 */
const MEMORY_PROMPT_LIMIT = 6
const MEMORY_PROMPT_MAX_CHARS = 1800

export type RunEndNotification = {
  status: AgentRunStatus | 'error'
  title: string
  detail?: string
}

type UseAgentRunControllerInput = {
  actionProtocol: ActionProtocol
  actionToolRegistry: ActionToolRegistry
  activeThreadId: string
  addLog: (entry: LogEntryInput) => void
  appCards: AppCardMap
  backend: DeviceBackend
  deviceKey?: string
  connectionSignal?: AbortSignal
  busyTask: BusyTask | null
  canRunAgent: boolean
  client: OpenAiClient
  copy: AppCopy
  customTools: readonly CustomToolDefinition[]
  device: {
    findTaskPhone?: (key: string) => string | undefined
    applyDeviceSnapshot: (snapshot: DeviceSnapshotUpdate) => void
    invalidateInteractiveFrame?: () => void
    confirmSensitiveAction: (message: string, action: AgentAction) => boolean | Promise<boolean>
    refreshDisplayedSnapshot: (signal?: AbortSignal) => Promise<{
      screenshot: DeviceSnapshotUpdate['screenshot']
      deviceState: DeviceSnapshotUpdate['deviceState']
    }>
  }
  ensureSession: () => AgentSession
  maxSteps: number
  historyPersistent?: boolean
  memoryEnabled: boolean
  memoryItems: readonly string[]
  modelConfig: ModelConfig
  onMemoryItem: (information: string) => void
  onQueuedMessageUnsent?: (message: string, draftId: string) => void
  onRunEndNotification?: (notification: RunEndNotification) => void
  pendingStep: AgentStep | null
  runTask: RunTask
  setError: (value: string | null) => void
  setPendingStep: (step: AgentStep | null) => void
  secrets: readonly SecretRecord[]
  screenBlackoutDuringAutoControl: boolean
  safetyStrictness?: SafetyStrictness
  streamResponses: boolean
  syncConversation: (purpose?: 'before_device_write' | 'claim_exchange', previous?: AgentSession) => void | Promise<void>
  unrestrictedMode: boolean
  onIrreversibleBlocked?: (action: AgentAction, message: string) => void
}

export function useAgentRunController({
  actionProtocol,
  actionToolRegistry,
  activeThreadId,
  addLog,
  appCards,
  backend,
  deviceKey,
  connectionSignal,
  busyTask,
  canRunAgent,
  client,
  copy,
  customTools,
  device,
  ensureSession,
  maxSteps,
  historyPersistent = true,
  memoryEnabled,
  memoryItems,
  modelConfig,
  onMemoryItem,
  onQueuedMessageUnsent,
  onRunEndNotification,
  pendingStep,
  runTask,
  setError,
  setPendingStep,
  secrets,
  screenBlackoutDuringAutoControl,
  safetyStrictness = DEFAULT_SAFETY_STRICTNESS,
  streamResponses,
  syncConversation,
  unrestrictedMode,
  onIrreversibleBlocked,
}: UseAgentRunControllerInput) {
  const session = ensureSession()
  const latestSession = useLatestValue(session)
  const latestBackend = useLatestValue(backend)
  const latestConnection = useLatestValue(connectionSignal)
  const latestDevice = useLatestValue(deviceKey)
  const matchesPhone = useCallback((target: AgentSession, newTask = false) => {
    const bound = target.deviceBinding
    if (connectionSignal?.aborted || backend !== latestBackend.current || deviceKey !== latestDevice.current ||
        (!newTask && bound && (bound.taskId !== target.taskId || bound.key !== deviceKey))) {
      setError(!deviceKey ? copy.deviceErrorNotConnected
        : bound?.key.startsWith('connection:') && !device.findTaskPhone?.(bound.key) ? copy.expiredTaskDevice : copy.wrongTaskDevice)
      return false
    }
    return true
  }, [backend, connectionSignal, copy, device, deviceKey, latestBackend, latestDevice, setError])
  const bindPhone = useCallback((target: AgentSession) => {
    if (deviceKey) target.deviceBinding = { taskId: target.taskId, key: deviceKey }
  }, [deviceKey])
  const latestReady = useLatestValue(canRunAgent)
  const latestBusy = useLatestValue(busyTask)
  const latestPendingStep = useLatestValue(pendingStep)
  const [, refreshInteraction] = useReducer((version: number) => version + 1, 0)
  const [lateSupplements, setLateSupplements] = useState<(ChatSupplement & { threadId: string })[]>([])
  const isCurrentSession = useCallback((target: AgentSession) =>
    target.id === activeThreadId && latestSession.current === target && ensureSession() === target,
  [activeThreadId, ensureSession, latestSession])
  const publish = useCallback((purpose?: 'before_device_write' | 'claim_exchange') => {
    const saved = syncConversation(purpose)
    refreshInteraction()
    return saved
  }, [syncConversation])
  const exchange = currentExchange(session)
  const abortRef = useRef<AbortController | null>(null)
  const pendingAbortRef = useRef<AbortController | null>(null)
  const waitingForLock = useRef<AbortController | null>(null)
  const pauseRequestedRef = useRef(false)
  // Mirrors `pauseRequestedRef` for the UI: the request is cooperative, so the
  // click has no visible effect until the in-flight step finishes. Without this
  // the pause button looks broken for the length of that step.
  const [runPausing, setRunPausing] = useState(false)
  const [runStopping, setRunStopping] = useState(false)
  // The ref serializes submissions even before React has rendered busyTask.
  const queuedMessagesRef = useRef<QueuedChatMessage[]>([])
  const [verifyQueue, setVerifyQueue] = useState(false)
  const verifyQueueRef = useLatestValue(verifyQueue)
  const initialClaimRef = useRef<{ runId: string; promise: Promise<boolean> } | null>(null)
  // A failed result gates queued work until the user explicitly releases it.
  const reviewGateRef = useRef(false)
  const nextQueueId = useRef(0)
  const dispatched = useRef(new Set<string>())
  const [submittedIds, setSubmittedIds] = useState<ReadonlySet<string>>(new Set())
  const [queuedChatMessages, setQueuedChatMessages] = useState<QueuedChatMessage[]>([])
  const consumedSteps = useRef(new WeakSet<AgentStep>())
  // A fast task can begin and end inside one React batch, so busyTask alone
  // cannot wake the queue. Publish a fresh snapshot when the lock is released.
  const wakeQueue = useCallback(() => {
    if (queuedMessagesRef.current.length) {
      setQueuedChatMessages([...queuedMessagesRef.current])
    }
  }, [])
  const clearQueue = useCallback(() => {
    if (queuedMessagesRef.current.length) {
      queuedMessagesRef.current = []
      setQueuedChatMessages(queuedMessagesRef.current)
    }
    reviewGateRef.current = false
  }, [])

  useEffect(() => () => {
    waitingForLock.current?.abort()
    abortRef.current?.abort()
    pendingAbortRef.current?.abort()
  }, [session])

  const holdQueue = useCallback((removed?: QueuedChatMessage) => {
    // A failed lock leaves the head in place. A rejected save must put it
    // back ahead of any tasks added while the storage operation was pending.
    const queue = queuedMessagesRef.current
    const next = removed ?? queue[0]
    if (!next || next.item.held || !isCurrentSession(next.session) || next.backend !== latestBackend.current ||
        next.signal !== latestConnection.current || next.signal?.aborted) return false
    queuedMessagesRef.current = [{ ...next, item: { ...next.item, held: true } }, ...(removed ? queue : queue.slice(1))]
    setQueuedChatMessages(queuedMessagesRef.current)
    setError(copy.chatQueueHeld)
    return true
  }, [copy, isCurrentSession, latestBackend, latestConnection, setError])

  const threadBusy = useCallback(() => {
    if (isCurrentSession(session) && !holdQueue()) {
      setError(copy.chatThreadBusy)
    }
    return false
  }, [copy, holdQueue, isCurrentSession, session, setError])

  // Take the local busy slot first. Stop and disconnection can both arrive
  // before the browser invokes the Web Locks callback, even with ifAvailable.
  const runInThread = useCallback<RunTask>((id, label, action) => runTask(id, label, async () => {
    const waiting = new AbortController()
    waitingForLock.current = waiting
    try {
      await withThreadRunLock(session.id, async () => {
        if (waiting.signal.aborted || !isCurrentSession(session)) return
        waitingForLock.current = null
        await action()
      }, () => { if (!waiting.signal.aborted) threadBusy() })
    } catch (caught) {
      // A browser can reject the lock request before invoking either callback.
      // Errors from the action itself still belong to the running task.
      if (waitingForLock.current !== waiting) throw caught
      if (!waiting.signal.aborted) threadBusy()
    } finally {
      if (waitingForLock.current === waiting) waitingForLock.current = null
    }
  }), [isCurrentSession, runTask, session, threadBusy])

  // Commit the new status and any exchange outcome together. A tab that lost
  // the revision check must not send a model request or even dim the phone.
  const claim = useCallback(async (previous?: AgentSession, receipt?: ChatReceipt) => {
    try {
      if (previous) await syncConversation('claim_exchange', previous)
      else await publish('claim_exchange')
      if (receipt) receipt.status = 'accepted'
      return isCurrentSession(session)
    } catch (caught) {
      setError(copy.chatThreadClaimFailed)
      if (caught instanceof ThreadConflictError) {
        if (receipt) receipt.draftId = caught.draftId
        return false
      }
      if (previous) return false
      // History replaces a stale object before rejecting. Only a local
      // storage failure can leave this run active on the original object.
      if (isCurrentSession(session) && session.status === 'running') {
        recordThreadStatus(session, 'paused', copy.chatThreadClaimFailed)
        await publish()
      }
      return false
    }
  }, [copy, isCurrentSession, publish, session, setError, syncConversation])

  // Older chats and imports have no local phone assignment. Only an explicit
  // resume or reply may bind them, and only to the selection shown in the dialog.
  const [confirmingPhone, setConfirmingPhone] = useState(false)
  const confirmation = useRef<((ok: boolean) => void) | null>(null)
  const settlePhone = useCallback((ok: boolean) => {
    const resolve = confirmation.current
    if (!resolve) return
    confirmation.current = null
    setConfirmingPhone(false)
    resolve(ok)
  }, [])
  const currentTask = session.taskId
  const currentRun = session.currentRunId
  const currentRequest = exchange?.id
  useEffect(() => () => settlePhone(false), [session, currentTask, currentRun, currentRequest, deviceKey, connectionSignal, settlePhone])
  const confirmPhone = useCallback(async () => {
    if (!deviceKey || confirmation.current || !matchesPhone(session)) return false
    const accepted = await new Promise<boolean>(resolve => {
      confirmation.current = resolve
      setConfirmingPhone(true)
    })
    return accepted && isCurrentSession(session) && session.taskId === currentTask &&
      session.currentRunId === currentRun && currentExchange(session)?.id === currentRequest &&
      !latestBusy.current && latestReady.current === canRunAgent && matchesPhone(session)
  }, [canRunAgent, deviceKey, currentTask, currentRun, currentRequest, session, isCurrentSession, latestBusy, latestReady, matchesPhone])

  const publishRunResult = useCallback((target: AgentSession, result: AgentRunResult) => {
    const notice = createRunEndNotification(result, copy, maxSteps)
    const { status, title, detail } = notice
    addLog({
      tone: status === 'done' && result.review?.verified !== false ? 'ok' : status === 'paused' ? 'info' : 'warn',
      title,
      detail,
    })
    if (result.grounding && !result.grounding.ok) {
      addLog({
        tone: 'warn', title: copy.groundingWarning(result.grounding.violations.length),
        detail: result.grounding.violations.map(({ kind, value }) => `${kind}: ${value}`).join('\n'),
      })
    }
    const failureClass = result.failureClass ?? result.steps.at(-1)?.failureClass
    if (status === 'max_steps') {
      recordThreadStatus(target, 'awaiting_review', `${title}: ${maxSteps}`, { reviewKind: 'max_steps' })
    } else if (status === 'loop_guard' || status === 'stopped') {
      recordThreadStatus(target, 'stopped', detail ?? title, {
        failureClass: status === 'loop_guard' ? 'loop_guard' : 'aborted',
      })
    } else {
      recordThreadStatus(target, status, detail ?? title, {
        ...(result.reviewKind ? { reviewKind: result.review && result.reviewKind === 'answer' ? 'other' : result.reviewKind } : {}),
        ...(failureClass ? { failureClass } : {}),
      })
    }
    notifyRunEnd(onRunEndNotification, notice)
  }, [addLog, copy, maxSteps, onRunEndNotification])

  const holdForReview = useCallback(() => {
    const index = queuedMessagesRef.current.findIndex(entry => entry.item.kind === 'task')
    if (index < 0) return false
    const next = queuedMessagesRef.current[index]
    if (next.item.held && next.item.review) return true
    const queue = queuedMessagesRef.current.slice()
    queue[index] = { ...next, item: { ...next.item, held: true, review: true } }
    queuedMessagesRef.current = queue
    setQueuedChatMessages(queue)
    return true
  }, [])

  const runAutoLoop = useCallback(async (
    message?: string, newTask = false, continueTask = false,
    source?: {
      automation?: AutomationReceipt
      receipt?: ChatReceipt
      queued?: QueuedChatMessage
      reply?: { id: string; outcome: ExchangeOutcome; accepted: boolean }
    },
  ) => {
    if (!isCurrentSession(session) || abortRef.current || pendingAbortRef.current) return
    await runInThread('run-agent', copy.runAgentTask, async () => {
      if (!isCurrentSession(session) || !matchesPhone(session, newTask)) return
      const { automation, queued, reply } = source ?? {}
      if (automation?.canContinue && !automation.canContinue()) {
        automation.status = 'paused'
        return
      }
      // A competing operation can acquire the busy lock before this reply.
      // Keep the card and its text intact until this exact request is accepted.
      if (reply) {
        const request = currentExchange(session)
        const turn = session.turns.at(-1)
        if (!turn || request?.id !== reply.id || (request.expiresAt !== undefined && Date.now() >= request.expiresAt)) return
        turn.exchangeOutcome = reply.outcome
      }
      // A competing operation can win the busy lock after the last render.
      // Dequeue only inside the accepted task, and only its exact revision.
      if (queued) {
        if (queuedMessagesRef.current[0] !== queued || queued.item.held) return
        queuedMessagesRef.current = queuedMessagesRef.current.slice(1)
        setQueuedChatMessages(queuedMessagesRef.current)
      }
      if (automation) automation.status = 'failed'
      const previous = newTask ? beforeSubmission(session) : undefined
      if (newTask && message) startThreadTask(session, message)
      bindPhone(session)
      const { runId } = beginThreadRun(session, { modelConfig, actionProtocol })
      if (continueTask) {
        const pendingIds = new Set(session.pendingUserMessages.map(({ id }) => id))
        for (const entry of session.messages) {
          if (pendingIds.has(entry.id) && entry.supplement?.status === 'received') entry.runId = runId
        }
      }
      if (message) {
        addUserMessage(session, message)
        addLog({ tone: 'info', title: copy.userMessage, detail: message })
      }
      setLateSupplements([])
      // The runner takes a new device snapshot before planning. Never restore a
      // historical image as the active screen after user intervention.
      delete session.activeScreenshotRecall
      const abortController = new AbortController()
      abortRef.current = abortController
      pauseRequestedRef.current = false
      setRunPausing(false)
      const ownsRun = () => isCurrentSession(session) && session.currentRunId === runId
      const checkWorkflow = () => {
        if (automation?.canContinue && !automation.canContinue()) abortController.abort()
        throwIfAborted(abortController.signal)
      }
      let screenBlackoutActive = false
      try {
        recordThreadStatus(session, 'running', copy.runAgentTask)
        const receipt: ChatReceipt | undefined = queued ? { status: 'unsent' } : source?.receipt
        const claimPromise = claim(previous, receipt)
        const pendingClaim = newTask ? { runId, promise: claimPromise } : null
        if (pendingClaim) initialClaimRef.current = pendingClaim
        let accepted: boolean
        try {
          accepted = await claimPromise
        } finally {
          if (pendingClaim && initialClaimRef.current === pendingClaim) initialClaimRef.current = null
        }
        if (!accepted) {
          if (queued && receipt?.status === 'unsent' && !abortController.signal.aborted &&
              queued.backend === latestBackend.current && queued.signal === latestConnection.current && !queued.signal?.aborted) {
            if (receipt.draftId) {
              // A revision conflict replaced this chat. Preserve the text, but
              // never transplant executable queue entries to the replacement.
              const remaining = queuedMessagesRef.current.filter(entry => entry.session === session)
              if (remaining.length) clearQueue()
              onQueuedMessageUnsent?.([queued, ...remaining].map(entry => entry.item.message).join('\n'), receipt.draftId)
            } else {
              holdQueue(queued)
            }
          }
          return
        }
        if (!ownsRun()) return
        if (reply) reply.accepted = true
        if (!matchesPhone(session)) abortController.abort()
        checkWorkflow()
        screenBlackoutActive = await startScreenBlackoutForAutoControl({
          addLog,
          backend,
          copy,
          enabled: screenBlackoutDuringAutoControl,
        })
        if (!ownsRun()) return
        const { createAgentRunner } = await import('../lib/agent')
        checkWorkflow()
        if (!ownsRun()) return
        const skillRun = beginSkillRun(session.task, runId)
        const skillPrompt = formatSkillsForPrompt(skillRun.suggested)
        // The tab can sleep during a provider call, proxy setup or retry delay.
        // Check here for every kind of model call and again at the transport.
        const prepare = <T,>(request: T) => {
          checkWorkflow()
          return automation ? { ...request, beforeSend: checkWorkflow } : request
        }
        // A model can take seconds to answer after receiving a supplement.
        // Lock that exact set synchronously when the request leaves this tab.
        const planningClient: OpenAiClient = {
          repairAction: client.repairAction && (request => client.repairAction!(prepare(request))),
          completeFinalResponse: client.completeFinalResponse && (request => client.completeFinalResponse!(prepare(request))),
          completeAction(request) {
            const input = prepare(request)
            if (ownsRun() && session.pendingUserMessages.length) {
              const sent = new Set(request.conversation?.map(({ id }) => id))
              for (const { id } of session.pendingUserMessages) {
                if (sent.has(id)) dispatched.current.add(id)
              }
              setSubmittedIds(new Set(dispatched.current))
            }
            return client.completeAction(input)
          },
        }
        const runner = createAgentRunner({ device: backend, client: planningClient, toolRegistry: actionToolRegistry })
        const result = await runner.run({
          runId,
          modelConfig: { ...modelConfig, stream: streamResponses },
          actionProtocol,
          task: session.task,
          autoExecute: true,
          appCards,
          customTools,
          maxSteps,
          memoryEnabled,
          ...(skillPrompt ? { skillPrompt } : {}),
          memoryItems: selectMemoryItems(memoryItems, session.task, {
            limit: MEMORY_PROMPT_LIMIT,
            maxChars: MEMORY_PROMPT_MAX_CHARS,
          }),
          session,
          secrets,
          signal: abortController.signal,
          onMemoryItem,
          onIrreversibleBlocked,
          confirmSensitiveAction: device.confirmSensitiveAction,
          unrestrictedMode,
          safetyStrictness,
          shouldPause: () => pauseRequestedRef.current,
          onSnapshot: (snapshot) => {
            if (ownsRun()) device.applyDeviceSnapshot(snapshot)
          },
          onMessagesApplied: (ids, step) => {
            if (ownsRun() && settleSupplements(session, runId, { ids, step })) publish()
          },
          onBeforeDeviceWrite: async () => {
            if (!ownsRun()) return abortController.abort()
            checkWorkflow()
            device.invalidateInteractiveFrame?.()
            await publish('before_device_write')
            checkWorkflow()
          },
          onStep: async (step) => {
            if (!ownsRun()) return abortController.abort()
            device.applyDeviceSnapshot(step)
            setPendingStep(step.action.action === 'done' ? null : step)
            addLog({
              tone: 'info',
              title: copy.stepPreview(step.index, step.preview),
              detail: formatAgentStepDetail(step),
              screenshot: toLogScreenshot(step.screenshot),
              timeline: buildAgentStepTimeline(step),
            })
            publish()
            if (isCoordinatePreviewAction(step.action)) {
              await delayWithAbort(COORDINATE_ACTION_PREVIEW_MS, abortController.signal)
            }
          },
          onExecuted: async (step, commandResult, success) => {
            if (!ownsRun()) return abortController.abort()
            addLog({
              tone: success ? 'ok' : 'error',
              title: success ? copy.executedAction(step.preview) : copy.failedAction(step.preview),
              detail: commandResult,
              screenshot: toLogScreenshot(step.screenshot),
              timeline: buildAgentStepTimeline(step, commandResult),
            })
            setPendingStep(null)
            if (success) {
              if (skillRun.suggested.length) await observeSkillStep(step)
              await device.refreshDisplayedSnapshot(abortController.signal)
            }
            if (ownsRun() && !abortController.signal.aborted) {
              publish()
            }
          },
        })

        if (!ownsRun()) return
        settleSupplements(session, runId)
        const { drafted } = finishSkillRun(skillRun, result, {
          threadId: session.id,
          verified: result.review?.verified === true,
        })
        if (drafted) addLog({ tone: 'info', title: copy.skillDrafted(drafted.title) })
        publishRunResult(session, result)
        if (result.status === 'done' && result.review?.verified !== true && verifyQueueRef.current) {
          reviewGateRef.current = true
          holdForReview()
        }
        if (automation) {
          if (result.status === 'done' && result.review?.verified !== false) automation.status = 'done'
          else if (result.status !== 'stopped' && result.status !== 'loop_guard') automation.status = 'paused'
        }
        // The preview belongs to the automatic run. Keeping it after a takeover
        // hides the human-assistance card and can replay an already recorded step.
        setPendingStep(null)
        await publish()
      } catch (caught) {
        if (!ownsRun()) return
        settleSupplements(session, runId)
        setPendingStep(null)
        if (abortController.signal.aborted || isAbortError(caught)) {
          publishRunResult(session, { status: 'stopped', steps: [] })
          await publish()
          return
        }
        const message = formatCaughtError(caught)
        recordThreadStatus(session, 'error', message, {
          failureClass: classifyThrownFailure(caught),
        })
        notifyRunEnd(onRunEndNotification, {
          status: 'error',
          title: copy.sessionStatusError,
          detail: message,
        })
        await publish()
        throw caught
      } finally {
        if (screenBlackoutActive) {
          await stopScreenBlackoutForAutoControl({ addLog, backend, copy })
        }
        if (abortRef.current === abortController) {
          if (automation && (abortController.signal.aborted || queuedMessagesRef.current.length || !ownsRun())) {
            automation.status = 'paused'
          }
          if (dispatched.current.size) {
            dispatched.current.clear()
            setSubmittedIds(new Set())
          }
          abortRef.current = null
          setRunStopping(false)
          wakeQueue()
        }
        pauseRequestedRef.current = false
        setRunPausing(false)
      }
    })
  }, [
    actionToolRegistry,
    actionProtocol,
    addLog,
    appCards,
    backend,
    bindPhone,
    clearQueue,
    holdQueue,
    holdForReview,
    latestBackend,
    latestConnection,
    matchesPhone,
    client,
    copy,
    customTools,
    device,
    isCurrentSession,
    session,
    maxSteps,
    memoryEnabled,
    memoryItems,
    modelConfig,
    onIrreversibleBlocked,
    onMemoryItem,
    onQueuedMessageUnsent,
    onRunEndNotification,
    claim,
    runInThread,
    screenBlackoutDuringAutoControl,
    secrets,
    safetyStrictness,
    setPendingStep,
    streamResponses,
    publish,
    publishRunResult,
    verifyQueueRef,
    unrestrictedMode,
    wakeQueue,
  ])

  const automationReady = canRunAgent && !busyTask && !pendingStep && !queuedChatMessages.length &&
    acceptsAutomation(session)
  const runAutomationTask = useCallback(async (raw: string, canContinue?: () => boolean): Promise<AutomationResult> => {
    const message = raw.trim()
    if (!message || confirmation.current || !isCurrentSession(session) || backend !== latestBackend.current || !latestReady.current ||
        latestBusy.current || latestPendingStep.current || abortRef.current || pendingAbortRef.current ||
        queuedMessagesRef.current.length || !acceptsAutomation(session)) return 'busy'
    // runTask may reject an overlapping call without invoking its callback.
    // Never infer this task's outcome from a previous session's status.
    const receipt: AutomationReceipt = { status: 'busy', canContinue }
    try {
      await runAutoLoop(message, true, false, { automation: receipt })
      return receipt.status
    } catch {
      return 'failed'
    }
  }, [backend, isCurrentSession, latestBackend, latestBusy, latestPendingStep, latestReady, runAutoLoop, session])

  const executePendingStep = useCallback(async () => {
    const target = ensureSession()
    const sourceStep = pendingStep
    const plannedTurn = sourceStep?.turnId ? target.turns.at(-1) : undefined
    if (!sourceStep || sourceStep !== latestPendingStep.current || busyTask || pendingAbortRef.current || abortRef.current ||
        !isCurrentSession(target) || consumedSteps.current.has(sourceStep) || sourceStep.executionResult !== undefined ||
        (sourceStep.runId && sourceStep.runId !== target.currentRunId) ||
        (sourceStep.turnId && (!plannedTurn || plannedTurn.id !== sourceStep.turnId || plannedTurn.taskId !== target.taskId ||
          plannedTurn.runId !== target.currentRunId || plannedTurn.status !== 'planned'))) {
      return
    }
    if (!matchesPhone(target)) return
    const step = { ...sourceStep, timing: { ...sourceStep.timing } }
    if (!step.screenTree && backend.getScreenTree && isPositionAction(step.executionAction)) {
      consumedSteps.current.add(sourceStep)
      if (!target.currentRunId) beginThreadRun(target, { modelConfig, actionProtocol })
      recordThreadStatus(target, 'awaiting_review', copy.reviewMissingScreen, { reviewKind: 'other', failureClass: 'action_stale' })
      addLog({ tone: 'warn', title: copy.stepStatusAwaitingReview, detail: copy.reviewMissingScreen })
      setPendingStep(null)
      publish()
      return
    }

    let replan = false
    const sourceRunId = target.currentRunId
    const taskId = target.taskId
    await runInThread('execute-action', copy.executeActionTask, async () => {
      if (!isCurrentSession(target) || consumedSteps.current.has(sourceStep) || sourceStep !== latestPendingStep.current ||
          sourceRunId !== target.currentRunId || taskId !== target.taskId || pendingAbortRef.current || abortRef.current ||
          (plannedTurn && (target.turns.at(-1) !== plannedTurn || plannedTurn.status !== 'planned'))) return
      if (!matchesPhone(target)) return
      bindPhone(target)
      consumedSteps.current.add(sourceStep)
      let runId = target.currentRunId
      if (!runId) runId = beginThreadRun(target, { modelConfig, actionProtocol }).runId
      step.runId = runId
      if (plannedTurn) plannedTurn.runId = runId
      const ownsIdentity = () => isCurrentSession(target) && target.currentRunId === runId && target.taskId === taskId &&
        (!plannedTurn || plannedTurn === target.turns.at(-1))
      const ownsPlan = () => ownsIdentity() && target.status === 'running'
      const pendingAbort = new AbortController()
      pendingAbortRef.current = pendingAbort
      let claimed = false
      try {
        recordThreadStatus(target, 'running', copy.executeActionTask)
        claimed = await claim()
        if (!claimed || !ownsPlan()) return
        if (!matchesPhone(target)) pendingAbort.abort()
        throwIfAborted(pendingAbort.signal)
        const { finalizePendingDoneStep, recordAgentStepExecutionDuration, recordAgentStep } = await import('../lib/agent')
        throwIfAborted(pendingAbort.signal)
        if (!ownsPlan()) return
        if (step.action.action === 'done') {
          const result = await finalizePendingDoneStep({
            client,
            modelConfig: { ...modelConfig, stream: streamResponses },
            session: target,
            task: target.task,
            step,
            runId,
            signal: pendingAbort.signal,
          })
          // Finalizing the answer itself sets the terminal status on this run.
          if (!ownsIdentity()) return
          replan = result.status === 'paused' && target.pendingUserMessages.length > 0
          if (result.status !== 'paused') publishRunResult(target, result)
          return
        }

        const executionStartedAt = performance.now()
        const deviceCommands: string[][] = []
        const result = await actionToolRegistry.execute(step.executionAction, {
          device: backend,
          confirmSensitiveAction: device.confirmSensitiveAction,
          unrestrictedMode,
          safetyContext: {
            task: target.task,
            currentApp: step.currentApp,
            deviceState: step.deviceState,
            modelOutput: step.modelOutput,
            strictness: safetyStrictness,
          },
          customTools,
          secrets,
          screenshotRecallThread: target,
          screenTree: step.screenTree,
          screenRefs: step.screenRefs,
          elementRefs: step.elementRefs,
          deviceScreen: step.screenshot.screen,
          isPlanCurrent: () => ownsPlan() && latestPendingStep.current === sourceStep &&
            !pendingAbort.signal.aborted && target.pendingUserMessages.length === 0,
          writeCheckpoint: threadWriteCheckpoint(target, runId, () => {
            if (!ownsPlan()) return pendingAbort.abort()
            device.invalidateInteractiveFrame?.()
            return publish('before_device_write')
          }),
          onDeviceCommand: (argv) => deviceCommands.push([...argv]),
          signal: pendingAbort.signal,
          onIrreversibleBlocked,
        })
        if (!ownsPlan()) return
        recordAgentStepExecutionDuration(step, performance.now() - executionStartedAt)
        if (deviceCommands.length > 0) {
          step.deviceCommands = deviceCommands
        }
        step.toolName = result.toolName
        if (result.failureKind) {
          step.failureClass = result.failureKind
        }
        if (result.safetyDecision) {
          step.safetyDecision = result.safetyDecision
        }
        if (result.takeoverKind) {
          step.takeoverKind = result.takeoverKind
        }
        if (result.reviewKind) {
          step.reviewKind = result.reviewKind
        }
        const unknownWrite = isDeviceWriteOutcomeUnknown(result) && !result.safetyDecision
        if (unknownWrite) step.reviewKind = 'other'
        recordAgentStep(target, step, result.summary, result.success, {
          memoryEnabled,
          onMemoryItem,
        })
        throwIfAborted(pendingAbort.signal)
        if (!ownsPlan()) return
        addLog({
          tone: result.success ? 'ok' : 'error',
          title: result.success
            ? copy.executedAction(step.preview)
            : copy.failedAction(step.preview),
          detail: result.summary,
          screenshot: toLogScreenshot(step.screenshot),
          timeline: buildAgentStepTimeline(step, result.summary),
        })
        if (!result.success) {
          if (result.failureKind === 'checkpoint_failed') {
            publishRunResult(target, { status: 'paused', steps: [step], failureClass: result.failureKind })
            return
          }
          setError(result.summary)
          replan = result.failureKind === 'action_stale' && target.pendingUserMessages.length > 0
          if (!replan) publishRunResult(target, {
            status: result.safetyDecision === 'take_over' ? 'awaiting_takeover' : 'awaiting_review',
            steps: [step], reason: result.summary,
            ...(unknownWrite ? { failureClass: 'device_write_unknown' } : {}),
            reviewKind: result.safetyDecision === 'block' ? 'blocked' : step.reviewKind,
          })
        } else {
          await device.refreshDisplayedSnapshot(pendingAbort.signal)
          throwIfAborted(pendingAbort.signal)
          if (!ownsPlan()) return
          replan = target.pendingUserMessages.length > 0
          if (!replan) recordThreadStatus(target, 'idle')
        }
      } catch (caught) {
        if (!ownsPlan()) return
        if (classifyThrownFailure(caught) === 'device_write_unknown') {
          step.failureClass = 'device_write_unknown'
          const { recordAgentStep } = await import('../lib/agent')
          if (!ownsPlan()) return
          recordAgentStep(target, step, formatCaughtError(caught), false)
          publishRunResult(target, { status: 'awaiting_review', steps: [step], reason: formatCaughtError(caught) })
          return
        }
        if (pendingAbort.signal.aborted || isAbortError(caught)) {
          publishRunResult(target, { status: 'stopped', steps: [step] })
          return
        }
        recordThreadStatus(target, 'error', formatCaughtError(caught), {
          failureClass: classifyThrownFailure(caught),
        })
        throw caught
      } finally {
        if (pendingAbortRef.current === pendingAbort) {
          pendingAbortRef.current = null
          setRunStopping(false)
          if (!claimed && latestPendingStep.current === sourceStep) setPendingStep(null)
          if (claimed && ownsIdentity()) {
            if (replan) recordThreadStatus(target, 'paused', copy.runPaused)
            else settleSupplements(target, runId)
            wakeQueue()
            if (latestPendingStep.current === sourceStep) setPendingStep(null)
            await publish()
          }
        }
      }
    })
    if (replan && canRunAgent && isCurrentSession(target) && target.status === 'paused') {
      await runAutoLoop(undefined, false, true)
    }
  }, [
    actionProtocol,
    actionToolRegistry,
    runAutoLoop,
    addLog,
    backend,
    bindPhone,
    matchesPhone,
    busyTask,
    client,
    copy,
    customTools,
    canRunAgent,
    device,
    ensureSession,
    isCurrentSession,
    latestPendingStep,
    memoryEnabled,
    onIrreversibleBlocked,
    onMemoryItem,
    modelConfig,
    pendingStep,
    publish,
    publishRunResult,
    runInThread,
    claim,
    setError,
    setPendingStep,
    secrets,
    safetyStrictness,
    streamResponses,
    unrestrictedMode,
    wakeQueue,
  ])

  const submitChatMessage = useCallback(
    async (rawMessage: string, mode?: ChatSubmissionMode, intendedRunId?: string, receipt: ChatReceipt = { status: 'unsent' }) => {
      const message = rawMessage.trim()
      if (!message || !isCurrentSession(session)) return
      const stopping = abortRef.current?.signal.aborted || pendingAbortRef.current?.signal.aborted
      const running = abortRef.current || pendingAbortRef.current
      if (mode === 'supplement') {
        receipt.status = 'accepted'
        // An expired supplement must never become the next task, even if the
        // previous run ended between the click and this callback.
        if (stopping || !running || session.status !== 'running' || !intendedRunId ||
            intendedRunId !== session.currentRunId) {
          setLateSupplements((previous) => [...previous, {
            id: `late-${Date.now()}-${previous.length}`, threadId: session.id, message, status: 'unapplied',
          }])
          addLog({ tone: 'warn', title: copy.chatSupplementUnapplied, detail: message })
          return
        }
        // Do not let a supplement race the first durable task claim. A failed
        // claim must roll back the task without a concurrent write persisting it.
        const initialClaim = initialClaimRef.current
        if (initialClaim?.runId === intendedRunId && !await initialClaim.promise) {
          setLateSupplements((previous) => [...previous, {
            id: 'late-' + Date.now() + '-' + previous.length, threadId: session.id, message, status: 'unapplied',
          }])
          addLog({ tone: 'warn', title: copy.chatSupplementUnapplied, detail: message })
          return
        }
        if (!isCurrentSession(session) || abortRef.current?.signal.aborted || session.status !== 'running' ||
            session.currentRunId !== intendedRunId) {
          setLateSupplements((previous) => [...previous, {
            id: 'late-' + Date.now() + '-' + previous.length, threadId: session.id, message, status: 'unapplied',
          }])
          addLog({ tone: 'warn', title: copy.chatSupplementUnapplied, detail: message })
          return
        }
        const queued = queueUserMessage(session, message)
        const entry = session.messages.findLast((item) => item.id === queued.id)
        if (entry) entry.supplement = { status: 'received' }
        addLog({ tone: 'info', title: copy.chatSupplementReceived, detail: message })
        publish()
        return
      }
      if (stopping || (intendedRunId && intendedRunId !== session.currentRunId) ||
          (busyTask && busyTask.id !== 'run-agent' && busyTask.id !== 'execute-action')) return
      if (busyTask || running || currentExchange(session) || queuedMessagesRef.current.length ||
          (mode === 'queue' && session.status !== 'idle' && session.status !== 'done')) {
        // The queue is volatile. Never claim that an offline task was saved or
        // let a new connection silently execute it after an exchange.
        if (!canRunAgent) return
        receipt.status = 'queued'
        const item: QueueItem = { kind: 'task', id: `queued-${++nextQueueId.current}`, message }
        const hasReviewHead = queuedMessagesRef.current.some(entry => entry.item.review && entry.item.held)
        const queuedItem = reviewGateRef.current && !hasReviewHead ? { ...item, held: true, review: true } : item
        queuedMessagesRef.current = [...queuedMessagesRef.current, { session, backend, signal: connectionSignal, item: queuedItem }]
        setQueuedChatMessages(queuedMessagesRef.current)
        addLog({ tone: 'info', title: copy.userMessageQueued, detail: message })
        return
      }
      if (canRunAgent) return runAutoLoop(message, true, false, { receipt })
      if (!historyPersistent) return
      await withThreadRunLock(session.id, async () => {
        if (!isCurrentSession(session) || latestReady.current || currentExchange(session)) return false
        const previous = beforeSubmission(session)
        startThreadTask(session, message)
        addUserMessage(session, message)
        if (!await claim(previous, receipt)) return false
        receipt.status = 'saved'
        addLog({ tone: 'info', title: copy.userMessage, detail: message })
        return true
      }, threadBusy).catch(() => setError(copy.chatThreadClaimFailed))
    }, [addLog, backend, busyTask, canRunAgent, claim, connectionSignal, copy, historyPersistent, isCurrentSession, latestReady,
      publish, runAutoLoop, session, setError, threadBusy],
  )

  const resolveExchange = useCallback(async (id: string, outcome: ExchangeOutcome, answer?: string) => {
    if (!isCurrentSession(session)) return false
    const request = currentExchange(session)
    const turn = session.turns.at(-1)
    if (!turn || !request || request.id !== id) return false
    if (request.expiresAt !== undefined && Date.now() >= request.expiresAt) outcome = 'timeout'
    else if (outcome === 'timeout') return false
    if (outcome === 'answered' && (request.kind !== 'question' || !answer?.trim())) return false
    if (outcome === 'handled' && request.kind !== 'takeover') return false
    if (outcome !== 'timeout' && outcome !== 'cancelled') {
      if (!matchesPhone(session)) return false
      if (deviceKey && !session.deviceBinding && !await confirmPhone()) return false
      if (request.expiresAt !== undefined && Date.now() >= request.expiresAt) outcome = 'timeout'
    }
    const message = outcome === 'answered' ? answer!.trim()
      : outcome === 'handled' ? copy.resumeAfterTakeoverMessage : copy.exchangeSkippedMessage
    if (outcome === 'cancelled' || outcome === 'timeout' || !canRunAgent || busyTask || abortRef.current || pendingAbortRef.current) {
      return withThreadRunLock(session.id, async () => {
        if (!isCurrentSession(session) || currentExchange(session)?.id !== id) return false
        if (request.expiresAt !== undefined && Date.now() >= request.expiresAt) outcome = 'timeout'
        if (outcome === 'cancelled' || outcome === 'timeout') {
          turn.exchangeOutcome = outcome
          const detail = outcome === 'timeout' ? copy.exchangeTimedOut : copy.exchangeCancelledMessage
          clearQueue()
          recordThreadStatus(session, 'stopped', detail)
          if (!await claim()) return false
          addLog({ tone: 'warn', title: detail })
          return true
        }
        // Store an offline reply without sending it to a model or device.
        if (!matchesPhone(session)) return false
        turn.exchangeOutcome = outcome
        bindPhone(session)
        addUserMessage(session, message)
        recordThreadStatus(session, 'paused', copy.runPaused)
        return claim()
      }, threadBusy).catch(() => {
        setError(copy.chatThreadClaimFailed)
        return false
      })
    }
    const reply = { id, outcome, accepted: false }
    await runAutoLoop(message, false, false, { reply })
    return reply.accepted
  }, [addLog, bindPhone, busyTask, canRunAgent, claim, clearQueue, confirmPhone, copy, deviceKey, isCurrentSession, matchesPhone, runAutoLoop, session, setError, threadBusy])

  const latestResolve = useLatestValue(resolveExchange)
  const exchangeId = exchange?.id
  const expiresAt = exchange?.expiresAt
  useEffect(() => {
    if (!exchangeId || expiresAt === undefined) return
    const timeout = window.setTimeout(() => {
      void latestResolve.current(exchangeId, 'timeout')
    }, Math.max(0, expiresAt - Date.now()))
    return () => window.clearTimeout(timeout)
  }, [exchangeId, expiresAt, latestResolve])

  const flushNextQueuedMessage = useCallback(async () => {
    const next = queuedMessagesRef.current[0]
    if (!next) {
      return
    }
    const session = ensureSession()
    if (next.session !== session || next.backend !== backend || next.signal !== connectionSignal || next.signal?.aborted || activeThreadId !== session.id) {
      clearQueue()
      return
    }
    if (busyTask || abortRef.current || pendingAbortRef.current || !canRunAgent) {
      return
    }
    // Releasing the busy lock after a pause, error or takeover is not consent
    // to start another task. Only a successful completion reopens the queue.
    if (next.item.held || (session.status !== 'done' && session.status !== 'idle')) {
      return
    }
    await runAutoLoop(next.item.message, true, false, { queued: next })
  }, [activeThreadId, backend, busyTask, canRunAgent, clearQueue, connectionSignal, ensureSession, runAutoLoop])

  useEffect(() => {
    if (queuedChatMessages.length) {
      void flushNextQueuedMessage()
    }
  }, [queuedChatMessages, flushNextQueuedMessage])

  const stopCurrentRun = useCallback(() => {
    clearQueue()
    if (abortRef.current || pendingAbortRef.current) {
      setRunStopping(true)
    }
    pauseRequestedRef.current = false
    setRunPausing(false)
    waitingForLock.current?.abort()
    abortRef.current?.abort()
    pendingAbortRef.current?.abort()
  }, [clearQueue])

  const pauseCurrentRun = useCallback(() => {
    // Nothing to pause outside an automatic run: a single step is already
    // bounded by its own action, so requesting a pause there would be a lie.
    if (!abortRef.current || abortRef.current.signal.aborted || pauseRequestedRef.current) {
      return
    }
    pauseRequestedRef.current = true
    setRunPausing(true)
  }, [])

  const resumeRun = useCallback(async () => {
    if (!canRunAgent || busyTask || abortRef.current || pendingAbortRef.current) {
      return
    }
    if (!isCurrentSession(session) || currentExchange(session)) return
    const runId = session.currentRunId
    const event = session.events.findLast((event) => event.type === 'status_change' &&
      event.runId === runId && event.taskId === session.taskId)
    const lastStatus = event?.type === 'status_change' ? event : undefined
    if (hasUnconfirmedWrite(session) || lastStatus?.failureClass === 'device_write_unknown' || lastStatus?.reviewKind === 'blocked') return
    if (deviceKey && !session.deviceBinding && !await confirmPhone()) return
    if (session.status === 'paused') return runAutoLoop()
    if (session.status === 'awaiting_takeover') return runAutoLoop(copy.resumeAfterTakeoverMessage)
    if (session.status === 'awaiting_review') return runAutoLoop(copy.resumeAfterReviewMessage)
    if (session.status === 'stopped' && lastStatus?.failureClass === 'aborted') return runAutoLoop(copy.continueAfterStopMessage)
    if (session.status === 'error' || session.status === 'stopped') return runAutoLoop(copy.retryAfterErrorMessage)
  }, [busyTask, canRunAgent, confirmPhone, copy, deviceKey, isCurrentSession, runAutoLoop, session])

  const supplements = taskSupplements(session)
  function updateItem(item: QueueItem, replacement?: string, hold = false) {
    if (!isCurrentSession(session) || latestBackend.current !== backend ||
        abortRef.current?.signal.aborted || pendingAbortRef.current?.signal.aborted) return false
    if (item.kind === 'supplement') {
      if (hold || !updatePendingSupplement(session, item, dispatched.current, replacement)) return false
      publish()
    } else {
      const entries = [...queuedMessagesRef.current]
      const index = entries.findIndex((entry) => entry.session === session && entry.backend === backend && entry.signal === connectionSignal && entry.item === item)
      if (index < 0) return false
      if (replacement === undefined) entries.splice(index, 1)
      else {
        if (item.review && !hold) reviewGateRef.current = false
        entries[index] = { ...entries[index], item: { ...item, message: replacement, held: hold, review: false } }
      }
      queuedMessagesRef.current = entries
      if (reviewGateRef.current) holdForReview()
      setQueuedChatMessages(queuedMessagesRef.current)
    }
    return true
  }
  const queue: ChatQueue = {
    verifyQueue, setVerifyQueue,
    items: [
      ...supplements.filter((s) => s.status === 'received' && !submittedIds.has(s.id) &&
        session.pendingUserMessages.some(({ id }) => id === s.id))
        .map(({ id, message }) => ({ id, message, kind: 'supplement' as const })),
      ...queuedChatMessages.filter((entry) => entry.session === session && entry.backend === backend && entry.signal === connectionSignal).map(({ item }) => item),
    ],
    hold: (item) => updateItem(item, item.message, true),
    edit: (item, raw) => Boolean(raw.trim()) && updateItem(item, raw.trim()),
    withdraw: (item) => updateItem(item),
  }

  return {
    automationReady: automationReady && !confirmingPhone,
    confirmingPhone,
    settlePhone,
    runAutomationTask,
    queue,
    exchange,
    resolveExchange,
    runId: session.currentRunId,
    supplements: [...supplements, ...lateSupplements.filter((s) => s.threadId === session.id)],
    executePendingStep,
    queuedChatMessageCount: queuedChatMessages.length,
    pauseCurrentRun,
    resumeRun,
    runPausing,
    runStopping,
    stopCurrentRun,
    submitChatMessage,
  }
}

export function createRunEndNotification(
  result: AgentRunResult,
  copy: AppCopy,
  maxSteps: number,
): RunEndNotification {
  if (result.status === 'done') {
    return {
      status: result.status,
      title: result.review?.verified === false ? copy.reviewUnchecked : copy.taskComplete,
      detail: result.finalResponse,
    }
  }
  if (result.status === 'max_steps') {
    return {
      status: result.status,
      title: copy.maxStepsReached,
      detail: `${maxSteps} steps`,
    }
  }
  if (result.status === 'paused') {
    return {
      status: result.status,
      title: copy.runPaused,
      ...(result.failureClass === 'checkpoint_failed' ? { detail: copy.writeCheckpointFailed } : {}),
    }
  }
  if (result.status === 'stopped') {
    return {
      status: result.status,
      title: copy.runStopped,
    }
  }
  if (result.status === 'awaiting_review') {
    return {
      status: result.status,
      title: copy.stepStatusAwaitingReview,
      detail: localizedReviewReason(result, copy),
    }
  }
  if (result.status === 'awaiting_takeover') {
    return {
      status: result.status,
      title: copy.manualTakeoverRequested,
      detail: result.reason,
    }
  }

  return {
    status: result.status,
    title: copy.loopGuardStopped,
    detail: result.reason,
  }
}

function localizedReviewReason(result: AgentRunResult, copy: AppCopy) {
  if ((result.failureClass ?? result.steps.at(-1)?.failureClass) === 'device_write_unknown') {
    return copy.needsYouUnknownWriteBody
  }
  switch (result.review?.reason) {
    case 'limit': return result.steps.at(-1)?.limitNotice ?? copy.needsYouLimitBody
    case 'incomplete': return copy.reviewIncomplete
    case 'unmatched': return copy.groundingWarning(result.review?.grounding.violations.length ?? 0)
    case 'misaligned': return copy.reviewMisaligned
    case 'no_effect': return copy.reviewNoEffect
    case 'unchecked': return copy.reviewUnchecked
    default: return result.reason
  }
}

function notifyRunEnd(
  onRunEndNotification: ((notification: RunEndNotification) => void) | undefined,
  notification: RunEndNotification,
) {
  try {
    onRunEndNotification?.(notification)
  } catch {
    // Browser notification failures should never interrupt the agent run lifecycle.
  }
}

function isCoordinatePreviewAction(action: AgentAction) {
  return (
    action.action === 'tap' ||
    action.action === 'swipe' ||
    action.action === 'long_press' ||
    action.action === 'double_tap'
  )
}

function isPositionAction(action: AgentAction) {
  return ['tap', 'tap_ref', 'swipe', 'long_press', 'double_tap'].includes(action.action)
}

async function startScreenBlackoutForAutoControl({
  addLog,
  backend,
  copy,
  enabled,
}: {
  addLog: (entry: LogEntryInput) => void
  backend: DeviceBackend
  copy: AppCopy
  enabled: boolean
}) {
  if (!enabled) {
    return false
  }

  if (!backend.startScreenBlackout) {
    addLog({ tone: 'warn', title: copy.screenBlackoutStartFailed })
    return false
  }

  try {
    await backend.startScreenBlackout()
    return true
  } catch (caught) {
    addLog({
      tone: 'warn',
      title: copy.screenBlackoutStartFailed,
      detail: formatCaughtError(caught),
    })
    return false
  }
}

async function stopScreenBlackoutForAutoControl({
  addLog,
  backend,
  copy,
}: {
  addLog: (entry: LogEntryInput) => void
  backend: DeviceBackend
  copy: AppCopy
}) {
  if (!backend.stopScreenBlackout) {
    return
  }

  try {
    await backend.stopScreenBlackout()
  } catch (caught) {
    addLog({
      tone: 'error',
      title: copy.screenBlackoutRestoreFailed,
      detail: formatCaughtError(caught),
    })
  }
}

function formatCaughtError(caught: unknown) {
  return caught instanceof Error ? caught.message : String(caught)
}
