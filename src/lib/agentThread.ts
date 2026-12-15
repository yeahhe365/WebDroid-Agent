import type { DeviceScreenshot, DeviceState } from '../adapters/deviceTypes'
import type { AgentAction, TakeOverKind } from './actionTypes'
import { isActionProtocol, type ActionProtocol } from './actionProtocol'
import type { ActionSafetyDecision } from './actionSafetyPolicy'
import type { AnswerReview } from './answerReview'
import type { ChatSupplement, ExchangeOutcome } from './chatInteraction'
import type { EvidenceEntry, EvidenceSource } from './evidenceLedger'
import { startThreadTask } from './taskRuns'
import { taskScreenshotReferences } from './taskRunSelectors'
import type { TaskProgressItem } from './taskProgress'
import { createUnknownDeviceState, UNKNOWN_APP_NAME } from './deviceState'
import { isDeviceWriteOutcomeUnknown, type FailureClass } from './failureTaxonomy'
import type { ActionEffect } from './actionEffect'
import type {
  AgentConversationMessage,
  AgentHistoryItem,
  ModelConfig,
  ModelTokenUsage,
} from './openAiTypes'
import { compactScreenshotForMemory } from './screenshot'
import { truncateRetainedTailText, truncateRetainedText } from './textRetention'

const DEFAULT_THREAD_TITLE = 'New chat'
const MAX_THREAD_MEMORY_ITEMS = 24
const THREAD_MEMORY_ITEM_MAX_LENGTH = 1200
export const MAX_THREAD_SCREENSHOT_REFERENCES = 32

export type AgentThreadStatus =
  | 'idle'
  | 'running'
  | 'paused'
  | 'awaiting_review'
  | 'awaiting_takeover'
  | 'done'
  | 'stopped'
  | 'error'

/** Why a run is waiting for review. Presentation metadata, not a safety gate. */
export type ReviewKind = 'answer' | 'blocked' | 'confirm' | 'limit' | 'max_steps' | 'other'

export type AgentTurnStatus =
  | 'planned'
  | 'executed'
  | 'failed'
  | 'done'
  | 'awaiting_review'
  | 'awaiting_takeover'

export type AgentSettingsSnapshot = {
  actionProtocol?: ActionProtocol
  modelConfig?: Pick<ModelConfig, 'baseUrl' | 'model' | 'reasoningEffort' | 'stream'>
  autoExecute?: boolean
  maxSteps?: number
  memoryEnabled?: boolean
  confirmSensitiveActions?: boolean
  unrestrictedMode?: boolean
  screenBlackoutDuringAutoControl?: boolean
  preferAdbKeyboard?: boolean
  actionSettleMs?: number
  doubleTapIntervalMs?: number
  keyboardStepMs?: number
}

export type AgentDeviceSnapshot = {
  currentApp: string
  deviceState: DeviceState
  screenshot?: DeviceScreenshot
}

export type AgentScreenshotReference = {
  id: string
  taskId?: string
  runId?: string
  step: number
  title: string
  currentApp: string
  deviceState: DeviceState
  screenshot: DeviceScreenshot
  createdAt: number
}

export type AgentRecalledScreenshot = AgentScreenshotReference & {
  recalledAt: number
}

export type AgentTurnTiming = {
  captureMs: number
  currentAppMs: number
  executionMs?: number
  modelMs: number
  parseMs: number
  totalMs: number
}

export type AgentTurn = {
  id: string
  runId?: string
  taskId?: string
  index: number
  status: AgentTurnStatus
  toolName?: string
  task: string
  latestUserMessage?: string
  promptContext: string
  deviceSnapshot: AgentDeviceSnapshot
  modelOutput: string
  action: AgentAction
  executionAction: AgentAction
  preview: string
  timing: AgentTurnTiming
  usage?: ModelTokenUsage
  executionResult?: string
  success?: boolean
  failureClass?: FailureClass
  safetyDecision?: ActionSafetyDecision
  takeoverKind?: TakeOverKind
  reviewKind?: ReviewKind
  review?: AnswerReview
  exchangeOutcome?: ExchangeOutcome
  progress?: TaskProgressItem[]
  deviceCommands?: string[][]
  /** What this turn's action did to the next screen, once the next step could compare. */
  actionEffect?: ActionEffect
  createdAt: number
  completedAt?: number
  compacted?: boolean
}

type ThreadEventDetails =
  | {
      id: string
      type: 'user_message'
      messageId: string
      message: string
      createdAt: number
    }
  | {
      id: string
      type: 'device_snapshot'
      turnId?: string
      currentApp: string
      deviceState: DeviceState
      screenshot?: DeviceScreenshot
      createdAt: number
    }
  | {
      id: string
      type: 'assistant_action'
      turnId: string
      modelOutput?: string
      actionPreview: string
      createdAt: number
    }
  | {
      id: string
      type: 'assistant_message'
      messageId: string
      message: string
      createdAt: number
    }
  | {
      id: string
      type: 'action_execution'
      turnId: string
      toolName?: string
      actionPreview: string
      executionResult: string
      success?: boolean
      createdAt: number
    }
  | {
      id: string
      type: 'context_compaction'
      summary: string
      compactedThroughStep: number
      createdAt: number
    }
  | {
      id: string
      type: 'status_change'
      status: AgentThreadStatus
      message?: string
      failureClass?: FailureClass
      reviewKind?: ReviewKind
      createdAt: number
    }

export type AgentThreadEvent = ThreadEventDetails & { taskId?: string; runId?: string }

type EventInput<Event> = Event extends AgentThreadEvent ? Omit<Event, 'id' | 'createdAt'> : never

export type AgentThreadEventInput = EventInput<AgentThreadEvent>

export type AgentThread = {
  id: string
  title: string
  status: AgentThreadStatus
  task: string
  taskId?: string
  /** Opaque fingerprint of the phone assigned to the current task. */
  deviceBinding?: { taskId?: string; key: string }
  taskEvidence?: EvidenceEntry[]
  runs?: ThreadRunRecord[]
  currentRunId?: string
  currentApp: string
  deviceState: DeviceState
  lastScreenshot?: DeviceScreenshot
  deviceSnapshot?: AgentDeviceSnapshot
  visitedPackages: string[]
  visitedActivities: string[]
  lastActionPreview?: string
  lastExecutionResult?: string
  actionOutcomes: boolean[]
  errorDescriptions: string[]
  memory: string[]
  screenshotReferences: AgentScreenshotReference[]
  activeScreenshotRecall?: AgentRecalledScreenshot
  contextSummary: string
  contextCompactedThroughStep: number
  progressSummary: string
  finished: boolean
  success?: boolean
  history: AgentHistoryItem[]
  messages: (AgentConversationMessage & {
    taskId?: string
    runId?: string
    supplement?: Pick<ChatSupplement, 'status' | 'step'>
  })[]
  pendingUserMessages: QueuedUserMessage[]
  stepNumber: number
  turns: AgentTurn[]
  events: AgentThreadEvent[]
  settingsSnapshot?: AgentSettingsSnapshot
  createdAt: number
  updatedAt: number
}

export type QueuedUserMessage = {
  id: string
  message: string
  queuedAtStep: number
}

export type ThreadRunModel = {
  model: string
  provider?: string
  actionProtocol: ActionProtocol
}

export type ThreadRunRecord = {
  runId: string
  taskId?: string
  task: string
  model?: ThreadRunModel
  status?: AgentThreadStatus
  startedAt: number
  endedAt?: number
  /** Persisted before dispatch. A reload cannot infer that the phone did nothing. */
  pendingWrite?: boolean
  legacy: boolean
}

export type CreateAgentThreadOptions = {
  id?: string
  now?: number
  settingsSnapshot?: AgentSettingsSnapshot
}

export function createAgentThread(
  task: string,
  options: CreateAgentThreadOptions = {},
): AgentThread {
  const createdAt = options.now ?? Date.now()
  const thread: AgentThread = {
    id: options.id ?? createId('thread'),
    title: task.trim() || DEFAULT_THREAD_TITLE,
    status: 'idle',
    task,
    taskId: createId('task'),
    taskEvidence: [],
    runs: [],
    currentApp: UNKNOWN_APP_NAME,
    deviceState: createUnknownDeviceState(),
    visitedPackages: [],
    visitedActivities: [],
    actionOutcomes: [],
    errorDescriptions: [],
    memory: [],
    screenshotReferences: [],
    contextSummary: '',
    contextCompactedThroughStep: 0,
    progressSummary: '',
    finished: false,
    history: [],
    messages: [],
    pendingUserMessages: [],
    stepNumber: 0,
    turns: [],
    events: [],
    settingsSnapshot: options.settingsSnapshot,
    createdAt,
    updatedAt: createdAt,
  }

  if (task.trim()) {
    recordThreadUserMessage(thread, task, { now: createdAt })
  }

  return thread
}

export function recordThreadUserMessage(
  thread: AgentThread,
  message: string,
  options: { now?: number } = {},
) {
  const content = message.trim()
  if (!content) {
    throw new Error('Cannot add an empty user message.')
  }

  const now = options.now ?? Date.now()
  if (thread.finished || thread.status === 'done') {
    startThreadTask(thread, content, { now })
  }
  const entry = createConversationMessage('user', content, thread.taskId, thread.currentRunId)
  thread.messages.push(entry)
  if (!thread.task.trim()) {
    thread.task = content
  }
  if (!thread.title.trim() || thread.title === DEFAULT_THREAD_TITLE) {
    thread.title = content
  }
  addThreadEvent(
    thread,
    {
      type: 'user_message',
      messageId: entry.id,
      message: content,
    },
    { now },
  )
  return entry
}

export function queueThreadUserMessage(session: AgentThread, message: string): QueuedUserMessage {
  const entry = recordThreadUserMessage(session, message)
  const queued = {
    id: entry.id,
    message: entry.content,
    queuedAtStep: session.stepNumber,
  }
  session.pendingUserMessages.push(queued)
  return queued
}

export type StartThreadTurnInput = {
  id?: string
  runId?: string
  taskId?: string
  index: number
  task: string
  latestUserMessage?: string
  promptContext: string
  deviceSnapshot: AgentDeviceSnapshot
  modelOutput: string
  action: AgentAction
  executionAction: AgentAction
  preview: string
  timing: AgentTurnTiming
  usage?: ModelTokenUsage
  status?: AgentTurnStatus
  now?: number
}

export function startThreadTurn(thread: AgentThread, input: StartThreadTurnInput): AgentTurn {
  const now = input.now ?? Date.now()
  const turnDeviceSnapshot = omitSnapshotScreenshot(input.deviceSnapshot)
  const runId = input.runId ?? thread.currentRunId
  const taskId = input.taskId ?? thread.taskId
  const turn: AgentTurn = {
    id: input.id ?? createId('turn'),
    ...(runId ? { runId } : {}),
    ...(taskId ? { taskId } : {}),
    index: input.index,
    status: input.status ?? 'planned',
    task: input.task,
    latestUserMessage: input.latestUserMessage,
    promptContext: input.promptContext,
    deviceSnapshot: turnDeviceSnapshot,
    modelOutput: input.modelOutput,
    action: input.action,
    executionAction: input.executionAction,
    preview: input.preview,
    timing: input.timing,
    ...(input.usage ? { usage: input.usage } : {}),
    ...(input.action.action === 'take_over' && input.action.kind
      ? { takeoverKind: input.action.kind }
      : {}),
    createdAt: now,
  }

  thread.turns.push(turn)
  updateThreadDeviceSnapshot(thread, input.deviceSnapshot)
  addThreadEvent(
    thread,
    {
      type: 'device_snapshot',
      taskId: turn.taskId,
      runId: turn.runId,
      turnId: turn.id,
      currentApp: turnDeviceSnapshot.currentApp,
      deviceState: turnDeviceSnapshot.deviceState,
    },
    { now },
  )
  addThreadEvent(
    thread,
    {
      type: 'assistant_action',
      taskId: turn.taskId,
      runId: turn.runId,
      turnId: turn.id,
      actionPreview: input.preview,
    },
    { now },
  )
  return turn
}

/**
 * Records what a turn's action did to the following screen. Kept separate from
 * `recordThreadTurnExecution` because the answer only exists one step later: the
 * next dump is what shows whether the tap landed.
 */
export function recordThreadTurnEffect(
  thread: AgentThread,
  turnId: string,
  effect: ActionEffect,
) {
  const turn = thread.turns.find((candidate) => candidate.id === turnId)
  if (turn) {
    turn.actionEffect = effect
  }
}

export function recordThreadTurnExecution(
  thread: AgentThread,
  turnId: string,
  input: {
    executionResult?: string
    toolName?: string
    memoryEnabled?: boolean
    success?: boolean
    status?: AgentTurnStatus
    timing?: AgentTurnTiming
    failureClass?: FailureClass
    safetyDecision?: ActionSafetyDecision
    takeoverKind?: TakeOverKind
    reviewKind?: ReviewKind
    review?: AnswerReview
    progress?: TaskProgressItem[]
    deviceCommands?: string[][]
    now?: number
  } = {},
) {
  const turn = thread.turns.find((candidate) => candidate.id === turnId)
  if (!turn) {
    throw new Error(`Unknown turn "${turnId}".`)
  }

  const now = input.now ?? Date.now()
  turn.executionResult = input.executionResult
  if (input.toolName) {
    turn.toolName = input.toolName
  }
  turn.success = input.success
  if (input.timing) {
    turn.timing = input.timing
  }
  if (input.failureClass) {
    turn.failureClass = input.failureClass
  }
  if (input.safetyDecision) {
    turn.safetyDecision = input.safetyDecision
  }
  if (input.takeoverKind) {
    turn.takeoverKind = input.takeoverKind
  }
  if (input.reviewKind) {
    turn.reviewKind = input.reviewKind
  }
  if (input.review) {
    turn.review = cloneValue(input.review)
  }
  if (input.progress) {
    turn.progress = cloneValue(input.progress)
  }
  if (input.deviceCommands && input.deviceCommands.length > 0) {
    turn.deviceCommands = input.deviceCommands
  }
  turn.completedAt = now
  turn.status =
    input.status ??
    (turn.action.action === 'done' && input.success !== false
      ? 'done'
      : input.success === false
          ? 'failed'
          : input.success === true
            ? 'executed'
            : turn.action.action === 'take_over'
              ? 'awaiting_takeover'
              : 'executed')

  if (turn.status === 'awaiting_review' && !input.executionResult) {
    delete turn.success
    touchThread(thread, now)
    return turn
  }
  // A delayed completion can update its own step but never a later task's working state.
  if (turn.taskId !== thread.taskId || (thread.currentRunId && turn.runId !== thread.currentRunId)) {
    touchThread(thread, now)
    return turn
  }
  thread.lastActionPreview = turn.preview
  thread.lastExecutionResult = input.executionResult
  if (
    input.memoryEnabled &&
    turn.action.action === 'note' &&
    input.success !== false &&
    turn.action.message.trim()
  ) {
    rememberThreadInformation(thread, turn.action.message, { now })
  }
  thread.history.push({
    step: turn.index,
    currentApp: turn.deviceSnapshot.currentApp,
    actionPreview: turn.preview,
    executionResult: input.executionResult,
  })

  if (input.success !== undefined) {
    thread.actionOutcomes.push(input.success)
    if (!input.success && input.executionResult) {
      thread.errorDescriptions.push(input.executionResult)
    }
  }

  if (turn.action.action === 'done' && turn.status === 'done') {
    thread.finished = true
    thread.success = true
    thread.status = 'done'
    syncThreadRunStatus(thread, 'done', now)
    thread.progressSummary = turn.action.summary ?? turn.action.reason ?? 'Task completed.'
    if (thread.progressSummary) {
      recordThreadAssistantMessage(thread, thread.progressSummary, {
        now,
        taskId: turn.taskId,
        runId: turn.runId,
      })
    }
  }

  if (input.executionResult) {
    thread.messages.push(createConversationMessage('observation', input.executionResult, turn.taskId, turn.runId))
    addThreadEvent(
      thread,
      {
        type: 'action_execution',
        taskId: turn.taskId,
        runId: turn.runId,
        turnId: turn.id,
        toolName: input.toolName,
        actionPreview: turn.preview,
        executionResult: input.executionResult,
        success: input.success,
      },
      { now },
    )
  }

  touchThread(thread, now)
  return turn
}

export function rememberThreadInformation(
  thread: AgentThread,
  information: string,
  options: { now?: number } = {},
) {
  const content = information.trim()
  if (!content) {
    return null
  }

  const retained = truncateRetainedText(content, THREAD_MEMORY_ITEM_MAX_LENGTH)
  thread.memory = [
    ...thread.memory.filter((item) => item.trim() && item.trim() !== retained),
    retained,
  ].slice(-MAX_THREAD_MEMORY_ITEMS)
  touchThread(thread, options.now)
  return retained
}

export function appendThreadContextSummary(
  thread: AgentThread,
  summary: string,
  options: { maxLength?: number; now?: number } = {},
) {
  const content = summary.trim()
  if (!content) {
    return thread.contextSummary
  }

  thread.contextSummary = truncateRetainedTailText(
    [thread.contextSummary, content].filter(Boolean).join('\n'),
    options.maxLength ?? 16000,
  )
  touchThread(thread, options.now)
  return thread.contextSummary
}

export function recordThreadAssistantMessage(
  thread: AgentThread,
  message: string,
  options: { now?: number; taskId?: string; runId?: string } = {},
) {
  const content = message.trim()
  if (!content) {
    throw new Error('Cannot add an empty assistant message.')
  }

  const now = options.now ?? Date.now()
  const taskId = options.taskId ?? thread.taskId
  const entry = createConversationMessage('assistant', content, taskId, options.runId ?? thread.currentRunId)
  thread.messages.push(entry)
  addThreadEvent(
    thread,
    {
      type: 'assistant_message',
      taskId,
      runId: options.runId,
      messageId: entry.id,
      message: content,
    },
    { now },
  )
  return entry
}

export function recordThreadFinalResponse(
  thread: AgentThread,
  message: string,
  options: { now?: number; taskId?: string; runId?: string } = {},
) {
  const content = message.trim()
  if (!content) {
    throw new Error('Cannot add an empty final response.')
  }

  const taskId = options.taskId ?? thread.taskId
  const runId = options.runId ?? thread.currentRunId
  const lastMessage = thread.messages.findLast((candidate) =>
    candidate.taskId === taskId && candidate.runId === runId,
  )
  if (
    lastMessage?.role === 'assistant' &&
    (!thread.progressSummary || lastMessage.content === thread.progressSummary)
  ) {
    lastMessage.content = content
    const event = thread.events.findLast(
      (candidate) =>
        candidate.type === 'assistant_message' && candidate.messageId === lastMessage.id &&
        (!runId || candidate.runId === runId),
    )
    if (event?.type === 'assistant_message') {
      event.message = content
    }
    touchThread(thread, options.now)
    return lastMessage
  }

  return recordThreadAssistantMessage(thread, content, options)
}

export function recordThreadStatus(
  thread: AgentThread,
  status: AgentThreadStatus,
  message?: string,
  options: { now?: number; failureClass?: FailureClass; reviewKind?: ReviewKind } = {},
) {
  if ((status === 'stopped' || status === 'error' || status === 'awaiting_review') &&
      hasUnconfirmedWrite(thread)) {
    options = { ...options, failureClass: 'device_write_unknown' }
  }
  const latestStatusEvent = [...thread.events]
    .reverse()
    .find((event) => event.type === 'status_change')
  if (
    thread.status === status &&
    latestStatusEvent?.type === 'status_change' &&
    latestStatusEvent.status === status &&
    latestStatusEvent.taskId === thread.taskId &&
    latestStatusEvent.runId === thread.currentRunId &&
    latestStatusEvent.message === message &&
    latestStatusEvent.failureClass === options.failureClass &&
    latestStatusEvent.reviewKind === options.reviewKind
  ) {
    touchThread(thread, options.now)
    return latestStatusEvent
  }

  return addThreadEvent(
    thread,
    {
      type: 'status_change',
      status,
      ...(message ? { message } : {}),
      ...(options.failureClass ? { failureClass: options.failureClass } : {}),
      ...(options.reviewKind ? { reviewKind: options.reviewKind } : {}),
    },
    options,
  )
}

export function hasUnconfirmedWrite(thread: AgentThread) {
  const runId = thread.currentRunId
  if (runId && thread.runs?.some((run) => run.runId === runId && run.pendingWrite)) return true
  // Earlier versions could persist a failed turn before the terminal status.
  // Keep its original transport error in the log while blocking a second write.
  return thread.turns.some((turn) => turn.runId === runId && turn.taskId === thread.taskId &&
    (turn.failureClass === 'device_write_unknown' || (turn.status === 'failed' && !turn.safetyDecision &&
      isDeviceWriteOutcomeUnknown({
        toolName: turn.toolName ?? turn.executionAction.action,
        success: turn.success === true,
        failureKind: turn.failureClass,
      }))))
}

function syncThreadRunStatus(thread: AgentThread, status: AgentThreadStatus, now = Date.now()) {
  const run = thread.runs?.find((candidate) => candidate.runId === thread.currentRunId)
  if (!run) return
  run.status = status
  if (status === 'running') delete run.endedAt
  else run.endedAt = now
}

export function recoverInterruptedThread(
  thread: AgentThread,
  message = 'Previous run was interrupted before it finished.',
  options: { now?: number } = {},
) {
  if (thread.status !== 'running') {
    return false
  }

  for (const turn of thread.turns) {
    if (turn.status === 'planned' && turn.taskId === thread.taskId &&
        (!thread.currentRunId || turn.runId === thread.currentRunId)) {
      turn.status = 'awaiting_review'
    }
  }
  const interrupted = new Set<string>()
  for (const entry of thread.messages) {
    if (entry.supplement?.status === 'received') {
      entry.supplement = { status: 'unapplied' }
      interrupted.add(entry.id)
    }
  }
  thread.pendingUserMessages = thread.pendingUserMessages.filter((entry) => !interrupted.has(entry.id))
  recordThreadStatus(thread, 'stopped', message, options)
  return true
}

export function addThreadEvent(
  thread: AgentThread,
  event: AgentThreadEventInput,
  options: { now?: number } = {},
) {
  const now = options.now ?? Date.now()
  const entry = {
    ...event,
    taskId: event.taskId ?? thread.taskId,
    runId: event.runId ?? thread.currentRunId,
    id: createId('event'),
    createdAt: now,
  } as AgentThreadEvent
  thread.events.push(entry)
  if (entry.type === 'status_change') {
    thread.status = entry.status
    syncThreadRunStatus(thread, entry.status, now)
  }
  touchThread(thread, now)
  return entry
}

export function recordThreadScreenshot(
  thread: AgentThread,
  input: {
    step: number
    currentApp: string
    deviceState: DeviceState
    screenshot: DeviceScreenshot
    title?: string
    taskId?: string
    runId?: string
    now?: number
  },
) {
  const now = input.now ?? Date.now()
  const step = Math.max(1, Math.round(input.step))
  const id = screenshotReferenceIdForStep(step)
  const taskId = input.taskId ?? thread.taskId
  const runId = input.runId ?? thread.currentRunId
  const entry: AgentScreenshotReference = {
    id,
    ...(taskId ? { taskId } : {}),
    ...(runId ? { runId } : {}),
    step,
    title: input.title ?? `Step #${step}`,
    currentApp: input.currentApp,
    deviceState: cloneValue(input.deviceState),
    screenshot: compactScreenshotForMemory(input.screenshot),
    createdAt: now,
  }
  const references = thread.screenshotReferences ?? []
  thread.screenshotReferences = [
    ...references.filter((reference) => reference.taskId !== taskId ||
      reference.runId !== runId || (reference.id !== id && reference.step !== step)),
    entry,
  ].slice(-MAX_THREAD_SCREENSHOT_REFERENCES)
  touchThread(thread, now)
  return entry
}

export function recallThreadScreenshot(
  thread: AgentThread,
  action: Extract<AgentAction, { action: 'view_screenshot' }>,
  options: { now?: number } = {},
) {
  const references = taskScreenshotReferences(thread)
  const reference = resolveScreenshotReference(references, action)
  if (!reference) {
    const available = references.map((item) => item.id).slice(-8).join(', ')
    throw new Error(
      available
        ? `Screenshot ${formatRequestedScreenshotReference(action)} was not found. Available: ${available}.`
        : 'No recalled screenshots are available yet.',
    )
  }

  const now = options.now ?? Date.now()
  const recalled: AgentRecalledScreenshot = {
    ...reference,
    deviceState: cloneValue(reference.deviceState),
    screenshot: compactScreenshotForMemory(reference.screenshot),
    recalledAt: now,
  }
  thread.activeScreenshotRecall = recalled
  touchThread(thread, now)

  const screen = recalled.screenshot.modelScreen ?? recalled.screenshot.screen
  return [
    `Recalled screenshot ${recalled.id} from step #${recalled.step}.`,
    `App: ${recalled.currentApp || recalled.deviceState.app || UNKNOWN_APP_NAME}.`,
    `Image size: ${screen.width}x${screen.height}.`,
    'It will be attached to the next model request for visual inspection.',
  ].join('\n')
}

export function clearThreadActiveScreenshotRecall(
  thread: AgentThread,
  options: { now?: number } = {},
) {
  if (!thread.activeScreenshotRecall) {
    return null
  }

  const recalled = thread.activeScreenshotRecall
  delete thread.activeScreenshotRecall
  touchThread(thread, options.now)
  return recalled
}

export function updateThreadDeviceSnapshot(
  thread: AgentThread,
  snapshot: AgentDeviceSnapshot,
) {
  const retainedSnapshot = compactDeviceSnapshot(snapshot)
  thread.currentApp = retainedSnapshot.currentApp
  thread.deviceState = retainedSnapshot.deviceState
  thread.deviceSnapshot = retainedSnapshot
  if (retainedSnapshot.screenshot) {
    thread.lastScreenshot = retainedSnapshot.screenshot
  }
  addUnique(thread.visitedPackages, retainedSnapshot.deviceState.packageName)
  addUnique(thread.visitedActivities, retainedSnapshot.deviceState.activity)
}

export function createConversationMessage(
  role: AgentConversationMessage['role'],
  content: string,
  taskId?: string,
  runId?: string,
): AgentThread['messages'][number] {
  return {
    id: createId('message'),
    role,
    content,
    ...(taskId ? { taskId } : {}),
    ...(runId ? { runId } : {}),
  }
}

function touchThread(thread: AgentThread, now = Date.now()) {
  thread.updatedAt = now
}

function addUnique(values: string[], value: string | undefined) {
  if (value && !values.includes(value)) {
    values.push(value)
  }
}

function compactDeviceSnapshot(snapshot: AgentDeviceSnapshot): AgentDeviceSnapshot {
  return snapshot.screenshot
    ? {
        ...snapshot,
        screenshot: compactScreenshotForMemory(snapshot.screenshot),
      }
    : snapshot
}

function omitSnapshotScreenshot(snapshot: AgentDeviceSnapshot): AgentDeviceSnapshot {
  return {
    currentApp: snapshot.currentApp,
    deviceState: snapshot.deviceState,
  }
}

function resolveScreenshotReference(
  references: readonly AgentScreenshotReference[],
  action: Extract<AgentAction, { action: 'view_screenshot' }>,
) {
  if (action.step !== undefined) {
    return [...references].reverse().find((reference) => reference.step === action.step)
  }

  const ref = action.ref?.trim()
  if (!ref) {
    return undefined
  }
  const normalizedRef = normalizeScreenshotReference(ref)
  const numericStep = parseScreenshotStepReference(ref)

  return [...references]
    .reverse()
    .find(
      (reference) =>
        normalizeScreenshotReference(reference.id) === normalizedRef ||
        normalizeScreenshotReference(reference.title) === normalizedRef ||
        (numericStep !== null && reference.step === numericStep),
    )
}

function screenshotReferenceIdForStep(step: number) {
  return `step-${step}`
}

function parseScreenshotStepReference(ref: string) {
  const match = ref.trim().match(/(?:^|[#\s_-])(\d+)(?:$|\D)/)
  return match ? Number(match[1]) : null
}

function normalizeScreenshotReference(ref: string) {
  return ref.trim().toLowerCase().replace(/[\s_#]+/g, '-')
}

function formatRequestedScreenshotReference(
  action: Extract<AgentAction, { action: 'view_screenshot' }>,
) {
  return action.ref ?? (action.step === undefined ? '' : `step-${action.step}`)
}

function cloneValue<Value>(value: Value): Value {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as Value)
}

function createId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

// Check the fields read by the transcript and device preview before a record
// can replace an existing conversation. Older exports can omit entire lists.
function hasDisplayableAction(action: AgentAction) {
  if (typeof action?.action !== 'string' || (action.reason != null && typeof action.reason !== 'string')) {
    return false
  }
  switch (action.action) {
    case 'input_text':
    case 'set_clipboard':
      return typeof action.text === 'string'
    case 'take_over':
    case 'interact':
    case 'note':
      return typeof action.message === 'string'
    case 'call_api':
      return typeof action.instruction === 'string'
    case 'open_url':
      return typeof action.url === 'string'
    case 'done':
      return action.summary == null || typeof action.summary === 'string'
    case 'sequence':
      return Array.isArray(action.actions) && action.actions.every((item) => typeof item?.action === 'string')
    case 'repeat':
      return typeof action.actionToRepeat?.action === 'string'
    default:
      return true
  }
}

function hasSource(source: EvidenceSource) {
  return Number.isSafeInteger(source?.step) && source.step > 0 &&
    (source.kind === 'screen' || source.kind === 'app') &&
    (source.app === undefined || typeof source.app === 'string')
}

function hasRunMetadata(run: ThreadRunRecord) {
  return typeof run?.runId === 'string' && run.runId !== '' &&
    (run.taskId === undefined || typeof run.taskId === 'string') && typeof run.task === 'string' &&
    Number.isFinite(run.startedAt) && (run.endedAt === undefined || Number.isFinite(run.endedAt)) &&
    (run.pendingWrite === undefined || typeof run.pendingWrite === 'boolean') &&
    typeof run.legacy === 'boolean' && (run.status === undefined || isThreadStatus(run.status)) &&
    (run.model === undefined || (typeof run.model?.model === 'string' &&
      (run.model.provider === undefined || typeof run.model.provider === 'string') &&
      isActionProtocol(run.model.actionProtocol)))
}

function isThreadStatus(status: string) {
  return ['idle', 'running', 'paused', 'awaiting_review', 'awaiting_takeover', 'done', 'stopped', 'error'].includes(status)
}

function hasDisplayableTurn(turn: AgentTurn) {
  return typeof turn?.id === 'string' && Number.isFinite(turn.index) &&
    (turn.runId === undefined || typeof turn.runId === 'string') &&
    (turn.taskId === undefined || typeof turn.taskId === 'string') &&
    (turn.task === undefined || typeof turn.task === 'string') &&
    (turn.latestUserMessage === undefined || typeof turn.latestUserMessage === 'string') &&
    (turn.progress === undefined || (Array.isArray(turn.progress) && turn.progress.every((item) =>
      typeof item?.id === 'string' && typeof item.label === 'string' &&
      (item.source === undefined || hasSource(item.source))))) &&
    (turn.review === undefined || (typeof turn.review?.verified === 'boolean' &&
      Array.isArray(turn.review.sources) && turn.review.sources.every(hasSource) &&
      typeof turn.review.grounding?.ok === 'boolean' && Number.isFinite(turn.review.grounding.checkedValues) &&
      Array.isArray(turn.review.grounding.violations))) &&
    typeof turn.preview === 'string' && typeof turn.modelOutput === 'string' &&
    (turn.executionResult === undefined || typeof turn.executionResult === 'string') &&
    typeof turn.deviceSnapshot?.currentApp === 'string' &&
    typeof turn.deviceSnapshot.deviceState?.app === 'string' && Number.isFinite(turn.timing?.totalMs) &&
    hasDisplayableAction(turn.action) && hasDisplayableAction(turn.executionAction)
}

function hasDisplayableEvent(event: AgentThreadEvent) {
  if (typeof event?.type !== 'string') {
    return false
  }
  if (event.type === 'user_message' || event.type === 'assistant_message') {
    return typeof event.messageId === 'string' && typeof event.message === 'string'
  }
  if (event.type === 'status_change') {
    return isThreadStatus(event.status) && (event.message === undefined || typeof event.message === 'string')
  }
  return true
}

function hasScreenshotData(screenshot?: DeviceScreenshot) {
  return typeof screenshot?.dataUrl === 'string' &&
    Number.isFinite(screenshot.screen?.width) && Number.isFinite(screenshot.screen?.height)
}

export function isAgentThread(value: unknown): value is AgentThread {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }

  const candidate = value as Partial<AgentThread>
  const { events, lastScreenshot, deviceSnapshot, screenshotReferences, activeScreenshotRecall } = candidate
  return (
    typeof candidate.id === 'string' &&
    candidate.id.trim() !== '' &&
    typeof candidate.status === 'string' && isThreadStatus(candidate.status) &&
    (candidate.currentRunId === undefined || typeof candidate.currentRunId === 'string') &&
    (candidate.taskId === undefined || typeof candidate.taskId === 'string') &&
    (candidate.taskEvidence === undefined || (Array.isArray(candidate.taskEvidence) &&
      candidate.taskEvidence.every((entry) => typeof entry?.id === 'number' &&
        typeof entry.kind === 'string' && typeof entry.text === 'string' && Number.isFinite(entry.step)))) &&
    (candidate.runs === undefined || (Array.isArray(candidate.runs) && candidate.runs.every(hasRunMetadata))) &&
    (candidate.currentApp === undefined || typeof candidate.currentApp === 'string') &&
    Array.isArray(candidate.turns) && candidate.turns.every(hasDisplayableTurn) &&
    (events == null || (Array.isArray(events) && events.every(hasDisplayableEvent))) &&
    (lastScreenshot == null || hasScreenshotData(lastScreenshot)) &&
    (deviceSnapshot?.screenshot == null || hasScreenshotData(deviceSnapshot.screenshot)) &&
    (activeScreenshotRecall == null || hasScreenshotData(activeScreenshotRecall.screenshot)) &&
    (screenshotReferences == null || (Array.isArray(screenshotReferences) &&
      screenshotReferences.every((ref) => hasScreenshotData(ref?.screenshot)))) &&
    Array.isArray(candidate.messages) &&
    candidate.messages.every((message) =>
      typeof message?.id === 'string' &&
      typeof message.content === 'string' &&
      (message.taskId === undefined || typeof message.taskId === 'string') &&
      (message.runId === undefined || typeof message.runId === 'string') &&
      (message.supplement === undefined || (['received', 'applied', 'unapplied'].includes(message.supplement?.status) &&
        (message.supplement.step === undefined || Number.isSafeInteger(message.supplement.step)))) &&
      ['assistant', 'user', 'observation'].includes(message.role),
    ) &&
    Number.isFinite(candidate.createdAt) &&
    Number.isFinite(candidate.updatedAt)
  )
}

/** Restore defaults shared by older exports and IndexedDB records. */
export function completeLegacyThread(thread: AgentThread): AgentThread {
  const defaults = createAgentThread('', { id: thread.id, now: thread.createdAt })
  const completed = { ...defaults, ...thread }
  for (const key of [
    'actionOutcomes', 'errorDescriptions', 'events', 'history', 'memory', 'messages',
    'pendingUserMessages', 'screenshotReferences', 'turns', 'visitedActivities', 'visitedPackages',
  ] as const) {
    if (!Array.isArray(completed[key])) {
      completed[key] = []
    }
  }
  if (typeof thread.task !== 'string') {
    const first = completed.messages.find((message) => message?.role === 'user')
    completed.task = typeof first?.content === 'string' ? first.content.trim() : ''
  }
  if (typeof thread.title !== 'string' || !thread.title.trim()) {
    completed.title = completed.task.trim() || DEFAULT_THREAD_TITLE
  }
  if (typeof completed.deviceState?.app !== 'string') {
    completed.deviceState = createUnknownDeviceState()
  }
  // Preserve older records without guessing task boundaries. Untagged records
  // are available only while the thread itself also has no task ID.
  completed.taskId = thread.taskId ?? completed.messages.at(-1)?.taskId
  if (!Array.isArray(completed.taskEvidence)) completed.taskEvidence = []
  if (!Array.isArray(completed.runs)) completed.runs = []
  if (completed.activeScreenshotRecall?.taskId !== completed.taskId) {
    delete completed.activeScreenshotRecall
  }
  const binding = completed.deviceBinding
  if (!binding || binding.taskId !== completed.taskId || typeof binding.key !== 'string' ||
      !/^(?:sha256:[a-f0-9]{64}|connection:[a-f0-9-]{36})$/.test(binding.key)) {
    delete completed.deviceBinding
  }
  return completed
}

/** USB assignments are local to this browser and never travel in a backup. */
export function withoutDeviceBinding(thread: AgentThread): AgentThread {
  const copy = { ...thread }
  delete copy.deviceBinding
  return copy
}

function toImportedThreads(candidates: unknown[]): AgentThread[] {
  return candidates.filter(isAgentThread).map(thread => withoutDeviceBinding(completeLegacyThread(thread)))
}

export function parseChatHistoryImport(value: unknown): AgentThread[] {
  if (typeof value !== 'object' || value === null) {
    return []
  }

  if (Array.isArray(value)) {
    return toImportedThreads(value)
  }

  const candidate = value as Record<string, unknown>
  if (candidate.type === 'webdroid-agent-chat-history' && candidate.data != null) {
    const data = candidate.data as Record<string, unknown>
    if (Array.isArray(data.threads)) {
      return toImportedThreads(data.threads)
    }
  }

  return []
}
