import { describe, expect, it } from 'vitest'
import type { DeviceScreenshot } from '../adapters/deviceTypes'
import type { AgentAction } from './actionTypes'
import {
  createAgentThread,
  recordThreadAssistantMessage,
  isAgentThread,
  parseChatHistoryImport,
  recoverInterruptedThread,
  recordThreadFinalResponse,
  recordThreadStatus,
  recordThreadTurnExecution,
  recordThreadUserMessage,
  startThreadTurn,
} from './agentThread'
import { beginThreadRun } from './taskRuns'

const screenshot: DeviceScreenshot = {
  bytes: new Uint8Array([1, 2, 3]),
  dataUrl: 'data:image/png;base64,abc',
  modelDataUrl: 'data:image/png;base64,model',
  modelScreen: { width: 540, height: 1200 },
  screen: { width: 1080, height: 2400 },
}

describe('agent thread model', () => {
  it('ignores phone metadata on import, including malformed or mismatched bindings', () => {
    const thread = createAgentThread('Show the calendar')
    const key = 'sha256:' + 'a'.repeat(64)
    for (const deviceBinding of [null, 10, {}, { key: 'bad' }, { key, taskId: 'other' }, { key, taskId: thread.taskId }]) {
      expect(parseChatHistoryImport([{ ...thread, deviceBinding }])).toEqual([thread])
    }
  })

  it('creates a persistent thread with user-visible messages and metadata', () => {
    const thread = createAgentThread('Open Settings', {
      id: 'thread-1',
      now: 1000,
      settingsSnapshot: {
        modelConfig: {
          baseUrl: 'https://api.example.com/v1',
          model: 'vision-model',
          reasoningEffort: 'low',
          stream: true,
        },
        autoExecute: true,
        maxSteps: 8,
      },
    })

    expect(thread).toEqual(
      expect.objectContaining({
        id: 'thread-1',
        title: 'Open Settings',
        status: 'idle',
        task: 'Open Settings',
        contextSummary: '',
        createdAt: 1000,
        updatedAt: 1000,
        settingsSnapshot: {
          modelConfig: {
            baseUrl: 'https://api.example.com/v1',
            model: 'vision-model',
            reasoningEffort: 'low',
            stream: true,
          },
          autoExecute: true,
          maxSteps: 8,
        },
      }),
    )
    expect(thread.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'Open Settings' }),
    ])
    expect(thread.events).toEqual([
      expect.objectContaining({ type: 'user_message', message: 'Open Settings' }),
    ])
    expect(thread.turns).toEqual([])
  })

  it('records typed user message, device, assistant action, and execution events', () => {
    const thread = createAgentThread('', { id: 'thread-2', now: 1000 })
    const message = recordThreadUserMessage(thread, 'Open Bluetooth', { now: 1100 })
    const action: AgentAction = { action: 'tap', x: 100, y: 200, reason: 'open' }
    const turn = startThreadTurn(thread, {
      id: 'turn-1',
      index: 1,
      task: 'Open Bluetooth',
      latestUserMessage: message.content,
      promptContext: 'Task: Open Bluetooth',
      modelOutput: '{"action":"tap","x":100,"y":200,"reason":"open"}',
      action,
      executionAction: action,
      preview: 'tap (100, 200) - open',
      deviceSnapshot: {
        currentApp: 'Settings',
        deviceState: { app: 'Settings', packageName: 'com.android.settings' },
        screenshot,
      },
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
      now: 1200,
    })

    recordThreadTurnExecution(thread, turn.id, {
      executionResult: 'input tap 100 200',
      toolName: 'tap',
      success: true,
      now: 1300,
    })

    expect(thread.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'Open Bluetooth' }),
      expect.objectContaining({ role: 'observation', content: 'input tap 100 200' }),
    ])
    expect(thread.turns).toEqual([
      expect.objectContaining({
        id: 'turn-1',
        deviceSnapshot: {
          currentApp: 'Settings',
          deviceState: { app: 'Settings', packageName: 'com.android.settings' },
        },
        status: 'executed',
        promptContext: 'Task: Open Bluetooth',
        modelOutput: '{"action":"tap","x":100,"y":200,"reason":"open"}',
        executionResult: 'input tap 100 200',
        toolName: 'tap',
        success: true,
        completedAt: 1300,
      }),
    ])
    expect(thread.events.map((event) => event.type)).toEqual([
      'user_message',
      'device_snapshot',
      'assistant_action',
      'action_execution',
    ])
    expect(thread.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'action_execution',
          toolName: 'tap',
        }),
      ]),
    )
    expect(thread.lastScreenshot).toEqual({
      dataUrl: 'data:image/png;base64,model',
      modelScreen: { width: 540, height: 1200 },
      screen: { width: 1080, height: 2400 },
    })
    expect(JSON.stringify(thread.turns)).not.toContain('base64')
    expect(JSON.stringify(thread.events)).not.toContain('base64')
    expect(thread.history).toEqual([
      {
        step: 1,
        currentApp: 'Settings',
        actionPreview: 'tap (100, 200) - open',
        executionResult: 'input tap 100 200',
      },
    ])
  })

  it('allows extra status events without changing the user-visible transcript', () => {
    const thread = createAgentThread('Inspect screen', { id: 'thread-3', now: 1000 })

    recordThreadStatus(thread, 'running', 'Run started', { now: 1100 })

    expect(thread.status).toBe('running')
    expect(thread.messages.map((message) => message.content)).toEqual(['Inspect screen'])
    expect(thread.events.at(-1)).toEqual(
      expect.objectContaining({
        type: 'status_change',
        status: 'running',
        message: 'Run started',
      }),
    )
  })

  it('recovers a persisted running thread as stopped with planned turns left reviewable', () => {
    const thread = createAgentThread('Continue interrupted run', { id: 'thread-recover', now: 1000 })
    recordThreadStatus(thread, 'running', 'Run agent', { now: 1100 })
    const action: AgentAction = { action: 'tap', x: 100, y: 200 }
    startThreadTurn(thread, {
      id: 'turn-planned',
      index: 1,
      task: 'Continue interrupted run',
      latestUserMessage: 'Continue interrupted run',
      promptContext: 'Task: Continue interrupted run',
      modelOutput: '{"action":"tap","x":100,"y":200}',
      action,
      executionAction: action,
      preview: 'tap (100, 200)',
      deviceSnapshot: {
        currentApp: 'Settings',
        deviceState: { app: 'Settings', packageName: 'com.android.settings' },
        screenshot,
      },
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
      now: 1200,
    })

    const recovered = recoverInterruptedThread(thread, 'Browser was refreshed.', { now: 1300 })

    expect(recovered).toBe(true)
    expect(thread.status).toBe('stopped')
    expect(thread.turns[0].status).toBe('awaiting_review')
    expect(thread.events.at(-1)).toEqual(
      expect.objectContaining({
        type: 'status_change',
        status: 'stopped',
        message: 'Browser was refreshed.',
      }),
    )
  })

  it('replaces a provisional done summary with the final assistant response', () => {
    const thread = createAgentThread('Open Bluetooth', { id: 'thread-final', now: 1000 })
    const action: AgentAction = { action: 'done', summary: 'Bluetooth is open.' }
    const turn = startThreadTurn(thread, {
      id: 'turn-final',
      index: 1,
      task: 'Open Bluetooth',
      latestUserMessage: 'Open Bluetooth',
      promptContext: 'Task: Open Bluetooth',
      modelOutput: '{"action":"done","summary":"Bluetooth is open."}',
      action,
      executionAction: action,
      preview: 'done - Bluetooth is open.',
      deviceSnapshot: {
        currentApp: 'Settings',
        deviceState: { app: 'Settings', packageName: 'com.android.settings' },
        screenshot,
      },
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
      now: 1100,
    })

    recordThreadTurnExecution(thread, turn.id, { now: 1200 })
    const final = recordThreadFinalResponse(thread, 'All set. Bluetooth settings is open.', {
      now: 1300,
    })

    expect(final.content).toBe('All set. Bluetooth settings is open.')
    expect(thread.messages.filter((message) => message.role === 'assistant')).toHaveLength(1)
    expect(thread.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'assistant_message',
          messageId: final.id,
          message: 'All set. Bluetooth settings is open.',
        }),
      ]),
    )
  })

  it('identifies agent threads for import validation', () => {
    const thread = createAgentThread('Open Settings', { id: 'thread-1', now: 1000 })

    expect(isAgentThread(thread)).toBe(true)
    expect(isAgentThread(null)).toBe(false)
    expect(isAgentThread({})).toBe(false)
    expect(isAgentThread({ id: 1, turns: [], messages: [] })).toBe(false)
    expect(isAgentThread({ id: 'x', turns: [], messages: [], status: 'idle', createdAt: 1, updatedAt: 1 })).toBe(true)
  })

  it('ignores damaged messages, events and step data without losing valid siblings', () => {
    const good = createAgentThread('Keep this record')
    const turn = startThreadTurn(good, {
      index: 1,
      task: good.task,
      promptContext: '',
      modelOutput: '',
      action: { action: 'wait', ms: 1 },
      executionAction: { action: 'wait', ms: 1 },
      preview: 'wait',
      deviceSnapshot: { currentApp: 'Settings', deviceState: { app: 'Settings' } },
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
    })
    const invalid = [
      { messages: [null] },
      { turns: [null] },
      { events: [null] },
      { events: [{ type: 'user_message', messageId: 'id', message: {} }] },
      { turns: [{ ...turn, deviceSnapshot: null }] },
      { turns: [{ ...turn, timing: null }] },
      { turns: [{ ...turn, action: { action: 'input_text' } }] },
      { turns: [{ ...turn, executionResult: {} }] },
      { lastScreenshot: { dataUrl: 'data:image/png;base64,abc' } },
      { screenshotReferences: [null] },
    ].map((fields) => ({ ...good, ...fields }))
    expect(invalid.filter(isAgentThread)).toEqual([])
    expect(parseChatHistoryImport([good, ...invalid])).toEqual([good])
  })

  it('fills collections that an older export never wrote', () => {
    // A file from an older build can lack `events`/`pendingUserMessages`; the app
    // iterates them unguarded, so importing it used to throw while summarizing.
    const legacy = { id: 'legacy', status: 'done', turns: [], messages: [], createdAt: 1, updatedAt: 2 }
    const [thread] = parseChatHistoryImport({ type: 'webdroid-agent-chat-history', data: { threads: [legacy] } })

    expect(thread).toBeTruthy()
    for (const key of ['events', 'pendingUserMessages', 'history', 'memory', 'screenshotReferences'] as const) {
      expect(Array.isArray(thread[key])).toBe(true)
    }
    expect(thread.id).toBe('legacy')
    expect(thread.task).toBe('')
    expect(thread.title).toBe('New chat')
    expect(thread.deviceState.app).toBe('Unknown')
    expect(thread.stepNumber).toBe(0)
    expect(thread.contextSummary).toBe('')
    recordThreadUserMessage(thread, 'Continue')
    expect(thread.task).toBe('Continue')
    // The original object is not mutated, so re-exporting stays predictable.
    expect((legacy as Record<string, unknown>).events).toBeUndefined()
  })

  it('derives missing legacy task and title from the first user message', () => {
    const [thread] = parseChatHistoryImport([{
      id: 'old', status: 'done', turns: [], createdAt: 1, updatedAt: 2,
      messages: [{ id: 'message-1', role: 'user', content: '  Find photos  ' }],
    }])
    expect(thread.task).toBe('Find photos')
    expect(thread.title).toBe('Find photos')
  })

  it('parses chat history imports from envelope or bare arrays', () => {
    const threadA = createAgentThread('Task A', { id: 'thread-a', now: 1000 })
    const threadB = createAgentThread('Task B', { id: 'thread-b', now: 2000 })
    const invalid = { id: 'thread-bad', turns: 'not-an-array', messages: [] }

    expect(parseChatHistoryImport(null)).toEqual([])
    expect(parseChatHistoryImport({ type: 'unknown' })).toEqual([])
    expect(parseChatHistoryImport([threadA, threadB])).toEqual([threadA, threadB])
    expect(parseChatHistoryImport([threadA, invalid, threadB])).toEqual([threadA, threadB])
    expect(
      parseChatHistoryImport({
        type: 'webdroid-agent-chat-history',
        version: 1,
        exportedAt: 100,
        data: { threads: [threadA, invalid, threadB] },
      }),
    ).toEqual([threadA, threadB])
  })
})

describe('run-level failure class', () => {
  it('updates the failure class even when the visible status text is unchanged', () => {
    const thread = createAgentThread('task')
    recordThreadStatus(thread, 'error', 'Failed', { failureClass: 'model_output' })
    recordThreadStatus(thread, 'error', 'Failed', { failureClass: 'device_io' })
    expect(thread.events.at(-1)).toMatchObject({ type: 'status_change', failureClass: 'device_io' })
  })

  it('records the failure class on the status change event', () => {
    const thread = createAgentThread('task')
    recordThreadStatus(thread, 'stopped', 'loop guard', { failureClass: 'loop_guard' })
    const event = [...thread.events].reverse().find((candidate) => candidate.type === 'status_change')
    expect(event && 'failureClass' in event ? event.failureClass : undefined).toBe('loop_guard')
  })

  it('persists the failure class and safety decision onto the executed turn', () => {
    const thread = createAgentThread('', { id: 'thread-turn-class', now: 1000 })
    const action: AgentAction = { action: 'tap', x: 100, y: 200, reason: 'open' }
    const startTurn = (id: string, index: number, now: number) =>
      startThreadTurn(thread, {
        id,
        index,
        task: 'Open Bluetooth',
        promptContext: 'Task: Open Bluetooth',
        modelOutput: '{"action":"tap","x":100,"y":200,"reason":"open"}',
        action,
        executionAction: action,
        preview: 'tap (100, 200) - open',
        deviceSnapshot: {
          currentApp: 'Settings',
          deviceState: { app: 'Settings', packageName: 'com.android.settings' },
          screenshot,
        },
        timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
        now,
      })

    const failedTurn = startTurn('turn-1', 1, 1200)
    recordThreadTurnExecution(thread, failedTurn.id, {
      executionResult: 'adb command failed',
      success: false,
      failureClass: 'device_io',
      now: 1300,
    })
    const blockedTurn = startTurn('turn-2', 2, 1400)
    recordThreadTurnExecution(thread, blockedTurn.id, {
      executionResult: 'Safety policy stopped tap.',
      success: false,
      safetyDecision: 'take_over',
      now: 1500,
    })

    expect(thread.turns[0]?.failureClass).toBe('device_io')
    expect(thread.turns[0]?.safetyDecision).toBeUndefined()
    expect(thread.turns[1]?.safetyDecision).toBe('take_over')
    expect(thread.turns[1]?.failureClass).toBeUndefined()
    expect(isAgentThread(thread)).toBe(true)
  })
})

describe('turn runId', () => {
  it('persists the run id handed to startThreadTurn', () => {
    const thread = createAgentThread('task')
    const turn = startThreadTurn(thread, {
      index: 1,
      task: 'task',
      promptContext: 'ctx',
      deviceSnapshot: { currentApp: 'Chrome', deviceState: { app: 'Chrome' }, screenshot: { dataUrl: '', screen: { width: 1, height: 1 } } },
      modelOutput: '{}',
      action: { action: 'wait', ms: 1 },
      executionAction: { action: 'wait', ms: 1 },
      preview: 'wait 1ms',
      timing: { captureMs: 0, currentAppMs: 0, modelMs: 0, parseMs: 0, totalMs: 0 },
      runId: 'run_test',
    })
    expect(turn.runId).toBe('run_test')
  })

  it('still validates old threads that have no runId', () => {
    const legacy = { id: 't1', status: 'idle', turns: [], messages: [], createdAt: 1, updatedAt: 1 }
    expect(isAgentThread(legacy)).toBe(true)
  })
})

describe('task and run response attribution', () => {
  it('replaces a provisional answer only within the requested run', () => {
    const thread = createAgentThread('Compare options')
    const firstRun = beginThreadRun(thread, { modelConfig: { model: 'model-a' }, runId: 'run-a' }).runId
    const firstSummary = recordThreadAssistantMessage(thread, 'First summary')
    recordThreadStatus(thread, 'done', 'First done')

    const secondRun = beginThreadRun(thread, { modelConfig: { model: 'model-b' }, runId: 'run-b' }).runId
    recordThreadAssistantMessage(thread, 'Second summary', { runId: secondRun })
    recordThreadFinalResponse(thread, 'Second final', {
      taskId: thread.taskId,
      runId: secondRun,
    })

    expect(thread.messages.find((message) => message.id === firstSummary.id)?.content).toBe('First summary')
    expect(thread.messages.filter((message) => message.taskId === thread.taskId).map((message) => message.content)).toEqual([
      'Compare options',
      'First summary',
      'Second final',
    ])
    expect(thread.events.find((event) => event.type === 'assistant_message' && event.messageId === firstSummary.id)?.runId).toBe(firstRun)
  })

  it('only marks a task complete for a done turn whose recorded status is done', () => {
    const thread = createAgentThread('Finish the task')
    const turn = startThreadTurn(thread, {
      index: 1,
      task: thread.task,
      promptContext: '',
      deviceSnapshot: { currentApp: 'Settings', deviceState: { app: 'Settings' } },
      modelOutput: '{"action":"done"}',
      action: { action: 'done', summary: 'Finished' },
      executionAction: { action: 'done', summary: 'Finished' },
      preview: 'done',
      timing: { captureMs: 0, currentAppMs: 0, modelMs: 0, parseMs: 0, totalMs: 0 },
    })

    recordThreadTurnExecution(thread, turn.id, { status: 'awaiting_review' })
    expect(thread.finished).toBe(false)
    expect(thread.progressSummary).toBe('')
    expect(thread.messages.some((message) => message.content === 'Finished')).toBe(false)
  })
})
