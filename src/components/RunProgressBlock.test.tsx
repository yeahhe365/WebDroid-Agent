// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentAction } from '../lib/actionTypes'
import { createAgentThread, startThreadTurn, type AgentThread, type AgentTurn } from '../lib/agentThread'
import { createUnknownDeviceState } from '../lib/deviceState'
import { APP_COPY } from '../lib/appCopy'
import { AppProvider } from './AppContext'
import { RunProgressBlock, type RunProgressOutcome } from './RunProgressBlock'

afterEach(cleanup)

const progressCss = readFileSync('src/styles/run-progress.css', 'utf8')

function makeTurn(index: number, usage?: { inputTokens: number; outputTokens: number; totalTokens: number }) {
  const thread = createAgentThread('Open Wi-Fi', { now: 1000 })
  const action: AgentAction = { action: 'tap', x: 10, y: 20, reason: `step ${index}` }
  const turn = startThreadTurn(thread, {
    id: `turn-${index}`,
    index,
    task: 'Open Wi-Fi',
    promptContext: 'Task: Open Wi-Fi',
    modelOutput: '{"action":"tap"}',
    action,
    executionAction: action,
    preview: `tap (10, 20) - step ${index}`,
    deviceSnapshot: {
      currentApp: 'Settings',
      deviceState: createUnknownDeviceState(),
    },
    timing: {
      captureMs: 1,
      currentAppMs: 2,
      executionMs: 10,
      modelMs: 3,
      parseMs: 4,
      totalMs: 10,
    },
    ...(usage ? { usage } : {}),
    now: 1000 + index,
  })
  turn.completedAt = 1000 + index
  return turn
}

function renderBlock(props: {
  active?: boolean
  outcome?: RunProgressOutcome
  turns: AgentTurn[]
  thread?: AgentThread
  runId?: string
  onOpenRunLog?: (runId?: string, sourceStep?: number) => void
}) {
  const onOpenRunLog = props.onOpenRunLog ?? vi.fn()
  render(
    <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
      <RunProgressBlock
        active={props.active ?? false}
        finishedAt={7000}
        onOpenRunLog={onOpenRunLog}
        outcome={props.outcome}
        runId={props.runId}
        startedAt={1000}
        thread={props.thread}
        turns={props.turns}
      />
    </AppProvider>,
  )
  return onOpenRunLog
}

describe('RunProgressBlock', () => {
  it('shows only the latest five steps while a run is active', () => {
    const turns = Array.from({ length: 7 }, (_, index) => makeTurn(index + 1))

    renderBlock({ active: true, turns })

    expect(screen.getByText('2 earlier steps')).toBeTruthy()
    expect(screen.getAllByLabelText(/^Step \d+: Tap$/)).toHaveLength(5)
    expect(screen.getByText('Doing: step 7')).toBeTruthy()
  })

  it('collapses a completed run into steps, duration, tokens and process link', () => {
    const turns = Array.from({ length: 3 }, (_, index) =>
      makeTurn(index + 1, { inputTokens: 100, outputTokens: 50, totalTokens: 150 }),
    )
    const onOpenRunLog = renderBlock({ turns })

    expect(screen.getByText('3 steps')).toBeTruthy()
    expect(screen.getByText('6s')).toBeTruthy()
    expect(screen.getByText('450 tokens')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View process' }))
    expect(onOpenRunLog).toHaveBeenCalledTimes(1)
  })

  it('does not give a run that stopped short the green "done" check', () => {
    const turns = [makeTurn(1), makeTurn(2)]

    // No outcome from the caller: the last step succeeded, so it reads as done.
    const first = render(
      <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
        <RunProgressBlock active={false} onOpenRunLog={vi.fn()} turns={turns} />
      </AppProvider>,
    )
    expect(first.container.querySelector('.run-progress-summary-icon.success')).toBeTruthy()
    first.unmount()

    // Paused / stopped / waiting on the user: not done, not failed either.
    renderBlock({ outcome: 'unfinished', turns })
    expect(document.querySelector('.run-progress-summary-icon.unfinished')).toBeTruthy()
    expect(document.querySelector('.run-progress-summary-icon.success')).toBeNull()
  })

  it.each(['awaiting_review', 'awaiting_takeover'] as const)(
    'preserves the status of an earlier %s run after another message', (status) => {
      const turn = makeTurn(1)
      renderBlock({ turns: [{ ...turn, status }] })
      expect(screen.getByRole('region', { name: 'Unfinished' })).toBeTruthy()
      expect(document.querySelector('.run-progress-summary-icon.success')).toBeNull()
    },
  )

  it('marks a run that ended in an error as failed even when its last step succeeded', () => {
    renderBlock({ outcome: 'failed', turns: [makeTurn(1)] })

    expect(document.querySelector('.run-progress-summary-icon.failed')).toBeTruthy()
    expect(document.querySelector('.run-progress-summary-icon.success')).toBeNull()
  })

  it('shows deduplicated goal progress and opens the prior same-task source run', () => {
    const thread = createAgentThread('Compare hotel options', { now: 1000 })
    const prior = makeTurn(2)
    prior.runId = 'prior-run'
    prior.taskId = thread.taskId
    const current = makeTurn(3)
    current.runId = 'current-run'
    current.taskId = thread.taskId
    current.progress = [
      { id: 'rates', label: 'Compare the listed prices' },
      {
        id: 'rates',
        label: 'Compare the displayed rates',
        source: { step: 2, app: 'Booking', kind: 'screen' },
      },
      { id: 'cancellation', label: 'Check the cancellation policy' },
    ]
    thread.turns = [prior, current]
    thread.runs = [
      { runId: 'prior-run', taskId: thread.taskId, task: thread.task, startedAt: 1000, legacy: false },
      { runId: 'current-run', taskId: thread.taskId, task: thread.task, startedAt: 5000, legacy: false },
    ]
    const onOpenRunLog = vi.fn()

    renderBlock({ turns: [current], thread, runId: 'current-run', onOpenRunLog })

    expect(screen.getByText('Compare the displayed rates')).toBeTruthy()
    expect(screen.queryByText('Compare the listed prices')).toBeNull()
    expect(screen.getByText('1 verified · 1 pending')).toBeTruthy()
    expect(screen.getByText('Check the cancellation policy')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /open source step/i }))
    expect(onOpenRunLog).toHaveBeenCalledWith('prior-run', 2)
  })

  it('keeps a zero-step run visible when the caller supplies its run id', () => {
    render(
      <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
        <RunProgressBlock active onOpenRunLog={vi.fn()} runId="empty-run" turns={[]} />
      </AppProvider>,
    )

    expect(screen.getByRole('region', { name: 'Running' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'View process' })).toBeTruthy()
  })

  it('uses theme tokens and container-responsive goal rows', () => {
    expect(progressCss).toMatch(/\.run-progress-goals\s*\{[^}]*background:\s*var\(--panel-bg\)/)
    expect(progressCss).toContain('color: var(--text-secondary)')
    expect(progressCss).toContain('@container goals (max-width: 350px)')
    expect(progressCss).toMatch(/\.run-progress-source-link:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--accent-soft\)/)
  })
})
