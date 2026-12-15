import type {
  DeviceBackend,
  DeviceScreenshot,
  DeviceState,
  ExecuteActionOptions,
  InstalledApp,
} from '../adapters/deviceTypes'
import { buildActionPreview } from './actionPreview'
import type { SafetyStrictness } from './actionRisk'
import { ActionValidationError, type AgentAction, type TakeOverKind } from './actionTypes'
import { parseModelAction } from './actionParser'
import { createDefaultAppCards, resolveAppCard, type AppCardMap } from './appCards'
import type { ActionProtocol } from './actionProtocol'
import {
  coordinateModeForActionProtocol,
  retryCoordinateInstructionForActionProtocol,
} from './coordinateSystems'
import {
  customToolDescriptors,
  secretDescriptors,
  type CustomToolDefinition,
  type SecretRecord,
} from './agentResources'
import { createUnknownDeviceState } from './deviceState'
import type {
  AgentConversationMessage,
  CompletionRequest,
  ModelConfig,
  ModelTokenUsage,
  OpenAiClient,
  PromptScreenshotAttachment,
} from './openAiTypes'
import { OpenAiClientError } from './openAiErrors'
import { compactScreenshotForMemory, mapActionCoordinates, modelScreenshotView } from './screenshot'
import { buildAgentPromptContext, compactThreadContext } from './contextBuilder'
import { truncateRetainedText } from './textRetention'
import {
  clearThreadActiveScreenshotRecall,
  createAgentThread,
  createConversationMessage,
  rememberThreadInformation,
  recordThreadScreenshot,
  recordThreadTurnEffect,
  recordThreadFinalResponse,
  recordThreadStatus,
  recordThreadTurnExecution,
  startThreadTurn,
  updateThreadDeviceSnapshot,
  type AgentRecalledScreenshot,
  type AgentThread,
  type QueuedUserMessage,
  type ReviewKind,
} from './agentThread'
import { beginThreadRun, taskMessages, taskTurns, threadWriteCheckpoint } from './taskRuns'
import {
  createDefaultActionToolRegistry,
  type ActionToolSignature,
  type ActionToolResult,
  type ActionToolRegistry,
} from './toolRegistry'
import { isAbortError, throwIfAborted, withAbort } from './abortSignal'
import {
  classifyThrownFailure,
  isAutoRecoverableExecutionFailure,
  isDeviceWriteOutcomeUnknown,
  type FailureClass,
} from './failureTaxonomy'
import type { ActionSafetyDecision } from './actionSafetyPolicy'
import { classifyActionEffect, type ActionEffect } from './actionEffect'
import { ElementRefStabilizer } from './elementRefs'
import { findLimitNotice } from './limitNotice'
import {
  classifyScreen,
  screenFactsFrom,
  screenTexts,
  treeSignature,
  type ScreenCheck,
} from './screenDiagnosis'
import { looksBlankScreenshot } from './screenshotBlank'
import { EvidenceLedger } from './evidenceLedger'
import type { GroundingResult } from './grounding'
import type { DeviceScreenTree } from '../adapters/deviceTypes'
import { reviewAnswer, type AnswerReview } from './answerReview'
import { LoopGuard } from './loopGuard'
import { canUseTreeOnly } from './treeQuality'
import { formatTaskProgress, updateTaskProgress, type TaskProgressItem } from './taskProgress'

const MAX_AUTO_RECOVERABLE_EXECUTION_FAILURES = 2
const RUN_RESULT_MODEL_OUTPUT_MAX_LENGTH = 4000
const INVALID_MODEL_ACTION_PREVIEW = 'invalid action'
const INVALID_MODEL_ACTION_MESSAGE = 'Model returned an invalid action.'

export type AgentTiming = {
  captureMs: number
  currentAppMs: number
  executionMs?: number
  modelMs: number
  parseMs: number
  totalMs: number
}

export type AgentStep = {
  index: number
  runId?: string
  turnId?: string
  promptContext?: string
  screenshot: DeviceScreenshot
  currentApp: string
  deviceState: DeviceState
  modelOutput: string
  action: AgentAction
  executionAction: AgentAction
  preview: string
  timing: AgentTiming
  usage?: ModelTokenUsage
  toolName?: string
  executionResult?: string
  failureClass?: FailureClass
  safetyDecision?: ActionSafetyDecision
  takeoverKind?: TakeOverKind
  reviewKind?: ReviewKind
  deviceCommands?: string[][]
  /** What the previous step's action did to this screen, when it could be judged. */
  actionEffect?: ActionEffect
  /** Why this screen is not workable, when it is not. */
  screenCheck?: ScreenCheck
  /** A quota notice that appeared on this screen after the previous action. */
  limitNotice?: string
  /** The dump the model was shown; kept for the next step's comparison, never persisted. */
  screenTree?: DeviceScreenTree
  /** In-memory only. Index -> stable ref from the exact tree displayed to the model. */
  screenRefs?: ReadonlyMap<number, string>
  elementRefs?: ElementRefStabilizer
  progress?: TaskProgressItem[]
}

export type AgentDeviceSnapshot = {
  index: number
  screenshot: DeviceScreenshot
  currentApp: string
  deviceState: DeviceState
}

export type RunAgentStepInput = {
  device: DeviceBackend
  client: OpenAiClient
  modelConfig: ModelConfig
  actionProtocol?: ActionProtocol
  task: string
  loopWarning?: string
  progress?: readonly TaskProgressItem[]
  onMessagesApplied?: (ids: readonly string[], step: number) => void
  unrestrictedMode?: boolean
  session?: AgentSession
  appCards?: AppCardMap
  customTools?: readonly CustomToolDefinition[]
  secrets?: readonly SecretRecord[]
  memoryEnabled?: boolean
  memoryItems?: readonly string[]
  actionTools?: Record<string, ActionToolSignature>
  index?: number
  runId?: string
  onSnapshot?: (snapshot: AgentDeviceSnapshot) => void | Promise<void>
  signal?: AbortSignal
  /** Stable element refs for this run, so refs survive re-dumps. */
  elementRefs?: ElementRefStabilizer
  /** How the last few screens behaved: repeated identical dumps, blank captures. */
  observation?: { unchangedRuns: number; blackFrames: number }
  /** Matched skill recipes, already formatted for the prompt. */
  skillPrompt?: string
  /** The step whose action led to this screen. */
  previousStep?: {
    action: string
    app?: string
    packageName?: string
    screenTree?: DeviceScreenTree
  }
}

export type AgentRunStatus =
  | 'awaiting_review'
  | 'awaiting_takeover'
  | 'done'
  | 'loop_guard'
  | 'max_steps'
  | 'paused'
  | 'stopped'

export type AgentRunResult = {
  status: AgentRunStatus
  steps: AgentStep[]
  /** The run can require manual verification while its step retains the transport error. */
  failureClass?: FailureClass
  reason?: string
  finalResponse?: string
  reviewKind?: ReviewKind
  takeoverKind?: TakeOverKind
  /** Code-checked grounding of the final answer against what was actually read. */
  grounding?: GroundingResult
  review?: AnswerReview
}

export type AgentRunnerInput = {
  modelConfig: ModelConfig
  actionProtocol?: ActionProtocol
  task: string
  /** Stable identity allocated when this task run starts. */
  runId?: string
  autoExecute: boolean
  maxSteps: number
  session?: AgentSession
  appCards?: AppCardMap
  customTools?: readonly CustomToolDefinition[]
  secrets?: readonly SecretRecord[]
  memoryEnabled?: boolean
  memoryItems?: readonly string[]
  onMemoryItem?: (information: string) => void
  signal?: AbortSignal
  onSnapshot?: (snapshot: AgentDeviceSnapshot) => void | Promise<void>
  onMessagesApplied?: (ids: readonly string[], step: number) => void
  onStep?: (step: AgentStep) => void | Promise<void>
  onBeforeDeviceWrite?: () => void | Promise<void>
  onExecuted?: (step: AgentStep, result: string, success: boolean) => void | Promise<void>
  onIrreversibleBlocked?: (action: AgentAction, message: string) => void
  onFinalResponse?: (response: string) => void | Promise<void>
  confirmSensitiveAction?: ExecuteActionOptions['confirmSensitiveAction']
  unrestrictedMode?: boolean
  /** User-facing safety strictness; omitted means the documented default. */
  safetyStrictness?: SafetyStrictness
  /** Cooperative pause between steps; the current step is allowed to finish. */
  shouldPause?: () => boolean
  /** Matched skill recipes, already formatted for the prompt. */
  skillPrompt?: string
}

export type CreateAgentRunnerInput = {
  device: DeviceBackend
  client: OpenAiClient
  toolRegistry?: ActionToolRegistry
}

export type AgentSession = AgentThread

export type RecordAgentStepOptions = {
  status?: 'awaiting_review' | 'executed' | 'done'
  review?: AnswerReview
  progress?: TaskProgressItem[]
  memoryEnabled?: boolean
  onMemoryItem?: (information: string) => void
}

class InvalidModelActionError extends Error {
  step: AgentStep

  constructor(message: string, step: AgentStep) {
    super(message)
    this.name = 'InvalidModelActionError'
    this.step = step
  }
}

export function createAgentSession(task: string): AgentSession {
  return createAgentThread(task)
}

export { recordThreadUserMessage as addUserMessage, queueThreadUserMessage as queueUserMessage } from './agentThread'

export function nextAgentStepIndex(session: AgentSession) {
  const latestHistoryStep = Math.max(0, ...session.history.map((item) => item.step))
  const latestTurnStep = Math.max(0, ...session.turns.map((turn) => turn.index))
  return Math.max(session.stepNumber, latestHistoryStep, latestTurnStep) + 1
}

export function recordAgentStep(
  session: AgentSession,
  step: AgentStep,
  executionResult?: string,
  success?: boolean,
  options: RecordAgentStepOptions = {},
) {
  // A loop-guard reason describes a step that never ran. It is not evidence
  // of a successful execution and must not affect outcomes or memory.
  const awaitingReview = options.status === 'awaiting_review'
  const memoryEnabled = !awaitingReview && options.memoryEnabled
  if (executionResult !== undefined && !awaitingReview) {
    success ??= true
  }
  step.executionResult = executionResult
  session.stepNumber = Math.max(session.stepNumber, step.index)
  updateSessionDeviceSnapshot(session, {
    currentApp: step.currentApp,
    deviceState: step.deviceState,
    screenshot: step.screenshot,
  })

  if (step.turnId && session.turns.some((turn) => turn.id === step.turnId)) {
    const turn = recordThreadTurnExecution(session, step.turnId, {
      executionResult,
      toolName: step.toolName,
      status: options.status,
      ...(options.review ? { review: options.review } : {}),
      ...(options.progress ? { progress: options.progress } : {}),
      memoryEnabled,
      timing: step.timing,
      success,
      ...(step.failureClass ? { failureClass: step.failureClass } : {}),
      ...(step.safetyDecision ? { safetyDecision: step.safetyDecision } : {}),
      ...(step.takeoverKind ? { takeoverKind: step.takeoverKind } : {}),
      ...(step.reviewKind ? { reviewKind: step.reviewKind } : {}),
      ...(step.deviceCommands ? { deviceCommands: step.deviceCommands } : {}),
    })
    if (memoryEnabled && turn.action.action === 'note' && success !== false) {
      const message = turn.action.message.trim()
      if (message) {
        options.onMemoryItem?.(message)
      }
    }
    compactThreadContext(session)
    return
  }

  session.lastActionPreview = step.preview
  session.lastExecutionResult = executionResult
  if (
    memoryEnabled &&
    step.action.action === 'note' &&
    success !== false &&
    step.action.message.trim()
  ) {
    const retained = rememberThreadInformation(session, step.action.message)
    if (retained) {
      options.onMemoryItem?.(retained)
    }
  }
  if (step.action.action === 'done') {
    if (!awaitingReview) {
      session.finished = true
      session.success = true
      session.progressSummary = step.action.summary ?? step.action.reason ?? 'Task completed.'
    }
  }
  session.history.push({
    step: step.index,
    currentApp: step.currentApp,
    actionPreview: step.preview,
    executionResult,
  })
  if (success !== undefined) {
    session.actionOutcomes.push(success)
    if (!success && executionResult) {
      session.errorDescriptions.push(executionResult)
    }
  }
  if (executionResult) {
    session.messages.push(createConversationMessage('observation', executionResult, session.taskId))
  }
  compactThreadContext(session)
}

export function recordAgentStepExecutionDuration(step: AgentStep, executionMs: number) {
  const roundedExecutionMs = Math.max(0, Math.round(executionMs))
  const previousExecutionMs = step.timing.executionMs ?? 0

  step.timing.executionMs = roundedExecutionMs
  step.timing.totalMs = Math.max(0, step.timing.totalMs - previousExecutionMs + roundedExecutionMs)
}

type FinalizeDoneInput = {
  client: OpenAiClient
  modelConfig: ModelConfig
  session: AgentSession
  signal?: AbortSignal
  task: string
  step: AgentStep
  runId?: string
  ledger?: EvidenceLedger
  steps?: AgentStep[]
  stalled?: boolean
}

/** Generate against a provisional summary. Publish only after checking ownership and evidence. */
export async function finalizePendingDoneStep({
  client, modelConfig, session, signal, task, step,
  runId = step.runId ?? session.currentRunId, ledger, steps = [], stalled,
}: FinalizeDoneInput): Promise<AgentRunResult> {
  throwIfAborted(signal)
  if (step.action.action !== 'done') throw new Error('Expected a final answer.')
  const taskId = session.taskId
  const turn = step.turnId ? session.turns.find((item) => item.id === step.turnId) : undefined
  const current = () => session.currentRunId === runId && session.taskId === taskId &&
    (!step.turnId || (turn && turn.taskId === taskId && turn.runId === runId && turn === session.turns.at(-1)))
  if (!current() || turn?.review) return { status: 'stopped', steps }
  if (session.pendingUserMessages.length) return { status: 'paused', steps }
  const fallback = step.action.summary?.trim() || step.action.reason?.trim() || 'Task completed.'
  let finalResponse = fallback
  if (client.completeFinalResponse) {
    const startedAt = now()
    try {
      const answer = await withAbort(client.completeFinalResponse({
        ...modelConfig,
        task,
        conversation: [
          ...taskMessages(session).map((message) => ({ ...message })),
          createConversationMessage('assistant', fallback, taskId, runId),
        ],
        history: session.history.map((item) => ({ ...item })),
        currentApp: step.currentApp,
        deviceState: step.deviceState,
        progressSummary: fallback,
        signal,
        onUsage: (usage) => {
          step.usage = mergeTokenUsage(step.usage, usage)
          if (turn) turn.usage = step.usage
        },
      }), signal)
      finalResponse = answer.trim() || fallback
    } catch (caught) {
      if (isAbortError(caught)) throw caught
      // If optional rewriting fails, the original answer still needs the same checks.
    } finally {
      const duration = elapsed(startedAt)
      step.timing.modelMs += duration
      step.timing.totalMs += duration
    }
  }
  throwIfAborted(signal)
  if (!current()) return { status: 'stopped', steps }
  if (session.pendingUserMessages.length) return { status: 'paused', steps }
  if (!ledger) {
    ledger = new EvidenceLedger()
    ledger.restore(session.taskEvidence)
    ledger.observe(step)
    session.taskEvidence = ledger.snapshot()
  }
  const review = reviewAnswer({ ledger, answer: finalResponse, task, steps: [...steps, step], stalled })
  const done = review.verified || review.reason === 'unchecked'
  const status = done ? 'done' : 'awaiting_review'
  step.reviewKind = done ? undefined : review.reason === 'limit' ? 'limit' : 'answer'
  recordAgentStep(session, step, undefined, undefined, { status, review, progress: step.progress })
  recordThreadFinalResponse(session, finalResponse, { taskId, runId })
  session.finished = done
  session.success = review.verified
  session.progressSummary = done ? finalResponse : ''
  if (turn) turn.success = review.verified
  const reason = done ? undefined : step.limitNotice ?? review.reason
  recordThreadStatus(session, status, done ? finalResponse : reason, { reviewKind: step.reviewKind })
  return {
    status, finalResponse, grounding: review.grounding, review,
    steps: [...steps, retainStepForRunResult(step)],
    ...(done ? {} : { reviewKind: step.reviewKind, reason }),
  }
}

function mergeTokenUsage(
  current: ModelTokenUsage | undefined,
  next: ModelTokenUsage,
): ModelTokenUsage {
  if (!current) {
    return next
  }
  return {
    inputTokens: current.inputTokens + next.inputTokens,
    outputTokens: current.outputTokens + next.outputTokens,
    totalTokens: current.totalTokens + next.totalTokens,
  }
}

export async function runAgentStep({
  device,
  client,
  modelConfig,
  actionProtocol = 'webdroid_json',
  task,
  loopWarning,
  progress,
  onMessagesApplied,
  session,
  appCards = createDefaultAppCards(),
  customTools,
  memoryEnabled = false,
  memoryItems,
  actionTools,
  index = 1,
  runId,
  onSnapshot,
  secrets,
  signal,
  unrestrictedMode,
  elementRefs = new ElementRefStabilizer(),
  observation,
  previousStep,
  skillPrompt,
}: RunAgentStepInput): Promise<AgentStep> {
  throwIfAborted(signal)
  const coordinateMode = coordinateModeForActionProtocol(actionProtocol)
  const startedAt = now()
  const captureStartedAt = now()
  const screenshot = await withAbort(device.screenshot({ coordinateMode }), signal)
  const captureMs = elapsed(captureStartedAt)
  const currentAppStartedAt = now()
  const deviceState = await getDeviceStateOrUnknown(device, signal)
  const currentApp = deviceState.app
  const currentAppMs = elapsed(currentAppStartedAt)
  const modelScreenshot = modelScreenshotView(screenshot)
  const retainedScreenshot = compactScreenshotForMemory(screenshot)
  await withAbort(
    Promise.resolve(
      onSnapshot?.({
        index,
        screenshot: retainedScreenshot,
        currentApp,
        deviceState,
      }),
    ),
    signal,
  )
  const installedApps = await getInstalledAppsOrEmpty(device, signal)
  const screenTree = await getScreenTreeOrUndefined(device, signal)
  const refs = screenTree ? elementRefs.next(screenTree) : undefined
  const screenCheck = classifyScreen(
    screenFactsFrom({
      tree: screenTree,
      unchangedRuns: observation?.unchangedRuns,
      blackFrames: observation?.blackFrames,
    }),
  )
  const actionEffect = previousStep
    ? classifyActionEffect({
        action: previousStep.action,
        before: previousStep.screenTree,
        after: screenTree,
        beforeApp: previousStep.app,
        beforePackage: previousStep.packageName,
        afterApp: currentApp,
        afterPackage: deviceState.packageName,
      })
    : null
  // A quota notice only counts when it appeared after the action, so the
  // comparison is against the screen the model acted from.
  const limitNotice = findLimitNotice(
    previousStep?.screenTree ? screenTexts(previousStep.screenTree) : null,
    screenTexts(screenTree),
  )
  throwIfAborted(signal)
  const modelStartedAt = now()
  if (session) {
    session.stepNumber = Math.max(session.stepNumber, index)
    updateSessionDeviceSnapshot(session, {
      currentApp,
      deviceState,
      screenshot: retainedScreenshot,
    })
  }
  const pendingUserMessages = session ? [...session.pendingUserMessages] : []
  const recalledScreenshot = session?.activeScreenshotRecall
  const appCard = resolveAppCard(appCards, deviceState.packageName)
  const promptCustomTools = customToolDescriptors(customTools ?? [])
  const promptSecrets = secretDescriptors(secrets ?? [])
  const conversation = session ? taskMessages(session) : undefined
  const latestMessage = conversation && latestUserMessage(conversation)
  const userMessages = conversation?.filter((message) => message.role === 'user').map((message) => message.content) ?? []
  const treeOnly = canUseTreeOnly({
    enabled: Boolean(modelConfig.preferScreenTree && refs?.size),
    tree: screenTree,
    screen: screenshot.screen,
    task,
    userMessages,
    hasRecalledScreenshots: Boolean(recalledScreenshot),
  })
  const builtContext = buildAgentPromptContext({
    thread: session,
    actionProtocol,
    task,
    latestUserMessage: latestMessage,
    pendingUserMessages: pendingUserMessages.map((message) => message.message),
    screen: modelScreenshot.screen,
    deviceScreen: screenshot.screen,
    currentApp,
    deviceState,
    screenTree,
    treeOnly,
    appCard,
    customTools: promptCustomTools,
    installedApps,
    memoryEnabled,
    memoryItems,
    actionTools,
    secrets: promptSecrets,
    recalledScreenshot,
    ...(actionEffect ? { previousActionEffect: { effect: actionEffect, action: previousStep!.action } } : {}),
    ...(screenCheck.state === 'normal' ? {} : { screenCheck }),
    ...(refs ? { refs } : {}),
    ...(skillPrompt ? { skillPrompt } : {}),
  })
  const decorateContext = (text: string) => [
    text,
    ...(progress?.length ? [formatTaskProgress(progress)] : []),
    ...(loopWarning ? [`<progress_warning>${loopWarning}</progress_warning>`] : []),
  ].join('\n')
  const promptContext = decorateContext(builtContext.text)
  const withScreenshot = builtContext.withScreenshot
  const visualContext = withScreenshot ? () => decorateContext(withScreenshot()) : undefined
  let modelUsage: ModelTokenUsage | undefined
  const completionRequest: CompletionRequest = {
    ...modelConfig,
    actionProtocol,
    task,
    conversation,
    recalledScreenshots: recalledScreenshot
      ? [toPromptScreenshotAttachment(recalledScreenshot)]
      : undefined,
    screenshotDataUrl: modelScreenshot.dataUrl,
    screen: modelScreenshot.screen,
    deviceScreen: screenshot.screen,
    currentApp,
    deviceState,
    screenTree,
    treeOnly,
    history: builtContext.history,
    appCard,
    customTools: promptCustomTools,
    installedApps,
    memoryEnabled,
    memoryItems,
    actionTools,
    secrets: promptSecrets,
    promptContext,
    unrestrictedMode,
    signal,
    onUsage: (usage) => {
      modelUsage = mergeTokenUsage(modelUsage, usage)
    },
  }
  let modelOutput = ''
  let parseMs = 0
  let modelMs = 0
  const invalid = (error: Error) => createInvalidModelActionError({
    error, index, runId, task, session, recalledScreenshot, promptContext,
    screenshot: retainedScreenshot, currentApp, deviceState, modelOutput, latestMessage,
    usage: modelUsage,
    timing: { captureMs, currentAppMs, modelMs, parseMs, totalMs: elapsed(startedAt) },
  })
  let action: AgentAction | Error
  try {
    const completion = await completeActionWithEmptyContentRetry(client, completionRequest, visualContext)
    modelOutput = completion.output
    modelMs = elapsed(modelStartedAt)
    const parseStartedAt = now()
    action = parseActionOrError(modelOutput, modelScreenshot.screen, actionProtocol)
    parseMs = elapsed(parseStartedAt)
    if (completion.treeOnly && !(action instanceof Error) && needsCoordinates(action)) {
      action = new ActionValidationError('A tree-only request requires tap_ref. Recheck the attached image before using coordinates.')
    }
    if (action instanceof Error && isRecoverableActionValidationError(action) && client.repairAction) {
      const repairStartedAt = now()
      modelOutput = await withAbort(client.repairAction({
        ...completionRequest,
        ...(visualContext ? {
          promptContext: visualContext(), treeOnly: false,
        } : {}),
        invalidOutput: modelOutput,
        validationError: action.message,
      }), signal)
      modelMs += elapsed(repairStartedAt)
      const retryParseStartedAt = now()
      action = parseActionOrError(modelOutput, modelScreenshot.screen, actionProtocol)
      parseMs += elapsed(retryParseStartedAt)
    }
  } catch (caught) {
    // Preserve receipts from a failed request without converting transport failures to retries.
    if (modelUsage && session && !isAbortError(caught)) {
      modelMs = elapsed(modelStartedAt) - parseMs
      const failed = invalid(new Error('Model request failed.')).step
      failed.failureClass = classifyThrownFailure(caught)
      recordAgentStep(session, failed, 'Model request failed.', false)
    }
    throw caught
  }
  if (action instanceof Error) {
    if (isRecoverableActionValidationError(action)) throw invalid(action)
    throw action
  }

  const executionAction = mapActionCoordinates(action, modelScreenshot.screen, screenshot.screen)
  const preview = buildActionPreview(action)
  // A generic takeover request can still be identified from the phone screen.
  // Save it on the step so the same card is available after a page reload.
  const takeoverKind = action.action === 'take_over'
    ? action.kind ?? screenCheck.takeoverKind
    : undefined
  const timing = {
    captureMs,
    currentAppMs,
    modelMs,
    parseMs,
    totalMs: elapsed(startedAt),
  }
  const turn = session
    ? startThreadTurn(session, {
        index,
        runId,
        task,
        latestUserMessage: latestMessage,
        promptContext,
        deviceSnapshot: { currentApp, deviceState, screenshot: retainedScreenshot },
        modelOutput,
        action,
        executionAction,
        preview,
        timing,
        usage: modelUsage,
      })
    : undefined
  if (session) {
    if (recalledScreenshot) {
      clearThreadActiveScreenshotRecall(session)
    }
    recordThreadScreenshot(session, {
      step: index,
      title: `Step #${index}`,
      currentApp,
      deviceState,
      screenshot: retainedScreenshot,
    })
    markPendingUserMessagesConsumed(session, pendingUserMessages)
    if (pendingUserMessages.length) onMessagesApplied?.(pendingUserMessages.map((entry) => entry.id), index)
  }

  return {
    index,
    ...(runId ? { runId } : {}),
    turnId: turn?.id,
    promptContext,
    screenshot: retainedScreenshot,
    currentApp,
    deviceState,
    modelOutput,
    action,
    executionAction,
    preview,
    timing,
    usage: modelUsage,
    ...(takeoverKind ? { takeoverKind } : {}),
    ...(actionEffect ? { actionEffect } : {}),
    ...(screenCheck.state === 'normal' ? {} : { screenCheck }),
    ...(limitNotice ? { limitNotice } : {}),
    ...(screenTree ? { screenTree } : {}),
    ...(refs ? { screenRefs: refs, elementRefs } : {}),
  }
}

function createInvalidModelActionError({
  error,
  index,
  runId,
  task,
  session,
  recalledScreenshot,
  promptContext,
  screenshot,
  currentApp,
  deviceState,
  modelOutput,
  timing,
  usage,
  latestMessage,
}: {
  error: Error
  usage?: ModelTokenUsage
  latestMessage?: string
  index: number
  runId?: string
  task: string
  session?: AgentSession
  recalledScreenshot?: AgentRecalledScreenshot
  promptContext: string
  screenshot: DeviceScreenshot
  currentApp: string
  deviceState: DeviceState
  modelOutput: string
  timing: AgentTiming
}) {
  const invalidAction: AgentAction = { action: 'note', message: INVALID_MODEL_ACTION_MESSAGE }
  const turn = session
    ? startThreadTurn(session, {
        index,
        runId,
        task,
        latestUserMessage: latestMessage,
        promptContext,
        deviceSnapshot: { currentApp, deviceState, screenshot },
        modelOutput,
        action: invalidAction,
        executionAction: invalidAction,
        preview: INVALID_MODEL_ACTION_PREVIEW,
        timing,
        usage,
      })
    : undefined

  if (session) {
    if (recalledScreenshot) {
      clearThreadActiveScreenshotRecall(session)
    }
    recordThreadScreenshot(session, {
      step: index,
      title: `Step #${index}`,
      currentApp,
      deviceState,
      screenshot,
    })
  }

  return new InvalidModelActionError(error.message, {
    index,
    ...(runId ? { runId } : {}),
    turnId: turn?.id,
    promptContext,
    screenshot,
    currentApp,
    deviceState,
    modelOutput,
    action: invalidAction,
    executionAction: invalidAction,
    preview: INVALID_MODEL_ACTION_PREVIEW,
    timing,
    usage,
  })
}

function isRecoverableActionValidationError(error: unknown): error is ActionValidationError {
  return error instanceof ActionValidationError
}

function isInvalidModelActionError(error: unknown): error is InvalidModelActionError {
  return error instanceof InvalidModelActionError
}

function parseActionOrError(
  raw: string,
  screen: DeviceScreenshot['screen'],
  actionProtocol: ActionProtocol,
) {
  try {
    return parseModelAction(raw, screen, actionProtocol)
  } catch (caught) {
    return caught instanceof Error ? caught : new Error(String(caught))
  }
}

function needsCoordinates(action: AgentAction): boolean {
  if (action.action === 'sequence') return action.actions.some(needsCoordinates)
  if (action.action === 'repeat') return needsCoordinates(action.actionToRepeat)
  return ['tap', 'swipe', 'long_press', 'double_tap'].includes(action.action)
}

async function completeActionWithEmptyContentRetry(
  client: OpenAiClient,
  request: CompletionRequest,
  visualContext?: () => string,
) {
  try {
    const output = await withAbort(client.completeAction(request), request.signal)
    return { output, treeOnly: request.treeOnly }
  } catch (caught) {
    if (isAbortError(caught)) {
      throw caught
    }
    if (!isEmptyAssistantContentError(caught) || request.signal?.aborted) {
      throw caught
    }

    const output = await withAbort(
      client.completeAction({
        ...request,
        conversation: request.conversation?.filter((message) => message.role === 'user'),
        history: request.history?.slice(-6),
        stream: false,
        treeOnly: false,
        promptContext: [
          visualContext?.() ?? request.promptContext,
          emptyContentRetryInstruction(request.actionProtocol),
        ]
          .filter(Boolean)
          .join('\n'),
      }),
      request.signal,
    )
    return { output, treeOnly: false }
  }
}

function emptyContentRetryInstruction(actionProtocol: CompletionRequest['actionProtocol']) {
  return [
    'The previous model response for this exact screenshot was empty.',
    'Use the screenshot and compact context above, then return exactly one valid',
    'JSON action object.',
    retryCoordinateInstructionForActionProtocol(actionProtocol),
  ].join(' ')
}

function isEmptyAssistantContentError(error: unknown) {
  return (
    error instanceof OpenAiClientError &&
    /No assistant content returned by model/i.test(error.message)
  )
}

export function createAgentRunner({
  device,
  client,
  toolRegistry = createDefaultActionToolRegistry(),
}: CreateAgentRunnerInput) {
  async function run(input: AgentRunnerInput): Promise<AgentRunResult> {
    const session = input.session ?? createAgentSession(input.task)
    const existing = input.runId && session.runs?.find((run) => run.runId === input.runId)
    if (existing && (existing.runId !== session.currentRunId || existing.taskId !== session.taskId || existing.endedAt)) {
      return { status: 'stopped', steps: [] }
    }
    const runId = existing ? existing.runId : beginThreadRun(session, input).runId
    if (session.status !== 'running') recordThreadStatus(session, 'running')
    try {
      const result = await runSteps(input, session, runId)
      if (session.currentRunId === runId) {
        const status = result.status === 'loop_guard' ? 'stopped'
          : result.status === 'max_steps' ? 'awaiting_review' : result.status
        recordThreadStatus(session, status, result.reason ?? result.finalResponse, {
          reviewKind: result.reviewKind,
          failureClass: result.status === 'loop_guard' ? 'loop_guard' : result.failureClass ?? result.steps.at(-1)?.failureClass,
        })
      }
      return result
    } catch (caught) {
      if (session.currentRunId === runId) {
        recordThreadStatus(session, 'error', undefined, { failureClass: classifyThrownFailure(caught) })
      }
      throw caught
    }
  }

  async function runSteps(input: AgentRunnerInput, session: AgentSession, runId: string): Promise<AgentRunResult> {
    const steps: AgentStep[] = []
    const startIndex = nextAgentStepIndex(session)
    const active = () => session.currentRunId === runId && !input.signal?.aborted
    const planCurrent = () => active() && session.pendingUserMessages.length === 0
    const writeCheckpoint = threadWriteCheckpoint(session, runId, input.onBeforeDeviceWrite)
    const discard = (step: AgentStep) => {
      step.failureClass = 'action_stale'
      step.preview = `Superseded by a new instruction · ${step.preview}`
      const turn = session.turns.find((candidate) => candidate.id === step.turnId)
      if (turn) turn.preview = step.preview
      recordAgentStep(session, step, undefined, undefined, { status: 'awaiting_review' })
      steps.push(retainStepForRunResult(step))
    }
    let recoverableExecutionFailures = 0
    let consecutiveModelErrors = 0
    // One stabilizer per run: refs must survive re-dumps, but must not leak
    // into the next run and resolve against a screen that is long gone.
    const elementRefs = new ElementRefStabilizer()
    // Everything the run actually read, so the final answer can be checked
    // against it instead of against the model's confidence.
    const ledger = new EvidenceLedger()
    ledger.restore(session.taskEvidence)
    const latest = taskTurns(session).findLast((turn) => turn.progress?.length)
    let progressById = new Map((latest?.progress ?? []).slice(-64).map((item) => [item.id, item]))
    const loopGuard = new LoopGuard()
    let loopWarning: string | undefined
    let unchangedRuns = 0
    let blackFrames = 0
    let previousSignature = ''
    let previousStep:
      | {
          action: string
          app?: string
          packageName?: string
          screenTree?: DeviceScreenTree
          turnId?: string
        }
      | undefined

    for (let offset = 0; offset < input.maxSteps; offset += 1) {
      const index = startIndex + offset
      if (!active()) {
        return { status: 'stopped', steps }
      }
      if (input.shouldPause?.()) {
        return { status: 'paused', steps }
      }

      let step: AgentStep
      try {
        step = await runAgentStep({
          device,
          client,
          modelConfig: input.modelConfig,
          actionProtocol: input.actionProtocol,
          task: input.task,
          session,
          appCards: input.appCards,
          customTools: input.customTools,
          memoryEnabled: input.memoryEnabled,
          memoryItems: input.memoryItems,
          actionTools: toolRegistry.getSignatures(),
          index,
          runId,
          onSnapshot: input.onSnapshot,
          secrets: input.secrets,
          signal: input.signal,
          unrestrictedMode: input.unrestrictedMode,
          elementRefs,
          loopWarning,
          progress: [...progressById.values()],
          onMessagesApplied: input.onMessagesApplied,
          observation: { unchangedRuns, blackFrames },
          previousStep,
          ...(input.skillPrompt ? { skillPrompt: input.skillPrompt } : {}),
        })
      } catch (caught) {
        if (input.signal?.aborted || isAbortError(caught)) {
          return { status: 'stopped', steps }
        }
        if (isInvalidModelActionError(caught)) {
          const step = caught.step
          // InvalidModelActionError is module-private, so the throw site has to
          // name the class it alone can see.
          step.failureClass = classifyThrownFailure(caught, { force: 'model_output' })
          try {
            await withAbort(Promise.resolve(input.onStep?.(step)), input.signal)
          } catch (stepCaught) {
            if (input.signal?.aborted || isAbortError(stepCaught)) {
              return { status: 'stopped', steps }
            }
            throw stepCaught
          }
          recordAgentStep(session, step, caught.message, false, {
            memoryEnabled: input.memoryEnabled,
            onMemoryItem: input.onMemoryItem,
          })
          steps.push(retainStepForRunResult(step))
          consecutiveModelErrors += 1
          if (consecutiveModelErrors > MAX_AUTO_RECOVERABLE_EXECUTION_FAILURES) {
            return {
              status: 'awaiting_review',
              steps,
              reason: caught.message,
              reviewKind: 'other',
            }
          }
          if (input.shouldPause?.()) {
            return { status: 'paused', steps }
          }
          continue
        }
        throw caught
      }
      if (!active()) return { status: 'stopped', steps }
      const signature = treeSignature(step.screenTree)
      unchangedRuns = signature !== '' && signature === previousSignature ? unchangedRuns + 1 : 0
      previousSignature = signature
      try {
        const blank = await withAbort(
          looksBlankScreenshot(step.screenshot.modelDataUrl ?? step.screenshot.dataUrl),
          input.signal,
        )
        blackFrames = blank === true ? blackFrames + 1 : 0
      } catch (caught) {
        if (input.signal?.aborted || isAbortError(caught)) {
          return { status: 'stopped', steps }
        }
        throw caught
      }
      if (step.actionEffect && previousStep?.turnId) {
        recordThreadTurnEffect(session, previousStep.turnId, step.actionEffect)
      }
      previousStep = undefined
      if (!active()) return { status: 'stopped', steps }
      ledger.observe(step)
      session.taskEvidence = ledger.snapshot()
      if (!planCurrent()) {
        discard(step)
        continue
      }
      const proposedProgress = new Map(progressById)
      step.progress = updateTaskProgress(proposedProgress, step.action.progress, ledger)
      if (step.limitNotice && step.action.action !== 'done') {
        // The account hit a quota: every further step would repeat the same
        // refusal, so stop and let the user decide.
        step.reviewKind = 'limit'
        recordAgentStep(session, step, undefined, undefined, { status: 'awaiting_review', progress: step.progress })
        steps.push(retainStepForRunResult(step))
        return {
          status: 'awaiting_review',
          steps,
          reason: step.limitNotice,
          reviewKind: 'limit',
        }
      }
      try {
        await withAbort(Promise.resolve(input.onStep?.(step)), input.signal)
      } catch (caught) {
        if (input.signal?.aborted || isAbortError(caught)) {
          return { status: 'stopped', steps }
        }
        throw caught
      }
      if (!active()) return { status: 'stopped', steps }
      if (!planCurrent()) {
        discard(step)
        continue
      }
      const loopCheck = loopGuard.check(step)
      loopWarning = loopCheck.warning
      if (step.action.action === 'done') {
        try {
          const result = await finalizePendingDoneStep({
            client, modelConfig: input.modelConfig, session, step, steps, ledger,
            signal: input.signal, task: input.task, runId, stalled: loopCheck.stalled,
          })
          if (result.status === 'paused' && active()) {
            discard(step)
            continue
          }
          if (result.finalResponse) {
            await withAbort(Promise.resolve(input.onFinalResponse?.(result.finalResponse)), input.signal)
          }
          return result
        } catch (caught) {
          if (input.signal?.aborted || isAbortError(caught)) return { status: 'stopped', steps }
          throw caught
        }
      }
      steps.push(retainStepForRunResult(step))

      if (step.action.action === 'interact') {
        step.reviewKind = 'answer'
        steps[steps.length - 1].reviewKind = 'answer'
        recordAgentStep(session, step, undefined, undefined, {
          status: 'awaiting_review',
          progress: step.progress,
        })
        return { status: 'awaiting_review', steps, reviewKind: 'answer', reason: step.action.message }
      }

      if (step.action.action === 'take_over' && !input.unrestrictedMode) {
        recordAgentStep(session, step, undefined, undefined, {
          progress: step.progress,
          memoryEnabled: input.memoryEnabled,
          onMemoryItem: input.onMemoryItem,
        })
        const takeoverKind = step.takeoverKind
        return {
          status: 'awaiting_takeover',
          steps,
          reason: step.action.message,
          ...(takeoverKind ? { takeoverKind } : {}),
        }
      }

      if (loopCheck.stop) {
        recordAgentStep(session, step, loopCheck.stop, undefined, { status: 'awaiting_review', progress: step.progress })
        return { status: 'loop_guard', steps, reason: loopCheck.stop }
      }

      if (!input.autoExecute) {
        return { status: 'awaiting_review', steps, reviewKind: 'confirm' }
      }

      if (input.signal?.aborted) {
        return { status: 'stopped', steps }
      }

      let result: ActionToolResult
      const deviceCommands: string[][] = []
      const executionStartedAt = now()
      try {
        result = await toolRegistry.execute(step.executionAction, {
          device,
          confirmSensitiveAction: input.confirmSensitiveAction,
          onIrreversibleBlocked: input.onIrreversibleBlocked,
          unrestrictedMode: input.unrestrictedMode,
          safetyContext: {
            task: input.task,
            currentApp: step.currentApp,
            deviceState: step.deviceState,
            modelOutput: step.modelOutput,
            strictness: input.safetyStrictness,
          },
          customTools: input.customTools,
          secrets: input.secrets,
          screenshotRecallThread: session,
          elementRefs: step.screenTree ? elementRefs : undefined,
          screenTree: step.screenTree,
          screenRefs: step.screenRefs,
          deviceScreen: step.screenshot.screen,
          isPlanCurrent: planCurrent,
          writeCheckpoint,
          onDeviceCommand: (argv) => deviceCommands.push([...argv]),
          signal: input.signal,
        })
      } catch (caught) {
        if (input.signal?.aborted || isAbortError(caught)) {
          return { status: 'stopped', steps }
        }
        throw caught
      }
      if (result.failureKind === 'action_stale' && !result.completedActions && !planCurrent() && active()) {
        steps.pop()
        discard(step)
        continue
      }
      progressById = proposedProgress
      if (result.success || result.completedActions) {
        previousStep = {
          action: step.action.action,
          app: step.currentApp,
          packageName: step.deviceState.packageName,
          screenTree: step.screenTree,
          turnId: step.turnId,
        }
      }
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
      const unknownWrite = isDeviceWriteOutcomeUnknown(result)
      if (unknownWrite) {
        step.reviewKind = 'other'
      }
      recordAgentStepExecutionDuration(step, elapsed(executionStartedAt))
      // The device action has already been applied, so the step must be
      // recorded BEFORE honouring an abort. Otherwise the side effect stays
      // invisible to the session and a later run could repeat it.
      recordAgentStep(session, step, result.summary, result.success, {
        memoryEnabled: input.memoryEnabled,
        onMemoryItem: input.onMemoryItem,
        progress: step.progress,
      })
      steps[steps.length - 1] = retainStepForRunResult(step)
      const writeReview: AgentRunResult | undefined = unknownWrite ? {
        status: 'awaiting_review', steps, reason: result.summary,
        reviewKind: 'other', failureClass: 'device_write_unknown',
      } : undefined
      try {
        throwIfAborted(input.signal)
        await withAbort(
          Promise.resolve(input.onExecuted?.(step, result.summary, result.success)),
          input.signal,
        )
      } catch (caught) {
        if (writeReview) return writeReview
        if (input.signal?.aborted || isAbortError(caught)) {
          return { status: 'stopped', steps }
        }
        throw caught
      }
      if (writeReview) return writeReview
      if (!result.success) {
        if (result.failureKind === 'checkpoint_failed') {
          return { status: 'paused', steps, reason: result.summary, failureClass: result.failureKind }
        }
        if (result.safetyDecision === 'take_over') {
          return {
            status: 'awaiting_takeover',
            steps,
            reason: result.summary,
            ...(result.takeoverKind ? { takeoverKind: result.takeoverKind } : {}),
          }
        }
        // A blocked action is not a failure the agent may retry: the policy
        // said this must not run at all. Stop the turn with its own review
        // kind so the UI can show a blocked card instead of a "continue" one.
        if (result.safetyDecision === 'block') {
          return {
            status: 'awaiting_review',
            steps,
            reason: result.summary,
            reviewKind: 'blocked',
          }
        }
        if (result.completedActions || !isAutoRecoverableExecutionFailure(result)) {
          return {
            status: 'awaiting_review',
            steps,
            reason: result.summary,
            reviewKind: result.reviewKind ?? 'other',
          }
        }

        recoverableExecutionFailures += 1
        if (recoverableExecutionFailures > MAX_AUTO_RECOVERABLE_EXECUTION_FAILURES) {
          return {
            status: 'awaiting_review',
            steps,
            reason: result.summary,
            reviewKind: result.reviewKind ?? 'other',
          }
        }
        if (input.shouldPause?.()) {
          return { status: 'paused', steps }
        }
        continue
      }
      recoverableExecutionFailures = 0
      consecutiveModelErrors = 0
      if (input.shouldPause?.()) {
        return { status: 'paused', steps }
      }
    }

    return { status: 'max_steps', steps, reviewKind: 'max_steps' }
  }
  return { run }
}

function retainStepForRunResult(step: AgentStep): AgentStep {
  return {
    ...step,
    promptContext: undefined,
    screenTree: undefined,
    screenRefs: undefined,
    elementRefs: undefined,
    modelOutput: truncateRetainedText(step.modelOutput, RUN_RESULT_MODEL_OUTPUT_MAX_LENGTH),
    screenshot: stripScreenshotImageData(step.screenshot),
  }
}

function stripScreenshotImageData(screenshot: DeviceScreenshot): DeviceScreenshot {
  return {
    dataUrl: '',
    screen: screenshot.screen,
    ...(screenshot.modelScreen ? { modelScreen: screenshot.modelScreen } : {}),
    ...(screenshot.modelGridDivisions !== undefined
      ? { modelGridDivisions: screenshot.modelGridDivisions }
      : {}),
  }
}

function toPromptScreenshotAttachment(
  recalledScreenshot: AgentRecalledScreenshot,
): PromptScreenshotAttachment {
  const view = modelScreenshotView(recalledScreenshot.screenshot)
  return {
    label: `${recalledScreenshot.id} from step #${recalledScreenshot.step}`,
    dataUrl: view.dataUrl,
    screen: view.screen,
    step: recalledScreenshot.step,
    currentApp: recalledScreenshot.currentApp || recalledScreenshot.deviceState.app,
  }
}

function markPendingUserMessagesConsumed(
  session: AgentSession,
  consumedMessages: readonly QueuedUserMessage[],
) {
  if (consumedMessages.length === 0) {
    return
  }

  const consumedIds = new Set(consumedMessages.map((message) => message.id))
  session.pendingUserMessages = session.pendingUserMessages.filter(
    (message) => !consumedIds.has(message.id),
  )
}

function updateSessionDeviceSnapshot(
  session: AgentSession,
  snapshot: {
    currentApp: string
    deviceState: DeviceState
    screenshot?: DeviceScreenshot
  },
) {
  updateThreadDeviceSnapshot(session, snapshot)
}

function now() {
  return performance.now()
}

function elapsed(startedAt: number) {
  return Math.round(performance.now() - startedAt)
}

function latestUserMessage(conversation: readonly AgentConversationMessage[]) {
  for (let index = conversation.length - 1; index >= 0; index -= 1) {
    const message = conversation[index]
    if (message.role === 'user' && message.content.trim()) {
      return message.content.trim()
    }
  }
  return undefined
}

async function getDeviceStateOrUnknown(
  device: DeviceBackend,
  signal?: AbortSignal,
): Promise<DeviceState> {
  try {
    return await withAbort(device.getDeviceState(), signal)
  } catch {
    throwIfAborted(signal)
    return createUnknownDeviceState()
  }
}

async function getInstalledAppsOrEmpty(
  device: DeviceBackend,
  signal?: AbortSignal,
): Promise<InstalledApp[]> {
  if (!device.getInstalledApps) {
    return []
  }

  try {
    return await withAbort(device.getInstalledApps(), signal)
  } catch {
    throwIfAborted(signal)
    return []
  }
}

async function getScreenTreeOrUndefined(device: DeviceBackend, signal?: AbortSignal) {
  if (!device.getScreenTree) {
    return undefined
  }

  try {
    return await withAbort(device.getScreenTree(), signal)
  } catch {
    throwIfAborted(signal)
    return undefined
  }
}
