import { describe, expect, it } from 'vitest'
import { DEFAULT_ACTION_PROTOCOL } from './actionProtocol'
import {
  createAgentThread,
  recordThreadScreenshot,
  recordThreadStatus,
  recordThreadTurnExecution,
  recordThreadUserMessage,
  startThreadTurn,
} from './agentThread'
import { buildTrajectoryArtifact } from './trajectory'
import { beginThreadRun, getThreadRun, startThreadTask, taskMessages, taskTurns } from './taskRuns'
import { createMemoryThreadStore } from './threadStore'

const timing = { captureMs: 1, currentAppMs: 1, modelMs: 1, parseMs: 1, totalMs: 4 }
const screenshot = { dataUrl: 'data:image/png;base64,AA==', screen: { width: 100, height: 200 } }

function addDoneTurn(thread: ReturnType<typeof createAgentThread>, runId: string, index: number, now: number) {
  const turn = startThreadTurn(thread, {
    index,
    runId,
    task: thread.task,
    promptContext: `Task: ${thread.task}`,
    deviceSnapshot: { currentApp: 'Settings', deviceState: { app: 'Settings' }, screenshot },
    modelOutput: '{"action":"done"}',
    action: { action: 'done', summary: `${thread.task} done` },
    executionAction: { action: 'done', summary: `${thread.task} done` },
    preview: 'done',
    timing,
    now,
  })
  recordThreadTurnExecution(thread, turn.id, { now: now + 1 })
  return turn
}

describe('task and run history', () => {
  it('starts a separate task and strictly isolates messages, turns, and screenshots', () => {
    const thread = createAgentThread('Check weather', { now: 100 })
    const firstTaskId = thread.taskId
    const { runId } = beginThreadRun(thread, {
      modelConfig: { model: 'model-a' },
      actionProtocol: 'webdroid_json',
      now: 110,
      runId: 'weather-run',
    })
    const first = addDoneTurn(thread, runId, 1, 120)
    recordThreadStatus(thread, 'done', 'Complete', { now: 130 })
    recordThreadScreenshot(thread, {
      step: first.index,
      currentApp: 'Weather',
      deviceState: { app: 'Weather' },
      screenshot,
      now: 125,
    })
    thread.contextSummary = 'old summary'
    thread.contextCompactedThroughStep = 1
    thread.progressSummary = 'old progress'
    thread.errorDescriptions = ['old error']
    thread.memory = ['old memory']
    thread.pendingUserMessages = [{ id: 'pending', message: 'old follow up', queuedAtStep: 1 }]
    thread.history = [{ step: 1, actionPreview: 'old' }]
    thread.actionOutcomes = [false]
    thread.taskEvidence = [{ id: 1, kind: 'screen', text: 'old evidence', step: 1 }]

    const secondTaskId = startThreadTask(thread, 'Check battery', { now: 200 })
    recordThreadUserMessage(thread, 'Check battery', { now: 201 })

    expect(secondTaskId).not.toBe(firstTaskId)
    expect(thread.contextSummary).toBe('')
    expect(thread.contextCompactedThroughStep).toBe(1)
    expect(thread.progressSummary).toBe('')
    expect(thread.errorDescriptions).toEqual([])
    expect(thread.memory).toEqual([])
    expect(thread.pendingUserMessages).toEqual([])
    expect(thread.history).toEqual([])
    expect(thread.actionOutcomes).toEqual([])
    expect(thread.taskEvidence).toEqual([])
    expect(thread.messages.map((message) => message.content)).toEqual([
      'Check weather',
      'Check weather done',
      'Check battery',
    ])
    expect(taskMessages(thread).map((message) => message.content)).toEqual(['Check battery'])
    expect(taskTurns(thread)).toEqual([])
    expect(thread.screenshotReferences).toHaveLength(1)
    expect(thread.screenshotReferences[0]?.taskId).toBe(firstTaskId)
  })

  it('automatically allocates a new task when a user message follows completion', () => {
    const thread = createAgentThread('First')
    thread.finished = true
    thread.status = 'done'
    const oldTaskId = thread.taskId

    const message = recordThreadUserMessage(thread, 'Next task')

    expect(thread.taskId).not.toBe(oldTaskId)
    expect(thread.task).toBe('Next task')
    expect(message.taskId).toBe(thread.taskId)
    expect(taskMessages(thread)).toEqual([message])
  })

  it('keeps each run snapshot stable and exports its recorded goal and model', () => {
    const thread = createAgentThread('Check weather', { now: 100 })
    const firstRunId = beginThreadRun(thread, {
      modelConfig: { model: 'model-a', provider: 'openai' },
      actionProtocol: 'webdroid_json',
      now: 110,
      runId: 'run-weather',
    }).runId
    const firstTurn = addDoneTurn(thread, firstRunId, 1, 120)
    recordThreadStatus(thread, 'done', 'Weather checked', { now: 130 })
    recordThreadScreenshot(thread, {
      step: 1,
      currentApp: 'Weather',
      deviceState: { app: 'Weather' },
      screenshot,
      now: 125,
    })

    startThreadTask(thread, 'Check battery', { now: 200 })
    recordThreadUserMessage(thread, 'Check battery', { now: 201 })
    const secondRunId = beginThreadRun(thread, {
      modelConfig: { model: 'model-b', provider: 'gemini' },
      actionProtocol: 'webdroid_normalized_json',
      now: 210,
      runId: 'run-battery',
    }).runId
    addDoneTurn(thread, secondRunId, 2, 220)
    recordThreadStatus(thread, 'done', 'Battery checked', { now: 230 })

    const firstRun = getThreadRun(thread, firstRunId)
    expect(firstRun).toMatchObject({
      task: 'Check weather',
      model: { model: 'model-a', provider: 'openai', actionProtocol: DEFAULT_ACTION_PROTOCOL },
      status: 'done',
      startedAt: 110,
      endedAt: 130,
      turns: [expect.objectContaining({ id: firstTurn.id })],
      screenshotReferences: [expect.objectContaining({ taskId: firstRun?.taskId })],
      legacy: false,
    })

    const artifact = buildTrajectoryArtifact({ thread, runId: firstRunId })
    expect(artifact.run.task).toBe('Check weather')
    expect(artifact.run.status).toBe('done')
    expect(artifact.model).toMatchObject({ model: 'model-a', provider: 'openai' })
    expect(artifact.steps.map((step) => step.turnId)).toEqual([firstTurn.id])
  })

  it('marks old run metadata as legacy when it must be reconstructed', () => {
    const thread = createAgentThread('Old task', { now: 10 })
    const turn = startThreadTurn(thread, {
      index: 1,
      runId: 'legacy-run',
      task: 'Old task',
      promptContext: '',
      deviceSnapshot: { currentApp: 'Settings', deviceState: { app: 'Settings' } },
      modelOutput: '{}',
      action: { action: 'wait', ms: 1 },
      executionAction: { action: 'wait', ms: 1 },
      preview: 'wait',
      timing,
      now: 20,
    })
    turn.completedAt = 30

    expect(getThreadRun(thread, 'legacy-run')).toMatchObject({
      runId: 'legacy-run',
      task: 'Old task',
      startedAt: 20,
      endedAt: 30,
      legacy: true,
      turns: [turn],
    })
  })

  it('persists task evidence, model snapshots, reviews and progress with their run', async () => {
    const thread = createAgentThread('Inspect settings')
    const runId = beginThreadRun(thread, {
      modelConfig: { model: 'model-a', provider: 'openai' },
      actionProtocol: 'webdroid_json',
      runId: 'stored-run',
    }).runId
    const turn = startThreadTurn(thread, {
      index: 1,
      runId,
      task: thread.task,
      promptContext: 'ctx',
      deviceSnapshot: { currentApp: 'Settings', deviceState: { app: 'Settings' } },
      modelOutput: '{"action":"wait"}',
      action: { action: 'wait', ms: 1 },
      executionAction: { action: 'wait', ms: 1 },
      preview: 'wait',
      timing,
    })
    recordThreadTurnExecution(thread, turn.id, {
      success: true,
      progress: [{ id: 'wifi', label: 'Wi-Fi enabled', source: { step: 1, kind: 'screen' } }],
      review: {
        grounding: { ok: true, violations: [], checkedValues: 1 },
        verified: true,
        sources: [{ step: 1, kind: 'screen' }],
      },
    })
    thread.taskEvidence = [{ id: 1, kind: 'screen', text: 'Wi-Fi enabled', step: 1 }]

    const store = createMemoryThreadStore()
    await store.save(thread)
    const restored = await store.load(thread.id)

    expect(restored?.taskEvidence).toEqual(thread.taskEvidence)
    expect(getThreadRun(restored!, runId)?.model).toEqual({
      model: 'model-a',
      provider: 'openai',
      actionProtocol: 'webdroid_json',
    })
    expect(restored?.turns[0]?.progress).toEqual(turn.progress)
    expect(restored?.turns[0]?.review).toEqual(turn.review)
  })
})
