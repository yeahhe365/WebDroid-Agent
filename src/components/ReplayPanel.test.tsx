// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createAgentThread, recordThreadScreenshot, startThreadTurn, type AgentThread } from '../lib/agentThread'
import type { AgentAction } from '../lib/actionTypes'
import { beginThreadRun } from '../lib/taskRuns'
import { ReplayPanel } from './ReplayPanel'

const shot = 'data:image/png;base64,AAAA'
const tap = { action: 'tap' as const, x: 200, y: 300 }

function add(thread: AgentThread, action: AgentAction, url = shot) {
  const index = thread.turns.length + 1
  const snapshot = { currentApp: 'Settings', deviceState: { app: 'Settings' } }
  const turn = startThreadTurn(thread, {
    action, executionAction: action, index, task: thread.task, status: 'executed', deviceSnapshot: snapshot,
    timing: { captureMs: 50, modelMs: 30, currentAppMs: 30, totalMs: 110, parseMs: 0 },
    promptContext: 'private', modelOutput: 'private', preview: 'private',
  })
  if (url) recordThreadScreenshot(thread, { ...snapshot, step: index, screenshot: {
    dataUrl: url, screen: { width: 400, height: 1200 }, modelScreen: { width: 200, height: 600 },
  } })
  return turn
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
afterEach(() => { cleanup(); vi.useRealTimers() })

describe('Replay panel', () => {
  it('guides users to chat history without offering playback in an empty chat', () => {
    const thread = createAgentThread('private')
    const { rerender } = render(<ReplayPanel zh thread={thread} />)
    expect(screen.getByRole('heading', { name: '当前对话暂无可回放的步骤' })).toBeTruthy()
    expect(screen.getByText(/从历史记录中打开/)).toBeTruthy()
    expect(screen.queryByRole('slider')).toBeNull()
    rerender(<ReplayPanel zh={false} thread={thread} />)
    expect(screen.getByRole('heading', { name: 'No recorded steps in this chat' })).toBeTruthy()
    expect(screen.getByText(/from chat history/)).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('plays, pauses, changes speed, stops at the end and allows seeking without mutating the thread', () => {
    vi.useFakeTimers()
    const thread = createAgentThread('private')
    beginThreadRun(thread, { modelConfig: { model: 'test' } })
    add(thread, tap)
    add(thread, { action: 'swipe', fromX: 1, fromY: 20, toX: 300, toY: 500 })
    add(thread, { action: 'home' }, '')
    const snapshot = structuredClone(thread)
    render(<ReplayPanel zh={false} thread={thread} />)
    const position = screen.getByRole('slider')
    expect(position.getAttribute('aria-valuetext')).toBe('Step 1 of 3')
    expect(screen.getByLabelText('Touch (200, 300)').style.left).toBe('50%')
    expect(screen.getByLabelText('Touch (200, 300)').style.top).toBe('25%')
    fireEvent.change(screen.getByLabelText('Playback speed'), { target: { value: '2' } })
    click('Play')
    expect(screen.getByRole('button', { name: 'Pause' }).getAttribute('aria-pressed')).toBe('true')
    act(() => { vi.advanceTimersByTime(750) })
    expect(position).toHaveProperty('value', '2')
    expect(position.getAttribute('aria-valuetext')).toBe('Step 2 of 3')
    expect(document.querySelector('.replay-frame line')?.getAttribute('x2')).toBe('300')
    click('Pause')
    expect(screen.getByRole('button', { name: 'Play' }).getAttribute('aria-pressed')).toBe('false')
    act(() => { vi.advanceTimersByTime(5000) })
    expect(position).toHaveProperty('value', '2')
    click('Play')
    act(() => { vi.advanceTimersByTime(750) })
    expect(screen.getByText('No image available for this step')).toBeTruthy()
    expect(vi.getTimerCount()).toBe(0)
    fireEvent.change(position, { target: { value: '1' } })
    expect(screen.getByAltText('Step 1 screenshot')).toBeTruthy()
    expect(document.body.textContent).not.toContain('private')
    expect(thread).toEqual(snapshot)
  })

  it('shows only the correct run and cancels playback on switching', () => {
    vi.useFakeTimers()
    const thread = createAgentThread('private')
    beginThreadRun(thread, { runId: 'first', modelConfig: { model: 'test' } })
    add(thread, tap)
    beginThreadRun(thread, { runId: 'next', modelConfig: { model: 'test' } })
    add(thread, tap)
    add(thread, tap)
    render(<ReplayPanel zh thread={thread} />)
    expect(screen.getByAltText('第 2 步截图')).toBeTruthy()
    click('播放')
    fireEvent.change(screen.getByLabelText('选择运行记录'), { target: { value: 'first' } })
    expect(screen.getByAltText('第 1 步截图')).toBeTruthy()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('keeps screenshots hidden across run changes until explicitly enabled', () => {
    const thread = createAgentThread('Task')
    for (const runId of ['first', 'next']) {
      beginThreadRun(thread, { runId, modelConfig: { model: 'test' } })
      add(thread, tap)
    }
    render(<ReplayPanel zh thread={thread} />)
    click('隐藏截图')
    for (const value of ['first', 'next']) {
      fireEvent.change(screen.getByLabelText('选择运行记录'), { target: { value } })
      expect(document.querySelector('img')).toBeNull()
    }
    click('显示截图')
    expect(screen.getByAltText('第 2 步截图')).toBeTruthy()
  })

  it('hides input and all later frames and refuses non-local image references', () => {
    const thread = createAgentThread('private')
    add(thread, { action: 'input_text', text: 'private' })
    add(thread, tap)
    add(thread, tap)
    const { rerender } = render(<ReplayPanel zh={false} thread={thread} />)
    expect(screen.getByText('Sensitive frame hidden')).toBeTruthy()
    expect(document.body.innerHTML).not.toContain('private')
    click('Next step')
    expect(screen.getByText('Sensitive frame hidden')).toBeTruthy()
    click('Next step')
    expect(document.querySelector('img')).toBeNull()
    const externalThread = createAgentThread('external image')
    add(externalThread, tap, 'https://example.org/file')
    rerender(<ReplayPanel zh={false} thread={externalThread} />)
    expect(document.querySelector('img')).toBeNull()
    expect(screen.getByText('No image available for this step')).toBeTruthy()
  })

  it('uses resolved element coordinates and supports disabling all frames', () => {
    const thread = createAgentThread('Task')
    add(thread, { action: 'tap_ref', ref: 'e1' }).deviceCommands = [['input', 'tap', '100', '50']]
    render(<ReplayPanel zh={false} thread={thread} />)
    expect(screen.getByLabelText('Touch (100, 50)')).toBeTruthy()
    click('Hide images')
    expect(document.querySelector('img')).toBeNull()
    click('Show images')
    fireEvent.error(screen.getByAltText('Step 1 screenshot'))
    expect(screen.getByText('No image available for this step')).toBeTruthy()
  })
})
