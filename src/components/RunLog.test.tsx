// @vitest-environment jsdom
/// <reference types="node" />

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgentThread, recordThreadScreenshot, startThreadTurn, type AgentThread } from '../lib/agentThread'
import { createUnknownDeviceState } from '../lib/deviceState'
import { beginThreadRun, startThreadTask } from '../lib/taskRuns'
import { APP_COPY } from '../lib/appCopy'
import { AppProvider } from './AppContext'
import { RunLog, type LogEntry } from './RunLog'

const screenshotLightboxCss = readFileSync('src/styles/screenshot-lightbox.css', 'utf8')

afterEach(() => {
  cleanup()
})

function addStep(thread: AgentThread, index: number, preview: string) {
  const action = { action: 'back' } as const
  return startThreadTurn(thread, {
    id: `turn-${index}`,
    runId: thread.currentRunId,
    index,
    task: thread.task,
    promptContext: thread.task,
    modelOutput: '{"action":"back"}',
    action,
    executionAction: action,
    preview,
    deviceSnapshot: { currentApp: 'Travel', deviceState: createUnknownDeviceState() },
    timing: { captureMs: 1, currentAppMs: 1, modelMs: 2, parseMs: 1, totalMs: 5 },
    now: 1000 + index * 100,
  })
}

describe('RunLog', () => {
  it('renders a structured empty state when there are no events', () => {
    render(<RunLog logs={[]} onClear={vi.fn()} />)

    expect(screen.getByText('No events yet')).toBeTruthy()
    expect(document.querySelector('.log-empty-state')).toBeTruthy()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Clear' }).disabled).toBe(true)
  })

  it('renders saved screenshot thumbnails and opens them enlarged', () => {
    const logs: LogEntry[] = [
      {
        id: 1,
        time: '10:30:00',
        tone: 'info',
        title: 'Step 1: tap (100, 200)',
        detail: 'model output',
        screenshot: {
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 955, height: 2048 },
        },
      },
    ]

    render(<RunLog logs={logs} onClear={vi.fn()} />)

    const thumbnailSrc =
      screen.getByAltText('Screenshot for Step 1: tap (100, 200)').getAttribute('src') ?? ''
    expect(
      thumbnailSrc === 'data:image/png;base64,abc123' || thumbnailSrc.startsWith('blob:'),
    ).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: /open screenshot/i }))

    expect(screen.getByRole('dialog', { name: /screenshot/i })).toBeTruthy()
    const expandedSrc =
      screen.getByAltText('Expanded screenshot for Step 1: tap (100, 200)').getAttribute('src') ??
      ''
    expect(
      expandedSrc === 'data:image/png;base64,abc123' || expandedSrc.startsWith('blob:'),
    ).toBe(true)
    expect(screen.getByText('955x2048')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: /close screenshot/i }))

    expect(screen.queryByRole('dialog', { name: /screenshot/i })).toBeNull()
  })

  it('zooms the expanded screenshot with the mouse wheel', () => {
    const logs: LogEntry[] = [
      {
        id: 1,
        time: '10:30:00',
        tone: 'info',
        title: 'Step 1: tap (100, 200)',
        screenshot: {
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 955, height: 2048 },
        },
      },
    ]

    render(<RunLog logs={logs} onClear={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /open screenshot/i }))

    const expanded = screen.getByAltText('Expanded screenshot for Step 1: tap (100, 200)')

    fireEvent.wheel(expanded, { deltaY: -100 })
    expect(expanded.style.height).toBe('115%')

    fireEvent.wheel(expanded, { deltaY: 100 })
    expect(expanded.style.height).toBe('100%')
  })

  it('zooms and resets the expanded screenshot with visible controls', () => {
    const logs: LogEntry[] = [
      {
        id: 1,
        time: '10:30:00',
        tone: 'info',
        title: 'Step 1: tap (100, 200)',
        screenshot: {
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 955, height: 2048 },
        },
      },
    ]

    render(<RunLog logs={logs} onClear={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /open screenshot/i }))

    const expanded = screen.getByAltText('Expanded screenshot for Step 1: tap (100, 200)')

    expect(screen.getByLabelText('Screenshot zoom controls')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Zoom in screenshot' }))
    expect(expanded.style.height).toBe('125%')
    expect(screen.getByText('125%')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Zoom out screenshot' }))
    expect(expanded.style.height).toBe('100%')

    fireEvent.click(screen.getByRole('button', { name: 'Zoom out screenshot' }))
    expect(expanded.style.height).toBe('75%')

    fireEvent.click(screen.getByRole('button', { name: 'Reset screenshot zoom' }))
    expect(expanded.style.height).toBe('100%')
  })

  it('wraps screenshot lightbox controls on very narrow screens', () => {
    expect(screenshotLightboxCss).toContain('@media (max-width: 380px)')
    expect(screenshotLightboxCss).toMatch(
      /\.screenshot-modal-header\s*\{[\s\S]*grid-template-columns:\s*minmax\(0,\s*1fr\)/,
    )
    expect(screenshotLightboxCss).toMatch(
      /\.screenshot-modal-toolbar\s*\{[\s\S]*justify-content:\s*space-between/,
    )
  })

  it('places screenshot thumbnails in a right-side media area', () => {
    const logs: LogEntry[] = [
      {
        id: 1,
        time: '10:30:00',
        tone: 'ok',
        title: 'Screen captured',
        detail: '1272x2800\nCurrent app: launcher',
        screenshot: {
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 1272, height: 2800 },
        },
      },
    ]

    const { container } = render(<RunLog logs={logs} onClear={vi.fn()} />)
    const entry = container.querySelector('.log-entry.with-screenshot')
    const content = entry?.querySelector('.log-entry-content')
    const body = entry?.querySelector('.log-entry-body')
    const media = entry?.querySelector('.log-entry-media')

    expect(entry).toBeTruthy()
    expect(content).toBeTruthy()
    expect(body).toBeTruthy()
    expect(media).toBeTruthy()
    expect(body?.contains(screen.getByText(/Current app: launcher/))).toBe(true)
    expect(body?.contains(media as Element)).toBe(true)
    expect(media?.contains(screen.getByAltText('Screenshot for Screen captured'))).toBe(true)
  })

  it('renders step timeline metadata in one log entry', () => {
    const logs: LogEntry[] = [
      {
        id: 1,
        time: '10:30:00',
        tone: 'ok',
        title: 'Step 2: tap (100, 200)',
        timeline: {
          step: 2,
          currentApp: 'Chrome',
          packageName: 'com.android.chrome',
          modelOutput: '{"action":"tap","x":100,"y":200}',
          actionPreview: 'tap (100, 200)',
          executionActionPreview: 'tap (100, 200)',
          executionResult: 'input tap 100 200',
        },
        screenshot: {
          dataUrl: 'data:image/png;base64,abc123',
          screen: { width: 955, height: 2048 },
        },
      },
    ]

    render(<RunLog logs={logs} onClear={vi.fn()} />)

    expect(screen.getByText('Step 2')).toBeTruthy()
    expect(screen.getByText('Chrome')).toBeTruthy()
    expect(screen.getByText('com.android.chrome')).toBeTruthy()
    expect(screen.getByText('Model output')).toBeTruthy()
    expect(screen.getByText('Parsed action')).toBeTruthy()
    expect(screen.getByText('Execution result')).toBeTruthy()
    expect(screen.getByText('input tap 100 200')).toBeTruthy()
  })

  it('renders the failure class of a failed step timeline', () => {
    const logs: LogEntry[] = [
      {
        id: 1,
        time: '10:30:00',
        tone: 'error',
        title: 'Step 3: launch Settings',
        timeline: {
          step: 3,
          failureClass: 'device_timeout',
          executionResult: 'adb command timed out after 30000ms.',
        },
      },
    ]

    render(<RunLog logs={logs} onClear={vi.fn()} />)

    expect(screen.getByText('Failure class')).toBeTruthy()
    expect(screen.getByText('device_timeout')).toBeTruthy()
  })

  it('omits the failure class field when the timeline has none', () => {
    const logs: LogEntry[] = [
      {
        id: 1,
        time: '10:30:00',
        tone: 'ok',
        title: 'Step 3: launch Settings',
        timeline: { step: 3, executionResult: 'ok' },
      },
    ]

    render(<RunLog logs={logs} onClear={vi.fn()} />)

    expect(screen.queryByText('Failure class')).toBeNull()
  })

  it('shows the selected persisted run, evidence progress, unavailable screenshots, and export action', () => {
    const thread = createAgentThread('Compare three hotels', { id: 'thread-run-log', now: 1000 })
    const { runId } = beginThreadRun(thread, {
      modelConfig: { model: 'vision-model', provider: 'openai' },
      task: 'Compare three hotels',
      runId: 'run-persisted',
      now: 1100,
    })
    const action = { action: 'tap' as const, x: 10, y: 20, reason: 'Open the list' }
    const turn = startThreadTurn(thread, {
      id: 'turn-persisted',
      runId,
      index: 1,
      task: 'Compare three hotels',
      promptContext: 'Task: compare hotels',
      modelOutput: '{"action":"tap"}',
      action,
      executionAction: action,
      preview: 'Tap hotel list',
      deviceSnapshot: {
        currentApp: 'Travel app',
        deviceState: createUnknownDeviceState(),
      },
      timing: { captureMs: 1, currentAppMs: 1, executionMs: 5, modelMs: 2, parseMs: 1, totalMs: 10 },
      now: 1200,
    })
    turn.status = 'executed'
    turn.executionResult = 'Hotel list opened.'
    turn.completedAt = 1210
    turn.progress = [
      { id: 'first-hotel', label: 'Record first hotel price', source: { step: 1, app: 'Travel app', kind: 'screen' } },
      { id: 'second-hotel', label: 'Check cancellation terms' },
    ]
    turn.review = {
      verified: false,
      grounding: { ok: true, violations: [], checkedValues: 1 },
      sources: [{ step: 1, app: 'Travel app', kind: 'screen' }],
      reason: 'incomplete',
    }
    const exportRun = vi.fn()
    const onOpenRunLog = vi.fn()

    render(
      <RunLog
        logs={[]}
        onClear={vi.fn()}
        onExportRun={exportRun}
        onOpenRunLog={onOpenRunLog}
        runId={runId}
        sourceStep={1}
        thread={thread}
      />,
    )

    expect(screen.getByText('Compare three hotels')).toBeTruthy()
    expect(screen.getByText(/vision-model/)).toBeTruthy()
    expect(screen.getByText('Running')).toBeTruthy()
    expect(screen.getByText(/No screenshots are available/)).toBeTruthy()
    expect(screen.getByText('Record first hotel price')).toBeTruthy()
    expect(screen.getByText('Check cancellation terms')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Export this run' })).toBeTruthy()
    expect(document.querySelector('[data-step="1"].is-source-step')).toBeTruthy()

    for (const name of ['Goal progress', 'Answer check']) {
      const region = within(screen.getByRole('region', { name }))
      fireEvent.click(region.getByRole('button', { name: /Step 1 · Travel app/i }))
      expect(onOpenRunLog).toHaveBeenCalledWith(runId, 1)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Export this run' }))
    expect(exportRun).toHaveBeenCalledWith(runId)
  })

  it('shows a clear missing-run state rather than a different run log', () => {
    const thread = createAgentThread('Historical task', { now: 1000 })
    const logs: LogEntry[] = [{ id: 1, title: 'Wrong current log', time: '12:00', tone: 'info' }]
    const view = (thread?: AgentThread) => (
      <RunLog logs={logs} onClear={vi.fn()} onExportRun={vi.fn()} runId="missing-run" thread={thread} />
    )
    const { rerender } = render(view())
    expect(screen.queryByText('Wrong current log')).toBeNull()
    rerender(view(thread))
    expect(screen.queryByText('Wrong current log')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Export this run' })).toBeNull()

    expect(screen.getByText('This run record is unavailable.')).toBeTruthy()
    expect(screen.queryByText('No events yet')).toBeNull()
  })

  it('updates a mutable thread and keeps the chosen run isolated when switching back and forth', () => {
    const thread = createAgentThread('First task', { now: 1000 })
    const first = beginThreadRun(thread, { modelConfig: { model: 'A' }, runId: 'first', now: 1010 })
    const view = (runId: string) => <RunLog logs={[]} onClear={vi.fn()} thread={thread} runId={runId} />
    const { rerender } = render(view(first.runId))
    expect(screen.getByText('No saved steps in this run.')).toBeTruthy()
    addStep(thread, 1, 'The first action')
    recordThreadScreenshot(thread, {
      step: 1, currentApp: 'Travel', deviceState: createUnknownDeviceState(),
      screenshot: { dataUrl: 'data:image/png;base64,AA==', screen: { width: 100, height: 200 } },
    })
    addStep(thread, 2, 'A later action')
    first.status = 'paused'
    rerender(view(first.runId))
    expect(screen.getByText('Paused')).toBeTruthy()
    expect(screen.getByText('A later action')).toBeTruthy()
    expect(screen.getByText(/This screenshot expired/)).toBeTruthy()
    expect(screen.getByRole('img', { name: /The first action/ })).toBeTruthy()
    startThreadTask(thread, 'Second task', { now: 1210 })
    const second = beginThreadRun(thread, { modelConfig: { model: 'B' }, runId: 'second', now: 1220 })
    addStep(thread, 3, 'A different task')
    rerender(view(second.runId))
    expect(screen.queryByText('The first action')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.getByText('A different task')).toBeTruthy()
    rerender(view(first.runId))
    expect(screen.getByText('A')).toBeTruthy()
    expect(screen.queryByText('B')).toBeNull()
    expect(screen.getByText('First task')).toBeTruthy()
    expect(screen.queryByText('Second task')).toBeNull()
    expect(screen.queryByText('A different task')).toBeNull()
  })

  it('follows evidence to an earlier run of the same task and exports that run', () => {
    const thread = createAgentThread('Compare hotels', { now: 1000 })
    const prior = beginThreadRun(thread, { modelConfig: { model: 'A' }, now: 1010 })
    const previous = addStep(thread, 1, 'Read hotel price')
    previous.progress = [{ id: 'price', label: 'Hotel price', source: { step: 1, kind: 'screen' } }]
    const resumed = beginThreadRun(thread, { modelConfig: { model: 'B' }, now: 1110 })
    addStep(thread, 2, 'Review prices')
    const exportRun = vi.fn()
    render(<RunLog logs={[]} onClear={vi.fn()} runId={resumed.runId} thread={thread} onExportRun={exportRun} />)
    fireEvent.click(screen.getByRole('button', { name: /Open source step/ }))
    expect(screen.getByText('Read hotel price')).toBeTruthy()
    expect(screen.queryByText('Review prices')).toBeNull()
    expect(screen.getByRole('article').getAttribute('aria-current')).toBe('location')
    fireEvent.click(screen.getByRole('button', { name: 'Export this run' }))
    expect(exportRun).toHaveBeenCalledWith(prior.runId)
  })

  it('discloses incomplete legacy records and missing sources in Chinese', () => {
    const thread = createAgentThread('旧任务', { now: 1000 })
    const step = addStep(thread, 1, '历史步骤')
    render(
      <AppProvider value={{ copy: APP_COPY['zh-CN'], locale: 'zh-CN' }}>
        <RunLog logs={[]} onClear={vi.fn()} runId={`legacy:${step.id}`} thread={thread} sourceStep={4} />
      </AppProvider>,
    )
    expect(screen.getByText('历史步骤')).toBeTruthy()
    expect(screen.getByText(/旧记录信息不完整/)).toBeTruthy()
    expect(screen.getByText('本轮截图未保存或已过期。')).toBeTruthy()
    expect(screen.getByText('此来源步骤已无法查看。')).toBeTruthy()
    expect(screen.getByText('未记录')).toBeTruthy()
  })
})
