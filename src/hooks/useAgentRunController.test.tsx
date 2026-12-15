// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeviceBackendError, type DeviceBackend } from '../adapters/deviceTypes'
import { createAgentSession, type AgentStep } from '../lib/agent'
import { ElementRefStabilizer } from '../lib/elementRefs'
import { createDefaultAppCards } from '../lib/appCards'
import { APP_COPY } from '../lib/appCopy'
import type { BusyTask } from '../lib/busyTask'
import { OpenAiClientError } from '../lib/openAiErrors'
import { createOpenAiClient } from '../lib/openAiClient'
import { createModelRouter, wrapModelClient } from '../lib/modelRouter'
import type { OpenAiClient } from '../lib/openAiTypes'
import { beginThreadRun, taskMessages } from '../lib/taskRuns'
import { recoverInterruptedThread, recordThreadStatus, startThreadTurn } from '../lib/agentThread'
import { createMemoryThreadStore } from '../lib/threadStore'
import { createDefaultActionToolRegistry } from '../lib/toolRegistry'
import {
  createRunEndNotification,
  useAgentRunController,
} from './useAgentRunController'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function createDevice(): DeviceBackend {
  return {
    connect: vi.fn(),
    disconnect: vi.fn(),
    execute: vi.fn(async () => 'executed'),
    getCurrentApp: vi.fn(async () => 'Chrome'),
    getDeviceState: vi.fn(async () => ({
      app: 'Chrome',
      packageName: 'com.android.chrome',
    })),
    getInstalledApps: vi.fn(async () => []),
    screenshot: vi.fn(async () => ({
      bytes: new Uint8Array(),
      dataUrl: 'data:image/png;base64,abc',
      screen: { width: 1080, height: 2400 },
    })),
    startScreenBlackout: vi.fn(async () => 'screen dimmed'),
    stopScreenBlackout: vi.fn(async () => 'screen restored'),
  }
}

function createPendingTapStep(): AgentStep {
  return {
    action: { action: 'tap', x: 540, y: 1200 },
    currentApp: 'Chrome',
    deviceState: { app: 'Chrome', packageName: 'com.android.chrome' },
    executionAction: { action: 'tap', x: 540, y: 1200 },
    index: 1,
    modelOutput: '{"action":"tap","x":540,"y":1200}',
    preview: 'tap (540, 1200)',
    screenshot: {
      bytes: new Uint8Array(),
      dataUrl: 'data:image/png;base64,step',
      screen: { width: 1080, height: 2400 },
    },
    timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
  }
}

describe('useAgentRunController', () => {
  it('describes every automatic run terminal status for notifications', () => {
    const copy = APP_COPY['en-US']

    expect(
      createRunEndNotification({ status: 'done', steps: [], finalResponse: 'All done.' }, copy, 3),
    ).toEqual({ status: 'done', title: 'Task complete', detail: 'All done.' })
    expect(createRunEndNotification({ status: 'max_steps', steps: [] }, copy, 3)).toEqual({
      status: 'max_steps',
      title: 'Max steps reached',
      detail: '3 steps',
    })
    expect(createRunEndNotification({ status: 'paused', steps: [] }, copy, 3)).toEqual({
      status: 'paused',
      title: 'Run paused',
    })
    expect(createRunEndNotification({ status: 'stopped', steps: [] }, copy, 3)).toEqual({
      status: 'stopped',
      title: 'Run stopped',
    })
    expect(
      createRunEndNotification(
        { status: 'awaiting_review', steps: [], reason: 'Check this action.' },
        copy,
        3,
      ),
    ).toEqual({
      status: 'awaiting_review',
      title: 'Needs review',
      detail: 'Check this action.',
    })
    expect(
      createRunEndNotification(
        { status: 'awaiting_takeover', steps: [], reason: 'Human needed.' },
        copy,
        3,
      ),
    ).toEqual({
      status: 'awaiting_takeover',
      title: 'Manual takeover requested',
      detail: 'Human needed.',
    })
    expect(
      createRunEndNotification({ status: 'loop_guard', steps: [], reason: 'Repeated tap.' }, copy, 3),
    ).toEqual({
      status: 'loop_guard',
      title: 'Loop guard stopped the run',
      detail: 'Repeated tap.',
    })
  })

  it('notifies that a final answer without checkable values remains unverified', async () => {
    const backend = createDevice()
    const session = createAgentSession('')
    const onRunEndNotification = vi.fn()
    const client: OpenAiClient = {
      completeAction: vi.fn(async () => '{"action":"done","summary":"done"}'),
      completeFinalResponse: vi.fn(async () => 'All done.'),
    }

    const { result } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: createDefaultActionToolRegistry(),
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,abc',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        onRunEndNotification,
        pendingStep: null,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep: vi.fn(),
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )

    await act(async () => {
      await result.current.submitChatMessage('Finish the task.')
    })

    expect(onRunEndNotification).toHaveBeenCalledWith({
      status: 'done',
      title: APP_COPY['en-US'].reviewUnchecked,
      detail: 'All done.',
    })
  })

  it('pauses the active run and resumes without adding another user message', async () => {
    const backend = createDevice()
    const session = createAgentSession('')
    const onRunEndNotification = vi.fn()
    const client: OpenAiClient = {
      completeAction: vi
        .fn()
        .mockResolvedValueOnce('{"action":"tap","x":540,"y":1200}')
        .mockResolvedValueOnce('{"action":"done","summary":"done"}'),
      completeFinalResponse: vi.fn(async () => 'All done.'),
    }
    let pauseCurrentRun: (() => void) | null = null
    let requestedPause = false

    const { result } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: createDefaultActionToolRegistry(),
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,abc',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        onRunEndNotification,
        pendingStep: null,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep: (step) => {
          if (step && !requestedPause) {
            requestedPause = true
            pauseCurrentRun?.()
          }
        },
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )
    pauseCurrentRun = result.current.pauseCurrentRun

    await act(async () => {
      await result.current.submitChatMessage('Tap once.')
    })

    expect(session.status).toBe('paused')
    expect(session.messages.filter((message) => message.role === 'user')).toHaveLength(1)
    expect(onRunEndNotification).toHaveBeenCalledWith({
      status: 'paused',
      title: APP_COPY['en-US'].runPaused,
    })

    await act(async () => {
      await result.current.resumeRun()
    })

    expect(session.status).toBe('done')
    expect(session.messages.filter((message) => message.role === 'user')).toHaveLength(1)
  })

  it('resumes a paused thread that came back from storage after a reload', async () => {
    const backend = createDevice()
    const session = createAgentSession('')
    const store = createMemoryThreadStore()
    const firstClient: OpenAiClient = {
      completeAction: vi
        .fn()
        .mockResolvedValueOnce('{"action":"tap","x":540,"y":1200}')
        .mockResolvedValueOnce('{"action":"done","summary":"done"}'),
      completeFinalResponse: vi.fn(async () => 'All done.'),
    }
    let pauseCurrentRun: (() => void) | null = null
    let requestedPause = false

    const { result } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: createDefaultActionToolRegistry(),
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client: firstClient,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,abc',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        pendingStep: null,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep: (step) => {
          if (step && !requestedPause) {
            requestedPause = true
            pauseCurrentRun?.()
          }
        },
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )
    pauseCurrentRun = result.current.pauseCurrentRun

    await act(async () => {
      await result.current.submitChatMessage('Tap once.')
    })
    expect(session.status).toBe('paused')

    // Persist and read back through the store: a reload gets a fresh object
    // graph, so anything only held in memory would not survive this.
    await store.save(session)
    const restored = await store.load(session.id)
    expect(restored).not.toBeNull()
    expect(restored?.status).toBe('paused')
    // The reload path runs this on every restored thread. A paused run must not
    // be mistaken for an interrupted one, or the resume button never comes back.
    expect(recoverInterruptedThread(restored!)).toBe(false)
    expect(restored?.status).toBe('paused')
    const turnsBefore = restored?.turns.length ?? 0
    expect(turnsBefore).toBeGreaterThan(0)

    // A second hook with the restored thread is the page after the reload.
    const reloadedClient: OpenAiClient = {
      completeAction: vi.fn(async () => '{"action":"done","summary":"done"}'),
      completeFinalResponse: vi.fn(async () => 'Finished.'),
    }
    const { result: reloaded } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: createDefaultActionToolRegistry(),
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client: reloadedClient,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,abc',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: restored!.id,
        ensureSession: () => restored!,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        pendingStep: null,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep: vi.fn(),
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )

    await act(async () => {
      await reloaded.current.resumeRun()
    })

    expect(restored?.status).toBe('done')
    // Exactly one more turn: the resumed run continues the thread rather than
    // replaying the tap it had already executed.
    expect(restored?.turns.length).toBe(turnsBefore + 1)
    expect(restored?.messages.filter((message) => message.role === 'user')).toHaveLength(1)
  })

  it('reports a pending pause while the in-flight step is still finishing', async () => {
    const backend = createDevice()
    const session = createAgentSession('')
    let releaseModel: (value: string) => void = () => {}
    const client: OpenAiClient = {
      completeAction: vi.fn(
        () =>
          new Promise<string>((resolve) => {
            releaseModel = resolve
          }),
      ),
      completeFinalResponse: vi.fn(async () => 'ok'),
    }

    const { result } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: createDefaultActionToolRegistry(),
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,abc',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        pendingStep: null,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep: vi.fn(),
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )

    // No automatic run in flight: the click must not claim a pause is pending.
    act(() => result.current.pauseCurrentRun())
    expect(result.current.runPausing).toBe(false)

    let runPromise: Promise<void> = Promise.resolve()
    act(() => {
      runPromise = result.current.submitChatMessage('Tap once.')
    })
    // Let the loop reach the model call, then pause mid-step.
    await act(async () => {
      await Promise.resolve()
    })
    act(() => result.current.pauseCurrentRun())
    expect(result.current.runPausing).toBe(true)

    // A second click while the request is pending must change nothing.
    act(() => result.current.pauseCurrentRun())
    expect(result.current.runPausing).toBe(true)

    await act(async () => {
      releaseModel('{"action":"tap","x":540,"y":1200}')
      await runPromise
    })

    expect(session.status).toBe('paused')
    expect(result.current.runPausing).toBe(false)
  })

  it('classifies a thrown run failure on the thread status event', async () => {
    const backend = createDevice()
    const session = createAgentSession('')
    const client: OpenAiClient = {
      completeAction: vi.fn(async () => {
        throw new OpenAiClientError('model transport failed')
      }),
    }

    const { result } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: createDefaultActionToolRegistry(),
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,abc',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        pendingStep: null,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep: vi.fn(),
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )

    await act(async () => {
      await expect(result.current.submitChatMessage('Fail the task.')).rejects.toThrow(
        'model transport failed',
      )
    })

    const event = [...session.events]
      .reverse()
      .find((candidate) => candidate.type === 'status_change')
    expect(event && 'failureClass' in event ? event.failureClass : undefined).toBe('model_transport')
  })

  it('dims and restores the Android screen around automatic control when enabled', async () => {
    const backend = createDevice()
    const session = createAgentSession('')
    const client: OpenAiClient = {
      completeAction: vi.fn(async () => '{"action":"done","summary":"done"}'),
      completeFinalResponse: vi.fn(async () => 'All done.'),
    }

    const { result } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: createDefaultActionToolRegistry(),
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,abc',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        pendingStep: null,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: true,
        secrets: [],
        setError: vi.fn(),
        setPendingStep: vi.fn(),
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )

    await act(async () => {
      await result.current.submitChatMessage('Finish the task.')
    })

    const startScreenBlackout = vi.mocked(backend.startScreenBlackout!)
    const stopScreenBlackout = vi.mocked(backend.stopScreenBlackout!)
    const screenshot = vi.mocked(backend.screenshot)
    const completeFinalResponse = vi.mocked(client.completeFinalResponse!)

    expect(startScreenBlackout).toHaveBeenCalledTimes(1)
    expect(stopScreenBlackout).toHaveBeenCalledTimes(1)
    expect(startScreenBlackout.mock.invocationCallOrder[0]!).toBeLessThan(
      screenshot.mock.invocationCallOrder[0]!,
    )
    expect(stopScreenBlackout.mock.invocationCallOrder[0]!).toBeGreaterThan(
      completeFinalResponse.mock.invocationCallOrder[0]!,
    )
  })

  it('clears the pending automatic action before refreshing the displayed screenshot', async () => {
    const backend = createDevice()
    const session = createAgentSession('')
    const setPendingStep = vi.fn()
    const refreshDisplayedSnapshot = vi.fn(async () => ({
      deviceState: { app: 'Chrome' },
      screenshot: {
        bytes: new Uint8Array(),
        dataUrl: 'data:image/png;base64,after-tap',
        screen: { width: 1080, height: 2400 },
      },
    }))
    const client: OpenAiClient = {
      completeAction: vi
        .fn()
        .mockResolvedValueOnce('{"action":"tap","x":540,"y":1200}')
        .mockResolvedValueOnce('{"action":"done","summary":"done"}'),
      completeFinalResponse: vi.fn(async () => 'All done.'),
    }

    const { result } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: createDefaultActionToolRegistry(),
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot,
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        pendingStep: null,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep,
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )

    await act(async () => {
      await result.current.submitChatMessage('Tap once.')
    })

    const firstClearOrder = setPendingStep.mock.invocationCallOrder.find(
      (_order, index) => setPendingStep.mock.calls[index]?.[0] === null,
    )

    expect(setPendingStep).toHaveBeenCalledWith(expect.objectContaining({ preview: 'tap (540, 1200)' }))
    expect(firstClearOrder).toBeLessThan(refreshDisplayedSnapshot.mock.invocationCallOrder[0]!)
  })

  it('keeps automatic coordinate action previews visible for two seconds before executing', async () => {
    vi.useFakeTimers()
    const backend = createDevice()
    const session = createAgentSession('')
    const setPendingStep = vi.fn()
    const client: OpenAiClient = {
      completeAction: vi
        .fn()
        .mockResolvedValueOnce('{"action":"tap","x":540,"y":1200}')
        .mockResolvedValueOnce('{"action":"done","summary":"done"}'),
      completeFinalResponse: vi.fn(async () => 'All done.'),
    }

    const { result } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: createDefaultActionToolRegistry(),
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,after-tap',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        pendingStep: null,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep,
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )

    const submitPromise = result.current.submitChatMessage('Tap once.')
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(setPendingStep).toHaveBeenCalledWith(expect.objectContaining({ preview: 'tap (540, 1200)' }))
    expect(backend.execute).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(1999)
      await Promise.resolve()
    })
    expect(backend.execute).not.toHaveBeenCalled()

    await act(async () => {
      vi.advanceTimersByTime(1)
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(backend.execute).toHaveBeenCalledTimes(1)

    await act(async () => {
      await submitPromise
    })
  })

  it('queues composer submissions while busy and sends them after the current task finishes', async () => {
    const backend = createDevice()
    const session = createAgentSession('Current task')
    const addLog = vi.fn()
    const syncConversation = vi.fn()
    const client: OpenAiClient = {
      completeAction: vi.fn(async () => '{"action":"done","summary":"queued task done"}'),
      completeFinalResponse: vi.fn(async () => 'Queued task complete.'),
    }
    let busyTask: BusyTask | null = { id: 'run-agent', label: 'Run agent', startedAt: 1 }

    const { result, rerender } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: createDefaultActionToolRegistry(),
        addLog,
        appCards: createDefaultAppCards(),
        backend,
        busyTask,
        canRunAgent: true,
        client,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,abc',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        pendingStep: null,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep: vi.fn(),
        streamResponses: false,
        syncConversation,
        unrestrictedMode: false,
      }),
    )

    await act(async () => {
      await result.current.submitChatMessage('Run this after the current task.')
    })
    expect(result.current.queuedChatMessageCount).toBe(1)
    expect(session.messages.map((message) => message.content)).toEqual(['Current task'])
    expect(client.completeAction).not.toHaveBeenCalled()
    expect(addLog).toHaveBeenCalledWith({
      tone: 'info',
      title: APP_COPY['en-US'].userMessageQueued,
      detail: 'Run this after the current task.',
    })

    busyTask = null
    rerender()

    await waitFor(() => expect(client.completeAction).toHaveBeenCalledTimes(1))
    expect(session.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'user',
          content: 'Run this after the current task.',
        }),
      ]),
    )
    expect(session.pendingUserMessages).toEqual([])
  })

  it('aborts an in-flight manual step when the run is stopped', async () => {
    const backend = createDevice()
    const session = createAgentSession('')
    const registry = createDefaultActionToolRegistry()
    const captured: { signal?: AbortSignal } = {}

    vi.spyOn(registry, 'execute').mockImplementation(async (_action, context) => {
      captured.signal = context.signal
      await new Promise<void>((resolve) => {
        if (context.signal?.aborted) {
          resolve()
          return
        }
        context.signal?.addEventListener('abort', () => resolve(), { once: true })
      })
      return { toolName: 'tap', success: true, summary: 'Stopped before the device command.' }
    })

    const pendingStep: AgentStep = {
      action: { action: 'tap', x: 540, y: 1200 },
      currentApp: 'Chrome',
      deviceState: { app: 'Chrome', packageName: 'com.android.chrome' },
      executionAction: { action: 'tap', x: 540, y: 1200 },
      index: 1,
      modelOutput: '{"action":"tap","x":540,"y":1200}',
      preview: 'tap (540, 1200)',
      screenshot: {
        bytes: new Uint8Array(),
        dataUrl: 'data:image/png;base64,step',
        screen: { width: 1080, height: 2400 },
      },
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
    }

    const client: OpenAiClient = {
      completeAction: vi.fn(),
      completeFinalResponse: vi.fn(async () => 'All done.'),
    }

    const { result } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: registry,
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client,
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,after-stop',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        pendingStep,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep: vi.fn(),
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )

    await act(async () => {
      const pending = result.current.executePendingStep()
      await waitFor(() => expect(captured.signal).toBeDefined())
      result.current.stopCurrentRun()
      await pending
    })

    expect(captured.signal?.aborted).toBe(true)
  })

  it('records the confirmed pending step commands and classification', async () => {
    const backend = createDevice()
    const session = createAgentSession('')
    const registry = createDefaultActionToolRegistry()

    vi.spyOn(registry, 'execute').mockImplementation(async (_action, context) => {
      context.onDeviceCommand?.(['input', 'tap', '540', '1200'])
      return {
        toolName: 'tap',
        success: false,
        summary: 'Tap failed: device disconnected.',
        failureKind: 'device_io',
        safetyDecision: 'take_over',
      }
    })

    const pendingStep = createPendingTapStep()
    const runId = beginThreadRun(session, { modelConfig: { model: 'm' }, actionProtocol: 'webdroid_json' }).runId
    pendingStep.runId = runId
    const turn = startThreadTurn(session, {
      runId,
      index: 1,
      task: session.task,
      promptContext: '',
      deviceSnapshot: {
        currentApp: pendingStep.currentApp,
        deviceState: pendingStep.deviceState,
        screenshot: pendingStep.screenshot,
      },
      modelOutput: pendingStep.modelOutput,
      action: pendingStep.action,
      executionAction: pendingStep.executionAction,
      preview: pendingStep.preview,
      timing: { ...pendingStep.timing },
    })
    pendingStep.turnId = turn.id

    const { result } = renderHook(() =>
      useAgentRunController({
        actionProtocol: 'webdroid_json',
        actionToolRegistry: registry,
        addLog: vi.fn(),
        appCards: createDefaultAppCards(),
        backend,
        busyTask: null,
        canRunAgent: true,
        client: { completeAction: vi.fn(), completeFinalResponse: vi.fn(async () => 'All done.') },
        copy: APP_COPY['en-US'],
        customTools: [],
        device: {
          applyDeviceSnapshot: vi.fn(),
          confirmSensitiveAction: vi.fn(() => true),
          refreshDisplayedSnapshot: vi.fn(async () => ({
            deviceState: { app: 'Chrome' },
            screenshot: {
              bytes: new Uint8Array(),
              dataUrl: 'data:image/png;base64,after-tap',
              screen: { width: 1080, height: 2400 },
            },
          })),
        },
        activeThreadId: session.id,
        ensureSession: () => session,
        maxSteps: 3,
        memoryEnabled: false,
        memoryItems: [],
        modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
        onMemoryItem: vi.fn(),
        pendingStep,
        runTask: async (_id, _label, action) => {
          await action()
        },
        screenBlackoutDuringAutoControl: false,
        secrets: [],
        setError: vi.fn(),
        setPendingStep: vi.fn(),
        streamResponses: false,
        syncConversation: vi.fn(),
        unrestrictedMode: false,
      }),
    )

    await act(async () => {
      await result.current.executePendingStep()
    })

    expect(session.turns[0].deviceCommands).toEqual([['input', 'tap', '540', '1200']])
    expect(session.turns[0].failureClass).toBe('device_io')
    expect(session.turns[0].safetyDecision).toBe('take_over')
    expect(session.events.at(-1)).toMatchObject({
      type: 'status_change',
      status: 'awaiting_takeover',
      failureClass: 'device_io',
    })
  })
})

function runHarness() {
  const backend = createDevice()
  const session = createAgentSession('')
  const completeAction = vi.fn(async () => '{"action":"done","summary":"Finished"}')
  const setPendingStep = vi.fn()
  const input: Parameters<typeof useAgentRunController>[0] = {
    actionProtocol: 'webdroid_json',
    actionToolRegistry: createDefaultActionToolRegistry(),
    activeThreadId: session.id,
    addLog: vi.fn(),
    appCards: createDefaultAppCards(),
    backend,
    busyTask: null,
    canRunAgent: true,
    client: { completeAction },
    copy: APP_COPY['en-US'],
    customTools: [],
    device: {
      applyDeviceSnapshot: vi.fn(),
      confirmSensitiveAction: vi.fn(() => true),
      refreshDisplayedSnapshot: vi.fn(async () => ({
        deviceState: { app: 'Chrome' },
        screenshot: createPendingTapStep().screenshot,
      })),
    },
    ensureSession: () => session,
    maxSteps: 3,
    memoryEnabled: false,
    memoryItems: [],
    modelConfig: { baseUrl: 'https://api.example.com/v1', apiKey: 'key', model: 'm' },
    onMemoryItem: vi.fn(),
    pendingStep: null,
    runTask: async (_id, _label, action) => action(),
    screenBlackoutDuringAutoControl: false,
    secrets: [],
    setError: vi.fn(),
    setPendingStep,
    streamResponses: false,
    syncConversation: vi.fn(),
    unrestrictedMode: false,
  }
  const hook = renderHook(() => useAgentRunController(input))
  return { ...hook, backend, input, session, completeAction, setPendingStep }
}

describe('run lifecycle boundaries', () => {
  const busy: BusyTask = { id: 'run-agent', label: 'Run agent', startedAt: 1 }

  it('waits for the initial durable claim before persisting a supplement', async () => {
    const { result, input, rerender, session, completeAction } = runHarness()
    let release!: () => void
    const claimSave = new Promise<void>(resolve => { release = resolve })
    input.syncConversation = vi.fn(purpose => purpose === 'claim_exchange' ? claimSave : undefined)
    rerender()
    let run!: Promise<void>
    act(() => { run = result.current.submitChatMessage('First task') })
    await waitFor(() => expect(input.syncConversation).toHaveBeenCalledWith('claim_exchange', expect.anything()))
    let supplement!: Promise<void>
    act(() => { supplement = result.current.submitChatMessage('Extra detail', 'supplement', session.currentRunId) })
    expect(session.messages.map(({ content }) => content)).toEqual(['First task'])
    release()
    await act(async () => { await Promise.all([run, supplement]) })
    expect(session.messages.map(({ content }) => content)).toContain('Extra detail')
    expect(input.syncConversation).toHaveBeenCalledWith(undefined)
    expect(completeAction).toHaveBeenCalledOnce()
  })

  it('does not let a supplement write survive a failed initial task claim', async () => {
    const { result, input, rerender, session, completeAction } = runHarness()
    let reject!: (error: Error) => void
    let previous: typeof session | undefined
    input.syncConversation = vi.fn((purpose, snapshot) => {
      if (purpose === 'claim_exchange') {
        previous = snapshot as typeof session
        return new Promise<void>((_resolve, fail) => { reject = fail })
      }
    })
    rerender()
    let run!: Promise<void>
    act(() => { run = result.current.submitChatMessage('First task') })
    await waitFor(() => expect(input.syncConversation).toHaveBeenCalledOnce())
    let supplement!: Promise<void>
    act(() => { supplement = result.current.submitChatMessage('Extra detail', 'supplement', session.currentRunId) })
    expect(input.syncConversation).toHaveBeenCalledOnce()
    await act(async () => {
      if (previous) Object.assign(session, previous)
      reject(new Error('Storage full'))
      await Promise.all([run, supplement])
    })
    expect(session.status).toBe('idle')
    expect(session.messages.map(({ content }) => content)).not.toContain('Extra detail')
    expect(result.current.supplements.at(-1)).toMatchObject({ message: 'Extra detail', status: 'unapplied' })
    expect(input.syncConversation).toHaveBeenCalledOnce()
    expect(completeAction).not.toHaveBeenCalled()
  })

  it('serializes messages submitted before the busy state renders and drains the whole queue', async () => {
    const { result, session, completeAction } = runHarness()
    await act(async () => {
      const first = result.current.submitChatMessage('First')
      await result.current.submitChatMessage('Second')
      await result.current.submitChatMessage('Third')
      expect(session.messages.map((message) => message.content)).toEqual(['First'])
      await first
    })
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(3))
    expect(result.current.queuedChatMessageCount).toBe(0)
    expect(session.messages.map(({ role }) => role)).toEqual([
      'user', 'assistant', 'user', 'assistant', 'user', 'assistant',
    ])
    expect(session.messages.filter(({ role }) => role === 'user').map(({ content }) => content))
      .toEqual(['First', 'Second', 'Third'])
  })

  it('discards queued work on stop, even while the previous run is still settling', async () => {
    const { input, result, rerender, session, completeAction } = runHarness()
    input.busyTask = busy
    rerender()
    await act(async () => result.current.submitChatMessage('Later'))
    act(() => result.current.stopCurrentRun())
    input.busyTask = null
    rerender()
    expect(result.current.queuedChatMessageCount).toBe(0)
    expect(completeAction).not.toHaveBeenCalled()
    expect(session.messages).toHaveLength(0)
  })

  it('keeps queued work paused until a ready device resumes the original task', async () => {
    const { input, result, rerender, session, completeAction, backend } = runHarness()
    input.busyTask = busy
    rerender()
    await act(async () => result.current.submitChatMessage('Later'))
    session.status = 'paused'
    input.busyTask = null
    rerender()
    expect(result.current.queuedChatMessageCount).toBe(1)
    input.canRunAgent = false
    rerender()
    await act(async () => result.current.resumeRun())
    expect(backend.screenshot).not.toHaveBeenCalled()
    expect(session.status).toBe('paused')
    input.canRunAgent = true
    rerender()
    await act(async () => result.current.resumeRun())
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(2))
    expect(result.current.queuedChatMessageCount).toBe(0)
  })

  it.each(['manual', 'automatic'])('revokes the old screen before a %s write even when reading its result fails', async (mode) => {
    const { result, input, backend, completeAction, rerender } = runHarness()
    const invalidate = vi.fn()
    input.device.invalidateInteractiveFrame = invalidate
    vi.mocked(backend.execute).mockImplementationOnce(async () => {
      expect(invalidate).toHaveBeenCalledTimes(1)
      return 'executed'
    })
    vi.mocked(input.device.refreshDisplayedSnapshot).mockRejectedValueOnce(new Error('capture failed'))
    if (mode === 'manual') input.pendingStep = createPendingTapStep()
    else completeAction.mockResolvedValueOnce('{"action":"back"}')
    rerender()
    await act(async () => {
      const run = mode === 'manual'
        ? result.current.executePendingStep()
        : result.current.submitChatMessage('Go back')
      await expect(run).rejects.toThrow('capture failed')
    })
    expect(invalidate).toHaveBeenCalledTimes(1)
    expect(backend.execute).toHaveBeenCalledTimes(1)
  })

  it('keeps stopping true until cleanup finishes and cancels the pending refresh', async () => {
    const { result, backend, input, completeAction, rerender, session } = runHarness()
    let releaseCleanup!: (summary: string) => void
    input.screenBlackoutDuringAutoControl = true
    vi.mocked(backend.stopScreenBlackout!).mockImplementationOnce(() =>
      new Promise<string>((resolve) => { releaseCleanup = resolve }),
    )
    completeAction.mockResolvedValueOnce('{"action":"back"}')
    const refresh = vi.mocked(input.device.refreshDisplayedSnapshot)
    refresh.mockImplementationOnce((signal) => new Promise((_resolve, reject) => {
      signal?.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')))
    }))
    rerender()
    let run!: Promise<void>
    act(() => { run = result.current.submitChatMessage('Go back') })
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1))
    act(() => result.current.stopCurrentRun())
    await waitFor(() => expect(backend.stopScreenBlackout).toHaveBeenCalledTimes(1))
    expect(refresh.mock.calls[0]?.[0]?.aborted).toBe(true)
    expect(result.current.runStopping).toBe(true)
    expect(session.status).toBe('stopped')
    expect(session.turns[0]?.success).toBe(true)
    await act(async () => {
      releaseCleanup('Screen restored')
      await run
    })
    expect(result.current.runStopping).toBe(false)
    expect(completeAction).toHaveBeenCalledTimes(1)
  })

  it('does not leave a failed manual step running or executable', async () => {
    const { input, result, rerender, session, setPendingStep } = runHarness()
    input.pendingStep = createPendingTapStep()
    vi.spyOn(input.actionToolRegistry, 'execute').mockRejectedValueOnce(new Error('Disconnected'))
    rerender()
    await act(async () => {
      await expect(result.current.executePendingStep()).rejects.toThrow('Disconnected')
    })
    expect(session.status).toBe('error')
    expect(setPendingStep).toHaveBeenLastCalledWith(null)
    expect(input.device.refreshDisplayedSnapshot).not.toHaveBeenCalled()
  })

  it('consumes the original manual plan once even if its callback runs again before React clears it', async () => {
    const { input, result, rerender, backend, session } = runHarness()
    const source = createPendingTapStep()
    input.pendingStep = source
    rerender()
    const execute = result.current.executePendingStep
    await act(async () => { await execute(); await execute() })
    expect(backend.execute).toHaveBeenCalledTimes(1)
    expect(session.history).toHaveLength(1)
    expect(source.executionResult).toBeUndefined()
  })

  it.each(['manual', 'automatic'])('prevents resuming a %s write after a lost receipt, including after reload', async (mode) => {
    const { input, result, rerender, session, completeAction, unmount } = runHarness()
    const execute = vi.spyOn(input.actionToolRegistry, 'execute').mockResolvedValue({
      toolName: 'back', success: false, summary: 'Timed out', failureKind: 'device_timeout',
    })
    if (mode === 'manual') {
      input.pendingStep = createPendingTapStep()
      rerender()
      await act(async () => result.current.executePendingStep())
    } else {
      completeAction.mockResolvedValueOnce('{"action":"back"}')
      await act(async () => result.current.submitChatMessage('Go back'))
    }
    expect(session.events.at(-1)).toMatchObject({ status: 'awaiting_review', failureClass: 'device_write_unknown' })
    const saved = createMemoryThreadStore()
    await saved.save(session)
    unmount()
    const loaded = (await saved.load(session.id))!
    const { result: restored } = renderHook(() => useAgentRunController({ ...input, pendingStep: null, ensureSession: () => loaded }))
    await act(async () => restored.current.resumeRun())
    expect(loaded.status).toBe('awaiting_review')
    expect(loaded.runs).toHaveLength(1)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(completeAction).toHaveBeenCalledTimes(mode === 'manual' ? 0 : 1)
  })

  it.each(['manual', 'automatic'])('waits for the %s write checkpoint and clears it after acknowledgement', async (mode) => {
    const { input, result, rerender, session, backend, completeAction } = runHarness()
    let finishSave!: () => void
    const saving = new Promise<void>((resolve) => { finishSave = resolve })
    input.syncConversation = () => session.runs?.at(-1)?.pendingWrite ? saving : undefined
    if (mode === 'manual') input.pendingStep = createPendingTapStep()
    else completeAction.mockResolvedValueOnce('{"action":"back"}')
    rerender()
    let run!: Promise<void>
    act(() => {
      run = mode === 'manual' ? result.current.executePendingStep() : result.current.submitChatMessage('Go back')
    })
    await waitFor(() => expect(session.runs?.at(-1)?.pendingWrite).toBe(true))
    expect(backend.execute).not.toHaveBeenCalled()
    await act(async () => {
      finishSave()
      await run
    })
    expect(backend.execute).toHaveBeenCalledTimes(1)
    expect(session.runs?.at(-1)?.pendingWrite).toBeUndefined()
  })

  it.each([
    ['manual', 'zh-CN'], ['automatic', 'en-US'],
  ] as const)('pauses a %s write before dispatch when saving fails (%s)', async (mode, locale) => {
    const { input, result, rerender, session, backend, completeAction } = runHarness()
    input.copy = APP_COPY[locale]
    input.syncConversation = async (purpose) => {
      if (purpose === 'before_device_write') throw new Error('Quota exceeded')
    }
    if (mode === 'manual') input.pendingStep = createPendingTapStep()
    else completeAction.mockResolvedValueOnce('{"action":"back"}')
    rerender()
    await act(async () => mode === 'manual'
      ? result.current.executePendingStep()
      : result.current.submitChatMessage('Go back'))
    expect(backend.execute).not.toHaveBeenCalled()
    expect(completeAction).toHaveBeenCalledTimes(mode === 'manual' ? 0 : 1)
    expect(session.status).toBe('paused')
    expect(session.events.at(-1)).toMatchObject({
      type: 'status_change', status: 'paused', message: input.copy.writeCheckpointFailed,
    })
    expect(session.runs?.at(-1)?.pendingWrite).toBeUndefined()
  })

  it.each(['manual', 'automatic', 'timeout'])('blocks replay after reload before the final status (%s)', async (mode) => {
    const { input, result, rerender, backend, session, completeAction, unmount } = runHarness()
    const store = createMemoryThreadStore()
    // Retain exactly the last published state at dispatch, or just after a lost receipt.
    let dispatched = false
    input.syncConversation = () => {
      const failed = session.status === 'running' && session.turns.at(-1)?.status === 'failed'
      if (mode === 'timeout' ? failed : !dispatched) return store.save(session)
    }
    vi.mocked(backend.execute).mockImplementationOnce(async () => {
      dispatched = true
      if (mode === 'timeout') throw new DeviceBackendError('No receipt', 'timeout')
      return 'executed'
    })
    if (mode === 'manual') {
      session.task = 'Tap once'
      input.pendingStep = createPendingTapStep()
    } else {
      completeAction.mockResolvedValueOnce('{"action":"back"}')
    }
    rerender()
    await act(async () => mode === 'manual'
      ? result.current.executePendingStep()
      : result.current.submitChatMessage('Go back'))
    unmount()
    const loaded = (await store.load(session.id))!
    expect(loaded?.status).toBe('running')
    expect(recoverInterruptedThread(loaded)).toBe(true)
    if (mode === 'timeout') {
      expect(loaded.turns.at(-1)).toMatchObject({ failureClass: 'device_timeout', executionResult: 'No receipt' })
    }
    expect(loaded.events.at(-1)).toMatchObject({ status: 'stopped', failureClass: 'device_write_unknown' })
    const { result: restored } = renderHook(() => useAgentRunController({ ...input, pendingStep: null, ensureSession: () => loaded }))
    completeAction.mockClear()
    await act(async () => restored.current.resumeRun())
    expect(completeAction).not.toHaveBeenCalled()
    expect(backend.execute).toHaveBeenCalledTimes(1)
    expect(loaded.runs).toHaveLength(1)
  })

  it('blocks retry if stopped while waiting for the device to acknowledge a write', async () => {
    const { result, session, backend, completeAction } = runHarness()
    completeAction.mockResolvedValueOnce('{"action":"back"}')
    vi.mocked(backend.execute).mockImplementationOnce((_action, options) => new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')))
    }))
    let run!: Promise<void>
    act(() => { run = result.current.submitChatMessage('Go back') })
    await waitFor(() => expect(backend.execute).toHaveBeenCalledTimes(1))
    await act(async () => {
      result.current.stopCurrentRun()
      await run
    })
    expect(session.events.at(-1)).toMatchObject({ failureClass: 'device_write_unknown' })
    await act(async () => result.current.resumeRun())
    expect(completeAction).toHaveBeenCalledTimes(1)
    expect(backend.execute).toHaveBeenCalledTimes(1)
  })

  it('allows replanning after a reload during confirmation, before the write was dispatched', async () => {
    const { input, result, rerender, session, backend, completeAction, unmount } = runHarness()
    const store = createMemoryThreadStore()
    session.task = 'Tap once'
    const step = createPendingTapStep()
    step.action = step.executionAction = { action: 'tap', x: 540, y: 1200, risk: 'sensitive' }
    input.pendingStep = step
    input.syncConversation = () => session.status === 'running' ? store.save(session) : undefined
    input.device.confirmSensitiveAction = vi.fn(() => false)
    rerender()
    await act(async () => result.current.executePendingStep())
    unmount()
    expect(input.device.confirmSensitiveAction).toHaveBeenCalledTimes(1)
    const loaded = (await store.load(session.id))!
    expect(loaded?.status).toBe('running')
    expect(recoverInterruptedThread(loaded)).toBe(true)
    expect(loaded.events.at(-1)).not.toMatchObject({ failureClass: 'device_write_unknown' })
    const { result: restored } = renderHook(() => useAgentRunController({ ...input, pendingStep: null, ensureSession: () => loaded }))
    await act(async () => restored.current.resumeRun())
    expect(completeAction).toHaveBeenCalledTimes(1)
    expect(backend.execute).not.toHaveBeenCalled()
    expect(loaded.status).toBe('done')
  })

  it.each([
    ['awaiting_review', 'resumeAfterReviewMessage'], ['awaiting_takeover', 'resumeAfterTakeoverMessage'],
    ['stopped', 'continueAfterStopMessage'], ['error', 'retryAfterErrorMessage'],
  ] as const)('resumes the same task from %s with a new run and retained evidence', async (status, key) => {
    const { input, result, session, completeAction } = runHarness()
    const taskId = session.taskId
    session.task = 'Read the ticket price'
    session.taskEvidence = [{ kind: 'screen', id: 1, text: 'Ticket 320 元', step: 1 }]
    beginThreadRun(session, { modelConfig: input.modelConfig })
    recordThreadStatus(session, status, '', status === 'stopped' ? { failureClass: 'aborted' } : {})
    completeAction.mockResolvedValueOnce('{"action":"done","summary":"320 元"}')
    await act(async () => result.current.resumeRun())
    expect(session.runs?.map((run) => run.taskId)).toEqual([taskId, taskId])
    expect(session.messages[0]?.content).toBe(input.copy[key])
    expect(session.task).toBe('Read the ticket price')
    expect(session.turns.at(-1)?.review?.verified).toBe(true)
  })

  it.each(['zh-CN', 'en-US'] as const)('publishes a localized %s review for a manual final answer', async (locale) => {
    const { input, result, rerender, session } = runHarness()
    input.copy = APP_COPY[locale]
    input.onRunEndNotification = vi.fn()
    session.task = "Only return today's step count."
    const step = createPendingTapStep()
    step.action = step.executionAction = { action: 'done', summary: '8300' }
    step.screenTree = { nodes: [{ index: 0, text: 'Today 5200 steps' }, { index: 1, text: 'Yesterday 8300 steps' }] }
    input.pendingStep = step
    rerender()
    await act(async () => result.current.executePendingStep())
    expect(session.status).toBe('awaiting_review')
    expect(input.onRunEndNotification).toHaveBeenCalledExactlyOnceWith({
      status: 'awaiting_review', title: input.copy.stepStatusAwaitingReview, detail: input.copy.reviewMisaligned,
    })
    expect(session.events.at(-1)).toMatchObject({ message: input.copy.reviewMisaligned, reviewKind: 'other' })
  })

  it('never carries the queue into a newly selected thread', async () => {
    const { input, result, rerender, session, completeAction } = runHarness()
    input.busyTask = busy
    rerender()
    await act(async () => result.current.submitChatMessage('First thread only'))
    const other = createAgentSession('New thread')
    input.ensureSession = () => other
    input.activeThreadId = other.id
    input.busyTask = null
    rerender()
    expect(session.messages).toHaveLength(0)
    expect(other.messages).toHaveLength(1)
    expect(completeAction).not.toHaveBeenCalled()
    expect(result.current.queuedChatMessageCount).toBe(0)
  })

  it.each(['connect-device', 'update-history'] as const)('never queues chat behind %s', async (id) => {
    const { input, result, rerender, session } = runHarness()
    input.busyTask = { ...busy, id }
    rerender()
    await act(async () => result.current.submitChatMessage('Wait'))
    expect(result.current.queuedChatMessageCount).toBe(0)
    expect(session.messages).toHaveLength(0)
  })

  it('exposes takeover without a stale execute button or automatic queue restart', async () => {
    const { input, result, rerender, session, completeAction, setPendingStep } = runHarness()
    completeAction.mockResolvedValueOnce('{"action":"take_over","message":"Please help"}')
    let run: Promise<void>
    act(() => { run = result.current.submitChatMessage('First') })
    input.busyTask = busy
    rerender()
    await act(async () => {
      await result.current.submitChatMessage('Second')
      await run
    })
    input.busyTask = null
    rerender()
    expect(session.status).toBe('awaiting_takeover')
    expect(setPendingStep).toHaveBeenLastCalledWith(null)
    expect(completeAction).toHaveBeenCalledTimes(1)
    expect(result.current.queuedChatMessageCount).toBe(1)
  })

  it('does not report a failed automatic action as a success in the log', async () => {
    const { input, result, completeAction, session } = runHarness()
    completeAction.mockResolvedValueOnce('{"action":"back"}')
    vi.spyOn(input.actionToolRegistry, 'execute').mockResolvedValue({
      toolName: 'back', success: false, summary: 'Unavailable', failureKind: 'unknown',
    })
    await act(async () => result.current.submitChatMessage('Back'))
    expect(session.status).toBe('awaiting_review')
    expect(input.addLog).toHaveBeenCalledWith(expect.objectContaining({
      tone: 'error', title: input.copy.failedAction('back'), detail: 'Unavailable',
    }))
  })

  it('cleans up a manual step on a thrown abort and ignores double activation', async () => {
    const { input, result, rerender, session, setPendingStep } = runHarness()
    input.pendingStep = createPendingTapStep()
    const execute = vi.spyOn(input.actionToolRegistry, 'execute').mockImplementation(async () => {
      throw new DOMException('Stopped', 'AbortError')
    })
    rerender()
    await act(async () => {
      const first = result.current.executePendingStep()
      const second = result.current.executePendingStep()
      await Promise.all([first, second])
    })
    expect(execute).toHaveBeenCalledTimes(1)
    expect(session.status).toBe('stopped')
    expect(setPendingStep).toHaveBeenLastCalledWith(null)
    expect(input.device.refreshDisplayedSnapshot).not.toHaveBeenCalled()
  })
})

describe('scoped task messages and interactive requests', () => {
  const phoneA = 'sha256:' + 'a'.repeat(64)
  const phoneB = 'sha256:' + 'b'.repeat(64)
  const question = JSON.stringify({ action: 'interact', message: 'Which train?', options: ['Fast', 'Local'] })
  const takeover = JSON.stringify({ action: 'take_over', message: 'Please sign in.' })

  it('keeps an offline follow-up out of the volatile queue and never dispatches it on reconnect', async () => {
    const { input, result, rerender, completeAction } = runHarness()
    completeAction.mockResolvedValueOnce(takeover)
    await act(async () => result.current.submitChatMessage('Read battery'))
    input.canRunAgent = false
    rerender()
    const receipt = { status: 'unsent' as const }
    await act(() => result.current.submitChatMessage('Keep my text', 'queue', result.current.runId, receipt))
    expect(receipt.status).toBe('unsent')
    expect(result.current.queue.items).toEqual([])
    input.canRunAgent = true
    rerender()
    expect(completeAction).toHaveBeenCalledOnce()
    expect(result.current.exchange).toBeDefined()
  })

  it('does not restore accepted text when the model later fails', async () => {
    const { result, completeAction } = runHarness()
    completeAction.mockRejectedValueOnce(new Error('offline'))
    const receipt = { status: 'unsent' as const }
    await act(async () => {
      await expect(result.current.submitChatMessage('Read battery', undefined, undefined, receipt)).rejects.toThrow('offline')
    })
    expect(receipt.status).toBe('accepted')
  })

  it('keeps question identity through reload and rejects duplicate or stale answers', async () => {
    const { input, result, session, completeAction, unmount, backend } = runHarness()
    completeAction.mockResolvedValueOnce(question).mockResolvedValueOnce(question)
    await act(async () => result.current.submitChatMessage('Find a train'))
    const first = result.current.exchange!
    expect(first).toMatchObject({ kind: 'question', message: 'Which train?', options: ['Fast', 'Local'] })
    const store = createMemoryThreadStore()
    await store.save(session)
    unmount()
    const restored = (await store.load(session.id))!
    const { result: afterReload } = renderHook(() => useAgentRunController({ ...input, ensureSession: () => restored }))
    expect(afterReload.current.exchange).toEqual(first)
    const reply = afterReload.current.resolveExchange
    await act(async () => {
      await reply(first.id, 'handled')
      await reply(first.id, 'answered', ' ')
      await reply(first.id, 'timeout')
    })
    expect(completeAction).toHaveBeenCalledTimes(1)
    await act(async () => {
      await Promise.all([reply(first.id, 'answered', ' Fast '), reply(first.id, 'answered', 'Double click')])
    })
    const second = afterReload.current.exchange!
    expect(second.id).not.toBe(first.id)
    await act(async () => reply(first.id, 'answered', 'Late reply'))
    expect(afterReload.current.exchange).toEqual(second)
    expect(backend.screenshot).toHaveBeenCalledTimes(2)
    expect(restored.messages.filter((entry) => entry.role === 'user').map((entry) => entry.content)).toEqual(['Find a train', 'Fast'])
    expect(restored.turns[0].exchangeOutcome).toBe('answered')
    expect(restored.runs?.map((run) => run.task)).toEqual(['Find a train', 'Find a train'])
    expect(restored.runs?.[0].runId).not.toBe(restored.runs?.[1].runId)
    expect(restored.runs?.[0].taskId).toBe(restored.runs?.[1].taskId)
    expect(restored.messages[1].runId).toBe(restored.runs?.[1].runId)
  })

  it.each(['answer', 'takeover', 'retry'])('checks the original phone after a fresh load before %s', async mode => {
    const { result, rerender, input, unmount, session, completeAction } = runHarness()
    input.deviceKey = phoneA
    rerender()
    completeAction.mockResolvedValueOnce(mode === 'answer' ? question : takeover)
    await act(async () => result.current.submitChatMessage('Open calendar'))
    if (mode === 'retry') recordThreadStatus(session, 'error', 'Retry later')
    const store = createMemoryThreadStore([session])
    unmount()
    const restored = (await store.load(session.id))!
    expect(restored.deviceBinding).toEqual({ key: phoneA, taskId: restored.taskId })
    input.ensureSession = () => restored
    input.deviceKey = phoneB
    input.backend = createDevice()
    const hook = renderHook(() => useAgentRunController(input))
    const retry = async () => {
      const agent = hook.result.current
      if (mode === 'retry') return agent.resumeRun()
      return agent.resolveExchange(agent.exchange!.id, mode === 'answer' ? 'answered' : 'handled', 'Fast')
    }
    await act(async () => { await retry() })
    expect(input.setError).toHaveBeenCalledWith(input.copy.wrongTaskDevice)
    expect(input.backend.screenshot).not.toHaveBeenCalled()
    expect(restored.turns[0].exchangeOutcome).toBeUndefined()
    expect(restored.runs).toHaveLength(1)
    input.deviceKey = phoneA
    hook.rerender()
    await act(async () => { await retry() })
    expect(restored.runs).toHaveLength(2)
    expect(completeAction).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(completeAction.mock.calls)).not.toContain(phoneA)
  })

  it.each(['handled', 'cancelled', 'timeout', 'offline'] as const)('rejects a stale %s in another tab before any phone or model request', async outcome => {
    const { input, result, completeAction, session } = runHarness()
    completeAction.mockResolvedValueOnce(takeover)
    await act(async () => result.current.submitChatMessage('Open calendar'))
    const store = createMemoryThreadStore([session])
    const stale = (await store.load(session.id))!
    const id = result.current.exchange!.id
    await act(async () => { expect(await result.current.resolveExchange(id, 'handled')).toBe(true) })
    await store.save(session)
    const before = await store.load(session.id)
    expect(before?.status).toBe('done')
    const backend = createDevice()
    const save = vi.fn(() => store.save(stale))
    const { result: other } = renderHook(() => useAgentRunController({
      ...input, backend, ensureSession: () => stale, syncConversation: save,
      canRunAgent: outcome !== 'offline', screenBlackoutDuringAutoControl: true,
    }))
    if (outcome === 'timeout') {
      vi.useFakeTimers()
      vi.setSystemTime(other.current.exchange!.expiresAt! + 1)
    }
    await act(async () => {
      expect(await other.current.resolveExchange(id, outcome === 'offline' ? 'handled' : outcome)).toBe(false)
    })
    expect(save).toHaveBeenCalledExactlyOnceWith('claim_exchange')
    expect(input.setError).toHaveBeenCalledWith(input.copy.chatThreadClaimFailed)
    expect(await store.load(session.id)).toEqual(before)
    expect(backend.startScreenBlackout).not.toHaveBeenCalled()
    expect(backend.screenshot).not.toHaveBeenCalled()
    expect(backend.execute).not.toHaveBeenCalled()
    expect(completeAction).toHaveBeenCalledTimes(2)
  })

  it('holds a thread lock until the model finishes and refuses an overlapping takeover without queuing it', async () => {
    const { input, result, completeAction, session } = runHarness()
    completeAction.mockResolvedValueOnce(takeover)
    await act(async () => result.current.submitChatMessage('Check the battery'))
    const id = result.current.exchange!.id
    const stale = (await createMemoryThreadStore([session]).load(session.id))!
    const save = vi.fn()
    const { result: other } = renderHook(() => useAgentRunController({
      ...input, syncConversation: save, ensureSession: () => stale,
    }))
    let held = false
    const request = vi.fn(async (key: string, options: LockOptions, callback: (lock: object | null) => Promise<unknown>) => {
      expect(key).toBe(`webdroid/thread/${session.id}`)
      expect(options.ifAvailable).toBe(true)
      if (held) return callback(null)
      held = true
      try { return await callback({}) } finally { held = false }
    })
    vi.stubGlobal('navigator', { locks: { request } })
    let finish!: (value: string) => void
    completeAction.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    let accepted!: Promise<boolean>
    act(() => { accepted = result.current.resolveExchange(id, 'handled') })
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(2))
    expect(held).toBe(true)
    await act(async () => {
      expect(await other.current.resolveExchange(id, 'handled')).toBe(false)
      expect(await other.current.resolveExchange(id, 'cancelled')).toBe(false)
      finish('{"action":"done","summary":"Done"}')
      expect(await accepted).toBe(true)
    })
    expect(held).toBe(false)
    expect(request).toHaveBeenCalledTimes(3)
    expect(save).not.toHaveBeenCalled()
    expect(other.current.exchange?.id).toBe(id)
    expect(input.setError).toHaveBeenCalledWith(input.copy.chatThreadBusy)
    expect(completeAction).toHaveBeenCalledTimes(2)
  })

  it('blocks a stale manual action on a thread that another tab deleted', async () => {
    const { result, input, session, rerender, backend, setPendingStep } = runHarness()
    session.task = 'Tap once'
    const store = createMemoryThreadStore([session])
    await store.delete(session.id)
    input.pendingStep = createPendingTapStep()
    input.syncConversation = vi.fn(() => store.save(session))
    rerender()
    await act(async () => result.current.executePendingStep())
    expect(input.syncConversation).toHaveBeenCalledExactlyOnceWith('claim_exchange')
    expect(input.setError).toHaveBeenCalledWith(input.copy.chatThreadClaimFailed)
    expect(setPendingStep).toHaveBeenLastCalledWith(null)
    expect(backend.execute).not.toHaveBeenCalled()
    expect(await store.load(session.id)).toBeNull()
  })

  it('honours stop while awaiting the first durable claim, before blackout or planning', async () => {
    const { result, input, rerender, backend, completeAction, session } = runHarness()
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    input.screenBlackoutDuringAutoControl = true
    input.syncConversation = purpose => purpose === 'claim_exchange' ? pending : undefined
    rerender()
    await act(async () => {
      const running = result.current.submitChatMessage('Check the battery')
      result.current.stopCurrentRun()
      release()
      await running
    })
    expect(session.status).toBe('stopped')
    expect(backend.startScreenBlackout).not.toHaveBeenCalled()
    expect(completeAction).not.toHaveBeenCalled()
  })

  it('offers switching back when an anonymous phone is still connected', async () => {
    const { result, input, rerender, completeAction, session } = runHarness()
    const original = `connection:${crypto.randomUUID()}`
    input.deviceKey = original
    rerender()
    completeAction.mockResolvedValueOnce(takeover)
    await act(async () => result.current.submitChatMessage('Open settings'))
    const id = result.current.exchange!.id
    input.deviceKey = phoneB
    input.device.findTaskPhone = key => key === original ? 'phone-1' : undefined
    rerender()
    await act(async () => { expect(await result.current.resolveExchange(id, 'handled')).toBe(false) })
    expect(input.setError).toHaveBeenCalledWith(input.copy.wrongTaskDevice)
    expect(session.turns[0].exchangeOutcome).toBeUndefined()
    input.deviceKey = original
    rerender()
    await act(async () => { expect(await result.current.resolveExchange(id, 'handled')).toBe(true) })
    expect(completeAction).toHaveBeenCalledTimes(2)
  })

  it('keeps a reply pending if another operation wins the busy lock', async () => {
    const { result, rerender, input, completeAction, session } = runHarness()
    completeAction.mockResolvedValueOnce(question)
    await act(async () => result.current.submitChatMessage('Find trains'))
    const id = result.current.exchange!.id
    const runTask = input.runTask
    input.runTask = async () => {}
    rerender()
    await act(async () => { expect(await result.current.resolveExchange(id, 'answered', 'Local')).toBe(false) })
    expect(session.turns[0].exchangeOutcome).toBeUndefined()
    expect(result.current.exchange?.id).toBe(id)
    input.runTask = runTask
    rerender()
    await act(async () => { expect(await result.current.resolveExchange(id, 'answered', 'Local')).toBe(true) })
    expect(session.turns[0].exchangeOutcome).toBe('answered')
    expect(completeAction).toHaveBeenCalledTimes(2)
  })

  it.each(['cancel', 'disconnect', 'different phone', 'timeout', 'confirm'])('validates a legacy takeover upon %s', async mode => {
    const { result, rerender, input, completeAction, session } = runHarness()
    completeAction.mockResolvedValueOnce(takeover)
    await act(async () => result.current.submitChatMessage('Open settings'))
    const controller = new AbortController()
    input.deviceKey = phoneA
    input.connectionSignal = controller.signal
    rerender()
    const id = result.current.exchange!.id
    let pending!: Promise<boolean>
    act(() => { pending = result.current.resolveExchange(id, 'handled') })
    expect(result.current.confirmingPhone).toBe(true)
    expect(await result.current.runAutomationTask('Do something else')).toBe('busy')
    if (mode === 'different phone') {
      input.deviceKey = phoneB
      rerender()
    }
    if (mode === 'disconnect') controller.abort()
    if (mode === 'timeout') {
      vi.useFakeTimers()
      vi.setSystemTime(result.current.exchange!.expiresAt! + 1)
      await act(async () => { await result.current.resolveExchange(id, 'timeout') })
    }
    await act(async () => {
      result.current.settlePhone(mode !== 'cancel')
      expect(await pending).toBe(mode === 'confirm')
    })
    expect(result.current.confirmingPhone).toBe(false)
    expect(session.deviceBinding?.key).toBe(mode === 'confirm' ? phoneA : undefined)
    expect(session.turns[0].exchangeOutcome).toBe(mode === 'confirm' ? 'handled' : mode === 'timeout' ? 'timeout' : undefined)
    expect(completeAction).toHaveBeenCalledTimes(mode === 'confirm' ? 2 : 1)
  })

  it('blocks a reused anonymous picker slot, but allows a new task on this phone', async () => {
    const { result, input, rerender, completeAction, session } = runHarness()
    input.deviceKey = `connection:${crypto.randomUUID()}`
    rerender()
    completeAction.mockResolvedValueOnce(takeover)
    await act(async () => result.current.submitChatMessage('Open settings'))
    recordThreadStatus(session, 'paused')
    input.deviceKey = `connection:${crypto.randomUUID()}`
    rerender()
    await act(async () => result.current.resumeRun())
    expect(input.setError).toHaveBeenCalledWith(input.copy.expiredTaskDevice)
    expect(completeAction).toHaveBeenCalledTimes(1)
    await act(async () => result.current.submitChatMessage('Check storage'))
    expect(session.deviceBinding?.key).toBe(input.deviceKey)
    expect(completeAction).toHaveBeenCalledTimes(2)
  })

  it('keeps a takeover pending on a different phone and continues after switching back', async () => {
    const { result, rerender, input, session, completeAction, backend } = runHarness()
    input.deviceKey = phoneA
    rerender()
    completeAction.mockResolvedValueOnce(takeover)
    await act(async () => result.current.submitChatMessage('Open calendar'))
    const request = result.current.exchange!
    const oldAnswer = result.current.resolveExchange
    input.deviceKey = phoneB
    input.backend = createDevice()
    rerender()
    await act(async () => {
      await oldAnswer(request.id, 'handled')
      await result.current.resolveExchange(request.id, 'handled')
    })
    expect(input.setError).toHaveBeenCalledWith(input.copy.wrongTaskDevice)
    expect(result.current.exchange?.id).toBe(request.id)
    expect(input.backend.screenshot).not.toHaveBeenCalled()
    expect(completeAction).toHaveBeenCalledTimes(1)
    input.backend = backend
    input.deviceKey = phoneA
    rerender()
    await act(async () => result.current.resolveExchange(request.id, 'handled'))
    expect(session.turns[0].exchangeOutcome).toBe('handled')
    expect(completeAction).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(session)).not.toContain('phone-A')
  })

  it('blocks resuming a paused task on a reused adapter but accepts a new task', async () => {
    const { result, rerender, input, session, completeAction } = runHarness()
    input.deviceKey = phoneA
    rerender()
    await act(async () => result.current.submitChatMessage('Open settings'))
    recordThreadStatus(session, 'paused', 'Paused')
    input.deviceKey = phoneB
    rerender()
    await act(async () => result.current.resumeRun())
    expect(completeAction).toHaveBeenCalledTimes(1)
    expect(input.setError).toHaveBeenCalledWith(input.copy.wrongTaskDevice)
    await act(async () => result.current.submitChatMessage('Check storage'))
    expect(completeAction).toHaveBeenCalledTimes(2)
    expect(session.task).toEqual('Check storage')
  })

  it('holds queued work while waiting and starts each independent task with fresh context', async () => {
    const { result, completeAction, session, backend, input } = runHarness()
    completeAction.mockResolvedValueOnce(takeover)
    backend.getScreenTree = vi.fn(async () => ({ nodes: [{ index: 0, text: 'Price 98765' }] }))
    await act(async () => result.current.submitChatMessage('First task'))
    const firstRun = result.current.runId
    const firstTask = session.taskId
    const request = result.current.exchange!
    expect(request.kind).toBe('takeover')
    await act(async () => {
      await result.current.submitChatMessage('Second task', 'queue', firstRun)
      await result.current.resolveExchange(request.id, 'answered', 'wrong kind')
    })
    expect(result.current.queuedChatMessageCount).toBe(1)
    expect(completeAction).toHaveBeenCalledTimes(1)
    backend.getScreenTree = vi.fn(async () => ({ nodes: [] }))
    await act(async () => result.current.resolveExchange(request.id, 'handled'))
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(3))
    expect(session.turns[0].exchangeOutcome).toBe('handled')
    expect(session.runs?.map((run) => run.task)).toEqual(['First task', 'First task', 'Second task'])
    expect(session.runs?.map((run) => run.taskId)).toEqual([firstTask, firstTask, session.taskId])
    expect(session.taskId).not.toBe(firstTask)
    expect(session.taskEvidence?.some((entry) => entry.text.includes('98765'))).toBe(false)
    expect(vi.mocked(input.client.completeAction).mock.calls[2][0].conversation?.map(({ content }) => content)).toEqual(['Second task'])
    expect(taskMessages(session).map(({ role }) => role)).toEqual(['user', 'assistant'])
  })

  it('stores a skipped exchange without authorization and waits for explicit resume offline', async () => {
    const { input, result, rerender, completeAction, session } = runHarness()
    completeAction.mockResolvedValueOnce(takeover)
    await act(async () => result.current.submitChatMessage('Find results'))
    input.canRunAgent = false
    rerender()
    await act(async () => result.current.resolveExchange(result.current.exchange!.id, 'skipped'))
    expect(session.turns[0].exchangeOutcome).toBe('skipped')
    expect(session.messages.at(-1)?.content).toBe(input.copy.exchangeSkippedMessage)
    expect(result.current.exchange).toBeUndefined()
    expect(session.status).toBe('paused')
    expect(completeAction).toHaveBeenCalledTimes(1)
    input.canRunAgent = true
    rerender()
    await act(async () => result.current.resumeRun())
    expect(session.status).toBe('done')
    expect(session.task).toBe('Find results')
  })

  it.each(['cancelled', 'timeout', 'expired reply'] as const)('stops on %s without running queued work', async (outcome) => {
    vi.useFakeTimers()
    const { result, completeAction, session } = runHarness()
    completeAction.mockResolvedValueOnce(question)
    await act(async () => result.current.submitChatMessage('Train'))
    const request = result.current.exchange!
    await act(async () => result.current.submitChatMessage('Next', 'queue', result.current.runId))
    await act(async () => {
      if (outcome === 'timeout') await vi.advanceTimersByTimeAsync(request.expiresAt! - Date.now())
      if (outcome === 'expired reply') vi.setSystemTime(request.expiresAt! + 1)
      if (outcome === 'cancelled') await result.current.resolveExchange(request.id, 'cancelled')
      await result.current.resolveExchange(request.id, 'answered', 'Late')
    })
    expect(session.turns[0].exchangeOutcome).toBe(outcome === 'cancelled' ? 'cancelled' : 'timeout')
    expect(session.status).toBe('stopped')
    expect(result.current.exchange).toBeUndefined()
    expect(result.current.queuedChatMessageCount).toBe(0)
    expect(completeAction).toHaveBeenCalledTimes(1)
    expect(session.messages).toHaveLength(1)
  })

  it('invalidates a pending plan and marks a supplement applied only when the next step consumes it', async () => {
    const { result, input, session, completeAction, backend } = runHarness()
    let release!: (value: string) => void
    completeAction.mockImplementationOnce(() => new Promise<string>((resolve) => { release = resolve }))
    let run!: Promise<void>
    act(() => { run = result.current.submitChatMessage('Find a train') })
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(1))
    const id = result.current.runId
    await act(async () => result.current.submitChatMessage('Today only', 'supplement', id))
    expect(result.current.supplements).toMatchObject([{ message: 'Today only', status: 'received' }])
    await act(async () => {
      release('{"action":"back"}')
      await run
    })
    expect(backend.execute).not.toHaveBeenCalled()
    expect(result.current.supplements).toMatchObject([{ message: 'Today only', status: 'applied', step: 2 }])
    expect(session.pendingUserMessages).toEqual([])
    expect(session.task).toBe('Find a train')
    expect(vi.mocked(input.client.completeAction).mock.calls[1][0].promptContext).toContain('Today only')
    await act(async () => result.current.submitChatMessage('Too late', 'supplement', id))
    expect(result.current.supplements.at(-1)).toMatchObject({ message: 'Too late', status: 'unapplied' })
    expect(session.messages.some(({ content }) => content === 'Too late')).toBe(false)
    expect(completeAction).toHaveBeenCalledTimes(2)
  })

  it('rejects stale run IDs, and excludes queued instructions when a run is stopped', async () => {
    const { result, input, completeAction, session, rerender } = runHarness()
    let release!: (value: string) => void
    completeAction.mockImplementationOnce(() => new Promise<string>((resolve) => { release = resolve }))
    let run!: Promise<void>
    act(() => { run = result.current.submitChatMessage('Original') })
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(1))
    await act(async () => result.current.submitChatMessage('Old run', 'supplement', 'wrong-run'))
    expect(result.current.supplements.at(-1)).toMatchObject({ message: 'Old run', status: 'unapplied' })
    await act(async () => { result.current.stopCurrentRun(); release('{"action":"done","summary":"Done"}'); await run })
    expect(session.messages.some(({ content }) => content === 'Old run')).toBe(false)
    expect(session.pendingUserMessages).toEqual([])
    expect(taskMessages(session).map(({ content }) => content)).toEqual(['Original'])
    input.busyTask = null
    rerender()
    expect(completeAction).toHaveBeenCalledTimes(1)
  })

  it('runs only one manual plan and passes captured refs with a current-plan guard', async () => {
    const { result, input, rerender, session } = runHarness()
    const pending = createPendingTapStep()
    pending.screenTree = { nodes: [{ index: 0, text: 'Button', clickable: true }] }
    pending.screenRefs = new Map([[0, 'e1']])
    pending.elementRefs = new ElementRefStabilizer()
    const runId = beginThreadRun(session, { modelConfig: input.modelConfig, actionProtocol: input.actionProtocol }).runId
    pending.runId = runId
    const execute = vi.spyOn(input.actionToolRegistry, 'execute').mockResolvedValue({ toolName: 'tap', success: true, summary: 'tapped' })
    input.pendingStep = pending
    rerender()
    await act(async () => result.current.executePendingStep())
    expect(execute).toHaveBeenCalledTimes(1)
    expect(execute).toHaveBeenCalledWith(pending.executionAction, expect.objectContaining({
      screenTree: pending.screenTree,
      screenRefs: pending.screenRefs,
      elementRefs: pending.elementRefs,
      isPlanCurrent: expect.any(Function),
    }))
    const context = execute.mock.calls[0][1]!
    expect(context.isPlanCurrent?.()).toBe(false)
    expect(session.status).toBe('idle')
  })
})

describe('queue ownership and editing', () => {
  const busy: BusyTask = { id: 'run-agent', label: 'Planning', startedAt: 1 }

  it.each(['unavailable', 'rejected'])('holds the queue when the browser lock is %s without retrying', async failure => {
    const { result, input, rerender, completeAction, backend } = runHarness()
    const request = vi.fn(async (_id: string, _options: LockOptions, callback: (lock: null) => void) => {
      if (failure === 'rejected') throw new Error('Locks unavailable')
      callback(null)
    })
    vi.stubGlobal('navigator', { locks: { request } })
    input.busyTask = busy
    rerender()
    await act(async () => {
      await result.current.submitChatMessage('First')
      await result.current.submitChatMessage('Second')
    })
    input.busyTask = null
    rerender()
    await waitFor(() => expect(result.current.queue.items[0]?.held).toBe(true))
    rerender()
    expect(result.current.queue.items.map(item => item.message)).toEqual(['First', 'Second'])
    expect(request).toHaveBeenCalledOnce()
    expect(input.syncConversation).not.toHaveBeenCalled()
    expect(input.setError).toHaveBeenLastCalledWith(input.copy.chatQueueHeld)
    expect(backend.screenshot).not.toHaveBeenCalled()
    expect(completeAction).not.toHaveBeenCalled()
  })

  it('restores a failed first save ahead of later submissions until explicitly released', async () => {
    const { result, input, session, rerender, completeAction, backend } = runHarness()
    let reject!: () => void
    input.busyTask = busy
    input.syncConversation = vi.fn().mockImplementationOnce((_purpose, previous) => new Promise<void>((_, fail) => {
      reject = () => {
        Object.assign(session, previous)
        fail(new Error('Storage full'))
      }
    }))
    rerender()
    await act(async () => result.current.submitChatMessage('First'))
    const first = result.current.queue.items[0]
    input.busyTask = null
    rerender()
    await waitFor(() => expect(input.syncConversation).toHaveBeenCalledOnce())
    await act(async () => {
      await result.current.submitChatMessage('Second')
      reject()
    })
    expect(result.current.queue.items).toMatchObject([{ message: 'First', held: true }, { message: 'Second' }])
    expect(result.current.queue.withdraw(first)).toBe(false)
    expect(input.syncConversation).toHaveBeenCalledOnce()
    expect(input.setError).toHaveBeenLastCalledWith(input.copy.chatQueueHeld)
    expect(backend.screenshot).not.toHaveBeenCalled()
    expect(completeAction).not.toHaveBeenCalled()
    act(() => { result.current.queue.edit(result.current.queue.items[0], 'Retry') })
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(2))
    expect(vi.mocked(input.client.completeAction).mock.calls.map(([request]) => request.task)).toEqual(['Retry', 'Second'])
  })

  it.each(['stop', 'disconnect', 'reconnect', 'switch chat'])('does not restore a rejected item after %s', async interruption => {
    const { input, result, rerender, completeAction } = runHarness()
    const connection = new AbortController()
    input.connectionSignal = connection.signal
    input.busyTask = busy
    input.onQueuedMessageUnsent = vi.fn()
    let reject!: () => void
    input.syncConversation = vi.fn(() => new Promise<void>((_, fail) => { reject = () => fail(new Error('Storage full')) }))
    rerender()
    await act(async () => result.current.submitChatMessage('First'))
    input.busyTask = null
    rerender()
    await waitFor(() => expect(input.syncConversation).toHaveBeenCalledOnce())
    if (interruption === 'stop') act(() => result.current.stopCurrentRun())
    if (interruption === 'disconnect') connection.abort()
    if (interruption === 'reconnect') input.connectionSignal = new AbortController().signal
    if (interruption === 'switch chat') {
      const other = createAgentSession('')
      input.activeThreadId = other.id
      input.ensureSession = () => other
    }
    rerender()
    await act(async () => reject())
    expect(result.current.queuedChatMessageCount).toBe(0)
    expect(input.onQueuedMessageUnsent).not.toHaveBeenCalled()
    expect(completeAction).not.toHaveBeenCalled()
  })

  it('holds edits across an idle transition, rejects stale revisions and dispatches only the saved text', async () => {
    const { result, input, rerender, completeAction } = runHarness()
    input.busyTask = busy
    rerender()
    await act(async () => {
      await result.current.submitChatMessage('First')
      await result.current.submitChatMessage('Withdraw this')
    })
    const old = result.current.queue
    act(() => {
      expect(old.hold(old.items[0])).toBe(true)
      expect(old.withdraw(old.items[1])).toBe(true)
      expect(old.edit(old.items[0], 'Stale')).toBe(false)
      expect(old.withdraw(old.items[1])).toBe(false)
    })
    input.busyTask = null
    rerender()
    expect(completeAction).not.toHaveBeenCalled()
    const held = result.current.queue.items[0]
    expect(held.held).toBe(true)
    await act(async () => {
      expect(result.current.queue.edit(held, '   ')).toBe(false)
      expect(result.current.queue.edit(held, ' Updated ')).toBe(true)
      expect(result.current.queue.withdraw(held)).toBe(false)
    })
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(1))
    expect(vi.mocked(input.client.completeAction).mock.calls[0][0].task).toBe('Updated')
    expect(result.current.queue.items).toEqual([])
  })

  it('keeps the queue intact when another operation wins the lock and later submissions cannot bypass held edits', async () => {
    const { result, input, rerender, completeAction } = runHarness()
    input.busyTask = busy
    rerender()
    await act(async () => result.current.submitChatMessage('First'))
    input.runTask = async () => {}
    input.busyTask = null
    rerender()
    const initial = result.current.queue.items[0]
    expect(initial.message).toBe('First')
    act(() => { result.current.queue.hold(initial) })
    input.runTask = async (_id, _label, action) => action()
    rerender()
    await act(async () => result.current.submitChatMessage('Second'))
    expect(result.current.queue.items.map(item => item.message)).toEqual(['First', 'Second'])
    expect(completeAction).not.toHaveBeenCalled()
    await act(async () => { result.current.queue.withdraw(result.current.queue.items[0]) })
    await waitFor(() => expect(completeAction).toHaveBeenCalledOnce())
    expect(vi.mocked(input.client.completeAction).mock.calls[0][0].task).toBe('Second')
  })

  it('can hold a queued task until the user reviews an unverified result', async () => {
    const { result, completeAction } = runHarness()
    act(() => result.current.queue.setVerifyQueue?.(true))
    await act(async () => {
      const first = result.current.submitChatMessage('Unverified')
      await result.current.submitChatMessage('Next')
      await first
    })
    expect(completeAction).toHaveBeenCalledOnce()
    expect(result.current.queue.items[0]).toMatchObject({ message: 'Next', held: true, review: true })
    act(() => { result.current.queue.edit(result.current.queue.items[0], 'Next') })
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(2))
  })

  it('holds tasks queued during final persistence after an unverified result', async () => {
    const { result, input, rerender, session, completeAction } = runHarness()
    act(() => result.current.queue.setVerifyQueue?.(true))
    let release!: () => void
    const save = new Promise<void>(resolve => { release = resolve })
    input.syncConversation = vi.fn(purpose => purpose === undefined && session.status === 'done' ? save : undefined)
    rerender()
    let run!: Promise<void>
    act(() => { run = result.current.submitChatMessage('First') })
    await waitFor(() => expect(completeAction).toHaveBeenCalledOnce())
    await waitFor(() => expect(input.syncConversation).toHaveBeenCalledWith(undefined))
    await act(async () => result.current.submitChatMessage('Next'))
    expect(result.current.queue.items[0]).toMatchObject({ message: 'Next', held: true, review: true })
    release()
    await act(async () => run)
    expect(completeAction).toHaveBeenCalledOnce()
  })

  it('holds a queued task when a manually accepted final answer is unverified', async () => {
    const { input, result, rerender, session, completeAction } = runHarness()
    const step = createPendingTapStep()
    step.action = step.executionAction = { action: 'done', summary: 'Finished' }
    input.pendingStep = step
    session.task = 'Check the page'
    rerender()
    act(() => result.current.queue.setVerifyQueue?.(true))
    await act(async () => {
      const run = result.current.executePendingStep()
      await result.current.submitChatMessage('Wait for my review')
      await run
    })
    expect(session.status).toBe('done')
    expect(completeAction).not.toHaveBeenCalled()
    expect(result.current.queue.items).toMatchObject([{ held: true, review: true }])
  })

  it('does not transfer an old review hold into a later independent run', async () => {
    const { result, backend, completeAction, rerender } = runHarness()
    act(() => result.current.queue.setVerifyQueue?.(true))
    await act(async () => result.current.submitChatMessage('Unverified, with no queue'))
    backend.getScreenTree = vi.fn(async () => ({ nodes: [{ index: 0, text: 'Current battery 81%' }] }))
    completeAction.mockResolvedValueOnce('{"action":"done","summary":"81%"}')
    rerender()
    await act(async () => {
      const run = result.current.submitChatMessage('Check current battery')
      await result.current.submitChatMessage('Next')
      await run
    })
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(3))
    expect(result.current.queue.items).toEqual([])
  })

  it('transfers the review hold when the user withdraws its queued head', async () => {
    const { result, completeAction } = runHarness()
    act(() => result.current.queue.setVerifyQueue?.(true))
    let finish!: (value: string) => void
    completeAction.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    let run!: Promise<void>
    act(() => { run = result.current.submitChatMessage('First') })
    await waitFor(() => expect(completeAction).toHaveBeenCalledOnce())
    await act(async () => {
      await result.current.submitChatMessage('Next')
      await result.current.submitChatMessage('Later')
    })
    await act(async () => { finish('{"action":"done","summary":"Unverified"}'); await run })
    expect(result.current.queue.items).toMatchObject([
      { message: 'Next', held: true, review: true },
      { message: 'Later' },
    ])
    act(() => { result.current.queue.withdraw(result.current.queue.items[0]) })
    expect(result.current.queue.items[0]).toMatchObject({ message: 'Later', held: true, review: true })
    expect(completeAction).toHaveBeenCalledOnce()
  })

  it('does not carry the queue across a reconnect on the same backend', async () => {
    const { input, result, rerender, completeAction } = runHarness()
    input.connectionSignal = new AbortController().signal
    input.busyTask = busy
    rerender()
    await act(() => result.current.submitChatMessage('One phone only'))
    input.connectionSignal = new AbortController().signal
    input.busyTask = null
    rerender()
    expect(result.current.queuedChatMessageCount).toBe(0)
    expect(completeAction).not.toHaveBeenCalled()
  })

  it('never transfers a queued task to a different phone or accepts an obsolete automation call', async () => {
    const { result, input, rerender, completeAction } = runHarness()
    const launch = result.current.runAutomationTask
    input.busyTask = busy
    rerender()
    await act(async () => result.current.submitChatMessage('Original phone'))
    const old = result.current.queue
    input.backend = createDevice()
    input.busyTask = null
    rerender()
    expect(result.current.queue.items).toEqual([])
    expect(old.edit(old.items[0], 'Wrong phone')).toBe(false)
    expect(await launch('Wrong phone')).toBe('busy')
    expect(completeAction).not.toHaveBeenCalled()
  })

  it('edits or withdraws supplements in the transcript and prompt only until the model receives them', async () => {
    const { result, session, completeAction, input, backend } = runHarness()
    let first!: (value: string) => void
    let second!: (value: string) => void
    completeAction.mockImplementationOnce(() => new Promise(resolve => { first = resolve }))
      .mockImplementationOnce(() => new Promise(resolve => { second = resolve }))
    let run!: Promise<void>
    act(() => { run = result.current.submitChatMessage('Check weather') })
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(1))
    await act(async () => {
      await result.current.submitChatMessage('Friday', 'supplement', result.current.runId)
      await result.current.submitChatMessage('Miami', 'supplement', result.current.runId)
    })
    const queue = result.current.queue
    expect(queue.items.map(item => item.kind)).toEqual(['supplement', 'supplement'])
    act(() => {
      expect(queue.edit(queue.items[0], 'Sunday')).toBe(true)
      expect(queue.withdraw(queue.items[0])).toBe(false)
      expect(queue.withdraw(queue.items[1])).toBe(true)
    })
    expect(session.pendingUserMessages.map(item => item.message)).toEqual(['Sunday'])
    expect(session.events.filter(e => e.type === 'user_message').map(e => e.message)).toEqual(['Check weather', 'Sunday'])
    const previous = result.current.queue
    await act(async () => first('{"action":"back"}'))
    await waitFor(() => expect(completeAction).toHaveBeenCalledTimes(2))
    expect(previous.withdraw(previous.items[0])).toBe(false)
    expect(previous.edit(previous.items[0], 'Monday')).toBe(false)
    expect(result.current.queue.items).toEqual([])
    const prompt = vi.mocked(input.client.completeAction).mock.calls[1][0].promptContext
    expect(prompt).toContain('Sunday')
    expect(prompt).not.toMatch(/Friday|Miami|Monday/)
    await act(async () => { second('{"action":"done","summary":"Finished"}'); await run })
    expect(backend.execute).not.toHaveBeenCalled()
    expect(result.current.supplements).toMatchObject([{ status: 'applied', message: 'Sunday' }])
  })
})

describe('automation task receipts', () => {
  it.each(['repair', 'final', 'empty'])('stops a frozen workflow before its %s request', async phase => {
    const { input, result, backend, completeAction, rerender, session } = runHarness()
    let awake = true
    completeAction.mockImplementationOnce(async () => {
      awake = false
      if (phase === 'empty') throw new OpenAiClientError('No assistant content returned by model.')
      return phase === 'repair' ? '{"action":"tap","x":9999,"y":100}' : '{"action":"done","summary":"Finished"}'
    })
    const extra = vi.fn(async () => 'Finished')
    input.client = { completeAction, repairAction: extra, completeFinalResponse: extra }
    rerender()
    await act(async () => expect(await result.current.runAutomationTask('Weather', () => awake)).toBe('paused'))
    expect(session.status).toBe('stopped')
    expect(completeAction).toHaveBeenCalledOnce()
    expect(extra).not.toHaveBeenCalled()
    expect(backend.execute).not.toHaveBeenCalled()
  })

  it.each(['retry', 'fallback', 'proxy'])('rechecks a workflow before sending after %s delay', async phase => {
    const { input, result, backend, rerender, session } = runHarness()
    let awake = true
    const fetcher = vi.fn(async () => {
      awake = false
      return Response.json({}, { status: 503 })
    })
    const router = createModelRouter()
    expect(router.authorize(input.modelConfig, { ...input.modelConfig, model: 'backup' })).toBe(true)
    const primary = createOpenAiClient(fetcher, {
      retryDelaysMs: phase === 'retry' ? [1] : [],
      proxyUrl: phase === 'proxy' ? '/local' : undefined,
      proxyTokenProvider: async () => { awake = false; return undefined },
    })
    const createClient = vi.fn(() => primary)
    input.client = wrapModelClient(primary, { router, createClient })
    rerender()
    await act(async () => expect(await result.current.runAutomationTask('Weather', () => awake)).toBe('paused'))
    expect(session.status).toBe('stopped')
    expect(fetcher).toHaveBeenCalledTimes(phase === 'proxy' ? 0 : 1)
    expect(createClient).not.toHaveBeenCalled()
    expect(backend.execute).not.toHaveBeenCalled()
  })

  it.each(['lock', 'claim', 'capture'])('prevents dispatch if a workflow freezes during %s', async phase => {
    const { result, input, rerender, completeAction, backend } = runHarness()
    let awake = phase !== 'lock'
    input.syncConversation = purpose => { if (phase === 'claim' && purpose === 'claim_exchange') awake = false }
    if (phase === 'capture') vi.mocked(backend.screenshot).mockImplementationOnce(async () => {
      awake = false
      return createPendingTapStep().screenshot
    })
    rerender()
    await act(async () => expect(await result.current.runAutomationTask('Weather', () => awake)).toBe('paused'))
    expect(completeAction).not.toHaveBeenCalled()
    expect(backend.execute).not.toHaveBeenCalled()
    if (phase !== 'capture') expect(backend.screenshot).not.toHaveBeenCalled()
  })

  it('returns done only after a verified result and screen restoration, rejects overlapping launches', async () => {
    const { result, input, backend, completeAction, rerender } = runHarness()
    input.screenBlackoutDuringAutoControl = true
    backend.getScreenTree = vi.fn(async () => ({ nodes: [{ index: 0, text: 'Current battery 81%' }] }))
    completeAction.mockResolvedValueOnce('{"action":"done","summary":"81%"}')
    rerender()
    await act(async () => {
      const launch = result.current.runAutomationTask('Check current battery')
      expect(await result.current.runAutomationTask('Concurrent')).toBe('busy')
      expect(await launch).toBe('done')
      expect(backend.stopScreenBlackout).toHaveBeenCalledOnce()
    })
    expect(completeAction).toHaveBeenCalledOnce()
  })

  it('does not advance past an unverified completion, takeover, or a pending response', async () => {
    const { result, completeAction } = runHarness()
    await act(async () => expect(await result.current.runAutomationTask('Unverifiable task')).toBe('paused'))
    completeAction.mockResolvedValueOnce('{"action":"take_over","message":"Please review"}')
    await act(async () => expect(await result.current.runAutomationTask('Needs help')).toBe('paused'))
    expect(result.current.automationReady).toBe(false)
    expect(await result.current.runAutomationTask('Another task')).toBe('busy')
    expect(completeAction).toHaveBeenCalledTimes(2)
  })

  it('does not reuse a previous success if the busy lock refuses the task or the model fails', async () => {
    const { result, input, rerender, completeAction, session } = runHarness()
    session.status = 'done'
    input.runTask = async () => {}
    rerender()
    expect(await result.current.runAutomationTask('Lost race')).toBe('busy')
    expect(completeAction).not.toHaveBeenCalled()
    input.runTask = async (_id, _title, action) => { await action().catch(() => undefined) }
    completeAction.mockRejectedValueOnce(new Error('Unavailable'))
    rerender()
    await act(async () => expect(await result.current.runAutomationTask('Check battery')).toBe('failed'))
    expect(completeAction).toHaveBeenCalledOnce()
  })

  it('never jumps ahead of queued work or runs while a manual action is awaiting approval', async () => {
    const { input, rerender, result, completeAction } = runHarness()
    input.pendingStep = createPendingTapStep()
    rerender()
    expect(await result.current.runAutomationTask('Blocked by manual step')).toBe('busy')
    input.pendingStep = null
    input.busyTask = { id: 'run-agent', label: 'Agent', startedAt: 0 }
    rerender()
    await act(async () => result.current.submitChatMessage('Original queue'))
    act(() => { result.current.queue.hold(result.current.queue.items[0]) })
    input.busyTask = null
    rerender()
    expect(await result.current.runAutomationTask('Jump')).toBe('busy')
    expect(completeAction).not.toHaveBeenCalled()
  })
})
