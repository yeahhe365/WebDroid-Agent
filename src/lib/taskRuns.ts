import { DEFAULT_ACTION_PROTOCOL, type ActionProtocol } from './actionProtocol'
import type {
  AgentScreenshotReference,
  AgentThread,
  AgentThreadEvent,
  AgentTurn,
  ThreadRunRecord,
} from './agentThread'
import { groupChatItems } from './chatRun'
import { createUnknownDeviceState, UNKNOWN_APP_NAME } from './deviceState'
import { buildInteractionStream } from './interactionStream'
import type { ModelConfig } from './openAiTypes'

export { taskMessages, taskScreenshotReferences, taskTurns } from './taskRunSelectors'

export type ThreadRunDetail = ThreadRunRecord & {
  turns: AgentTurn[]
  screenshotReferences: AgentScreenshotReference[]
}

/** Keep the conversation and its global step indices. Clear all model-facing working state. */
export function startThreadTask(thread: AgentThread, task: string, options: { now?: number } = {}) {
  const content = task.trim()
  if (!content) throw new Error('Cannot start an empty task.')
  const now = options.now ?? Date.now()
  thread.taskId = `task-${now}-${Math.random().toString(36).slice(2)}`
  thread.task = content
  thread.status = 'idle'
  thread.finished = false
  thread.contextSummary = ''
  thread.stepNumber = Math.max(thread.stepNumber, thread.turns.at(-1)?.index ?? 0)
  thread.contextCompactedThroughStep = thread.stepNumber
  thread.progressSummary = ''
  thread.errorDescriptions = []
  thread.memory = []
  thread.pendingUserMessages = []
  thread.history = []
  thread.actionOutcomes = []
  thread.taskEvidence = []
  thread.currentApp = UNKNOWN_APP_NAME
  thread.deviceState = createUnknownDeviceState()
  thread.visitedActivities = []
  thread.visitedPackages = []
  delete thread.lastActionPreview
  delete thread.lastExecutionResult
  delete thread.deviceSnapshot
  delete thread.lastScreenshot
  delete thread.activeScreenshotRecall
  delete thread.deviceBinding
  delete thread.currentRunId
  delete thread.success
  thread.updatedAt = now
  return thread.taskId
}

export function beginThreadRun(
  thread: AgentThread,
  input: {
    modelConfig: Pick<ModelConfig, 'model'> & Partial<ModelConfig>
    actionProtocol?: ActionProtocol
    task?: string
    runId?: string
    now?: number
  },
): ThreadRunRecord {
  const now = input.now ?? Date.now()
  const runId = input.runId ?? `run_${now.toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  if (thread.runs?.some((candidate) => candidate.runId === runId)) {
    throw new Error(`Run id "${runId}" already exists in this thread.`)
  }
  const run: ThreadRunRecord = {
    runId,
    taskId: thread.taskId,
    task: input.task?.trim() || thread.task,
    model: {
      model: input.modelConfig.model,
      ...(input.modelConfig.provider ? { provider: input.modelConfig.provider } : {}),
      actionProtocol: input.actionProtocol ?? DEFAULT_ACTION_PROTOCOL,
    },
    status: 'running',
    startedAt: now,
    legacy: false,
  }
  thread.runs ??= []
  thread.runs.push(run)
  thread.currentRunId = runId
  thread.updatedAt = now
  return run
}

type StatusEvent = Extract<AgentThreadEvent, { type: 'status_change' }>

/** One checkpoint per device write, scoped to the run even for a manual plan without a turn. */
export function threadWriteCheckpoint(thread: AgentThread, runId: string, persist?: () => void | Promise<void>) {
  const run = thread.runs?.find((candidate) => candidate.runId === runId)
  return {
    beforeWrite() {
      if (run) run.pendingWrite = true
      return persist?.()
    },
    clear() {
      if (run) delete run.pendingWrite
    },
  }
}

/** New events carry exact IDs, even if several runs finish in the same millisecond.
 *  Only older records need the time window between consecutive groups of turns. */
export function runStatusEvents(thread: AgentThread, runId: string, turns: readonly AgentTurn[]) {
  const first = turns[0]
  const last = turns.at(-1)
  const next = last && thread.turns[thread.turns.indexOf(last) + 1]
  const recorded = thread.runs?.some((run) => run.runId === runId)
  return thread.events.filter((event): event is StatusEvent => {
    if (event.type !== 'status_change') return false
    if (event.runId || recorded) return event.runId === runId
    return Boolean(first && (!event.taskId || event.taskId === first.taskId) &&
      event.createdAt >= first.createdAt && (!next || event.createdAt < next.createdAt))
  })
}

export function getThreadRun(thread: AgentThread, runId: string): ThreadRunDetail | undefined {
  if (!runId) return undefined
  const stored = thread.runs?.find((run) => run.runId === runId)
  let turns = thread.turns.filter((turn) => turn.runId === runId &&
    (!stored?.taskId || turn.taskId === stored.taskId))
  if (!stored && !turns.length && runId.startsWith('legacy:')) {
    // Replay the original message boundaries, including retained prefixes. Never
    // select the entire thread just because several turns lacked a run ID.
    const group = groupChatItems(buildInteractionStream(thread)).find((item) =>
      item.type === 'run' && item.runId === runId)
    if (group?.type === 'run') turns = group.turns
  }
  const first = turns[0]
  if (!stored && !first) return undefined
  const taskId = stored?.taskId ?? first?.taskId
  const indexes = new Set(turns.map((turn) => turn.index))
  const screenshotReferences = (thread.screenshotReferences ?? []).filter((reference) =>
    indexes.has(reference.step) && (!reference.runId || reference.runId === runId) &&
    (reference.taskId === taskId || (!stored && !reference.taskId)),
  )
  if (stored) return { ...stored, turns, screenshotReferences }

  const last = turns.at(-1)!
  const event = runStatusEvents(thread, runId, turns).at(-1)
  const isLatest = last === thread.turns.at(-1) && taskId === thread.taskId && !thread.currentRunId
  return {
    runId,
    taskId,
    task: first.task || first.latestUserMessage || '',
    status: event?.status ?? (last.status === 'done' ? 'done' : isLatest ? thread.status : undefined),
    startedAt: first.createdAt ?? thread.createdAt,
    endedAt: last.completedAt,
    turns,
    screenshotReferences,
    legacy: true,
  }
}
