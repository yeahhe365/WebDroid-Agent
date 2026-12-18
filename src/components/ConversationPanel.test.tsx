// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceScreenshot } from '../adapters/deviceTypes'
import type { AgentStep } from '../lib/agent'
import type { AgentAction } from '../lib/actionTypes'
import { APP_COPY } from '../lib/appCopy'
import { saveTaskTemplate } from '../lib/taskTemplates'
import {
  createAgentThread,
  recordThreadStatus,
  recordThreadTurnExecution,
  recordThreadUserMessage,
  startThreadTurn,
} from '../lib/agentThread'
import { buildInteractionStream } from '../lib/interactionStream'
import { beginThreadRun } from '../lib/taskRuns'
import { ConversationPanel } from './ConversationPanel'
// Transform the markdown dependencies before the first timed DOM assertion.
import './MarkdownContent'
import { AppProvider } from './AppContext'

const screenshot: DeviceScreenshot = {
  bytes: new Uint8Array([1, 2, 3]),
  dataUrl: 'data:image/png;base64,abc',
  screen: { width: 1080, height: 2400 },
}
const agentStepCardCss = readFileSync('src/styles/agent-step-card.css', 'utf8')
const chatComposerCss = readFileSync('src/styles/chat-composer.css', 'utf8')
const chatPanelCss = readFileSync('src/styles/chat-panel.css', 'utf8')
const chatHistoryCss = readFileSync('src/styles/chat-history.css', 'utf8')
const conversationPanelCss = readFileSync('src/styles/conversation-panel.css', 'utf8')

function createTestStorage(): Storage {
  const values = new Map<string, string>()
  return {
    get length() { return values.size },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, String(value)),
  }
}

function renderConversationPanel(
  overrides: Partial<Parameters<typeof ConversationPanel>[0]> = {},
) {
  const props: Parameters<typeof ConversationPanel>[0] = {
    activeThreadId: 'thread-current',
    busyTask: null,
    conversation: [],
    historySidebarOpen: false,
    onCloseHistorySidebar: vi.fn(),
    onDeleteThread: vi.fn(),
    onExecutePendingStep: vi.fn(),
    onOpenRunLog: vi.fn(),
    onPauseRun: vi.fn(),
    onResumeRun: vi.fn(),
    onSelectThread: vi.fn(),
    onStartNewChat: vi.fn(),
    onStopRun: vi.fn(),
    onSubmitChatMessage: vi.fn(),
    onToggleHistorySidebar: vi.fn(),
    pendingStep: null,
    queuedChatMessageCount: 0,
    threadSummaries: [],
    ...overrides,
  }

  return render(
    <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
      <ConversationPanel {...props} />
    </AppProvider>,
  )
}

describe('ConversationPanel', () => {
  beforeEach(() => {
    // ponytail: jsdom's window.confirm returns undefined (falsy); delete-flow tests need true.
    vi.stubGlobal('confirm', () => true)
    vi.stubGlobal('localStorage', createTestStorage())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
    cleanup()
  })

  it('keeps the chat composer in the chat region without advanced debug controls', () => {
    renderConversationPanel()

    const title = screen.getByRole('heading', { name: 'Chat' }).closest('.panel-title')
    expect(title).toBeTruthy()
    const historyToggle = within(title as HTMLElement).getByRole('button', {
      name: /open history sidebar/i,
    })
    const toggleIcon = historyToggle.querySelector('svg')
    expect(historyToggle.className).toContain('chat-history-toggle')
    expect(historyToggle.className).toContain('icon-button')
    expect(toggleIcon?.getAttribute('viewBox')).toBe('0 0 24 24')
    expect(historyToggle.textContent).toContain('History')
    expect(historyToggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggleIcon?.getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByRole('heading', { name: 'Chat' }).className).toContain('visually-hidden')
    expect((title as HTMLElement).querySelector('.panel-title-main > svg')).toBeNull()
    expect(within(title as HTMLElement).getByRole('button', { name: /new chat/i })).toBeTruthy()

    const sendButton = screen.getByRole('button', { name: 'Type a message first.' })
    expect(sendButton.closest('.chat-composer')).toBeTruthy()
    expect(sendButton.closest('.chat-input-actions')).toBeTruthy()
    expect(document.querySelector('.chat-empty')).toBeNull()
    expect(screen.queryByText('Advanced/debug')).toBeNull()
    expect(screen.queryByRole('button', { name: /plan next step/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /run agent/i })).toBeNull()
  })

  it.each([
    { deviceConnected: false, hasModelConfig: false },
    { deviceConnected: true, hasModelConfig: false },
    { deviceConnected: false, hasModelConfig: true },
  ])('drafts examples until both the device and model are ready (%o)', (readiness) => {
    const onSubmitChatMessage = vi.fn()
    renderConversationPanel({ ...readiness, onSubmitChatMessage })
    const copy = APP_COPY['en-US']
    const prompt = copy.quickStartPrompts[0]

    fireEvent.click(screen.getByRole('button', { name: copy.useExamplePrompt(prompt) }))
    expect(screen.getByRole('button', { name: copy.useExamplePrompt(prompt) }).textContent).toContain(copy.exampleDraftAction)

    const composer = screen.getByRole('textbox', { name: copy.chatMessage })
    expect(composer).toHaveProperty('value', prompt)
    expect(document.activeElement).toBe(composer)
    expect(onSubmitChatMessage).not.toHaveBeenCalled()
  })

  it('preserves an edited draft when picking an example before setup', () => {
    renderConversationPanel()
    const copy = APP_COPY['en-US']
    const composer = screen.getByRole('textbox', { name: copy.chatMessage })
    fireEvent.change(composer, { target: { value: 'First open the browser.' } })
    const prompt = copy.quickStartPrompts[1]
    fireEvent.click(screen.getByRole('button', { name: copy.useExamplePrompt(prompt) }))
    expect(composer).toHaveProperty('value', `First open the browser.\n${prompt}`)
  })

  it('runs examples directly when both the device and model are ready', () => {
    const onSubmitChatMessage = vi.fn()
    renderConversationPanel({ deviceConnected: true, hasModelConfig: true, onSubmitChatMessage })
    const copy = APP_COPY['en-US']
    const prompt = copy.quickStartPrompts[0]

    fireEvent.click(screen.getByRole('button', { name: copy.runExamplePrompt(prompt) }))
    expect(screen.getByRole('button', { name: copy.runExamplePrompt(prompt) }).textContent).toContain(copy.exampleRunAction)

    expect(onSubmitChatMessage).toHaveBeenCalledWith(prompt)
  })

  it('shows pause and stop controls while a run is active', () => {
    const onPauseRun = vi.fn()
    const onStopRun = vi.fn()
    renderConversationPanel({
      busyTask: { id: 'run-agent', label: 'Run agent', startedAt: 1000 },
      onPauseRun,
      onStopRun,
    })

    fireEvent.click(screen.getByRole('button', { name: 'Pause run' }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop run' }))
    expect(onPauseRun).toHaveBeenCalledTimes(1)
    expect(onStopRun).toHaveBeenCalledTimes(1)
  })

  it('shows the pause control as pending once a pause has been requested', () => {
    const onPauseRun = vi.fn()
    renderConversationPanel({
      busyTask: { id: 'run-agent', label: 'Run agent', startedAt: 1000 },
      onPauseRun,
      runPausing: true,
    })

    const pause = screen.getByRole('button', { name: 'Pausing…' })
    expect(pause).toHaveProperty('disabled', true)
    fireEvent.click(pause)
    expect(onPauseRun).not.toHaveBeenCalled()
  })

  it('opens the AMC-style chat history sidebar and routes history actions', async () => {
    const onCloseHistorySidebar = vi.fn()
    const onDeleteThread = vi.fn()
    const onSelectThread = vi.fn()
    const onStartNewChat = vi.fn()
    renderConversationPanel({
      activeThreadId: 'thread-2',
      historySidebarOpen: true,
      onCloseHistorySidebar,
      onDeleteThread,
      onSelectThread,
      onStartNewChat,
      threadSummaries: [
        {
          id: 'thread-2',
          title: 'Second task',
          task: 'Second task',
          status: 'idle',
          createdAt: 2000,
          updatedAt: 2000,
        },
        {
          id: 'thread-1',
          title: 'First task',
          task: 'First task',
          status: 'idle',
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
    })

    const sidebar = await screen.findByRole('complementary', { name: /history/i })
    expect(sidebar).toBeTruthy()
    expect(sidebar.querySelector('.chat-history-count')?.textContent).toBe('2')
    expect(sidebar.querySelectorAll('.chat-history-status-dot')).toHaveLength(2)
    expect(screen.getByRole('heading', { name: /recent chats/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /open chat second task/i }).getAttribute('aria-current')).toBe('page')

    fireEvent.change(screen.getByRole('textbox', { name: /search chat history/i }), {
      target: { value: 'first' },
    })
    fireEvent.click(screen.getByRole('button', { name: /open chat first task/i }))
    expect(onSelectThread).toHaveBeenCalledWith('thread-1')

    fireEvent.click(screen.getByRole('button', { name: /delete chat first task/i }))
    fireEvent.click(screen.getByRole('button', { name: /^delete$/i }))
    expect(onDeleteThread).toHaveBeenCalledWith('thread-1')

    fireEvent.click(within(sidebar).getByRole('button', { name: /^new chat$/i }))
    expect(onStartNewChat).toHaveBeenCalledTimes(1)
    expect(onCloseHistorySidebar).toHaveBeenCalledTimes(1)
  })

  it('reveals an older matching reply without reloading or sending anything in the current chat', async () => {
    const messages = Array.from({ length: 165 }, (_, index) => ({
      id: String(index), role: 'assistant' as const, content: index ? `Reply ${index}` : 'Train D581',
    }))
    const select = vi.fn(), submit = vi.fn()
    const summaries = [{ id: 'thread-current', title: 'Travel', task: 'Travel', status: 'done' as const, createdAt: 1, updatedAt: 2 }]
    const view = renderConversationPanel({
      conversation: messages, threadSummaries: summaries, historySidebarOpen: true,
      onSelectThread: select, onSubmitChatMessage: submit, loadHistoryMessages: async () => messages,
    })
    const input = await screen.findByRole('textbox', { name: /search chat history/i })
    expect(view.container.querySelector('[data-message-id="0"]')).toBeNull()
    fireEvent.change(input, { target: { value: 'd581' } })
    fireEvent.click(await screen.findByRole('button', { name: /open chat travel.*D581/i }))
    expect(view.container.querySelector('[data-message-id="0"]')).toBeTruthy()
    expect(select).not.toHaveBeenCalled()
    expect(submit).not.toHaveBeenCalled()
  })

  it('shows the searched term in the chat history empty state and clears it', async () => {
    renderConversationPanel({
      historySidebarOpen: true,
      threadSummaries: [
        {
          id: 'thread-1',
          title: 'Open Wi-Fi',
          task: 'Open Wi-Fi',
          status: 'idle',
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
    })

    const search = await screen.findByRole('textbox', { name: /search chat history/i })
    fireEvent.change(search, { target: { value: 'billing' } })

    await waitFor(() =>
      expect(screen.getByText('No chats match "billing"')).toBeTruthy(),
    )
    expect(screen.queryByRole('button', { name: /open chat open wi-fi/i })).toBeNull()

    fireEvent.click(screen.getByText('Clear history search'))

    expect((search as HTMLInputElement).value).toBe('')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /open chat open wi-fi/i })).toBeTruthy(),
    )
    expect(screen.queryByText('No chats match "billing"')).toBeNull()
  })

  it('returns focus to the chat input after starting a new chat', () => {
    const onStartNewChat = vi.fn()
    renderConversationPanel({ onStartNewChat })

    const newChatButton = screen.getByRole('button', { name: /new chat/i })
    const input = screen.getByRole('textbox', { name: /chat message/i })

    newChatButton.focus()
    expect(document.activeElement).toBe(newChatButton)

    fireEvent.click(newChatButton)

    expect(onStartNewChat).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(input)
  })

  it('renders the conversation as a persistent chat stream with a bottom composer', () => {
    renderConversationPanel({
      conversation: [
        { id: 'u1', role: 'user', content: 'Open Settings.' },
        { id: 'o1', role: 'observation', content: 'Current app: Settings.' },
        { id: 'a1', role: 'assistant', content: 'Done.' },
      ],
    })

    expect(screen.queryByRole('button', { name: 'Conversation' })).toBeNull()

    const chatShell = document.querySelector('.chat-shell')
    const chatStream = document.querySelector('.chat-stream')
    const composer = document.querySelector('.chat-composer')

    expect(chatShell).toBeTruthy()
    expect(chatStream).toBeTruthy()
    expect(composer).toBeTruthy()
    expect(chatShell?.contains(chatStream)).toBe(true)
    expect(chatShell?.contains(composer)).toBe(true)
    expect(within(chatStream as HTMLElement).getByText('Open Settings.')).toBeTruthy()
    expect(within(chatStream as HTMLElement).getByText('Current app: Settings.')).toBeTruthy()
    expect(within(chatStream as HTMLElement).getByText('Done.')).toBeTruthy()
    expect(composer?.compareDocumentPosition(chatStream as HTMLElement)).toBe(
      Node.DOCUMENT_POSITION_PRECEDING,
    )
  })

  it('uses the AMC-style chat input shell', () => {
    expect(chatComposerCss).toMatch(/\.chat-composer\s*\{[\s\S]*position:\s*relative/)
    expect(chatComposerCss).not.toMatch(/\.chat-composer\s*\{[^}]*position:\s*absolute/)
    expect(chatComposerCss).not.toMatch(/\.chat-composer\s*\{[^}]*pointer-events:\s*none/)
    expect(chatComposerCss).toMatch(
      /\.chat-input-frame\s*\{[\s\S]*background:\s*var\(--field-bg\)/,
    )
    expect(chatComposerCss).toMatch(
      /\.chat-input-frame\s*\{[\s\S]*border-radius:\s*(20px|var\(--radius-xl\))/,
    )
    expect(chatComposerCss).toMatch(
      /\.chat-input-frame\s*\{[\s\S]*display:\s*flex/,
    )
    expect(chatComposerCss).toMatch(
      /\.chat-input-frame\s*\{[\s\S]*flex-direction:\s*column/,
    )
    expect(chatComposerCss).toMatch(
      /\.chat-input-frame:focus-within\s*\{[\s\S]*border-color:\s*var\(--accent-soft-border\)/,
    )
    expect(chatComposerCss).toMatch(/\.chat-input\s*\{[\s\S]*min-height:\s*24px/)
    expect(chatComposerCss).toMatch(/\.chat-input\s*\{[\s\S]*border-radius:\s*0/)
    expect(chatComposerCss).toMatch(
      /\.chat-input:focus,\s*[\r\n]+\.chat-input:focus-visible\s*\{[\s\S]*box-shadow:\s*none/,
    )
    expect(chatComposerCss).toMatch(/\.chat-send\s*\{[\s\S]*height:\s*38px/)
    expect(chatComposerCss).not.toContain('backdrop-filter')
  })

  it('renders chat messages as sanitized markdown', async () => {
    renderConversationPanel({
      conversation: [
        {
          id: 'a1',
          role: 'assistant',
          content: '## Result\n\n- **Done**\n\n[Docs](https://example.com)\n\n<script>alert(1)</script>',
        },
      ],
    })

    const chatStream = screen.getByLabelText('Conversation')
    const heading = await within(chatStream).findByRole('heading', { name: 'Result' })
    const strong = within(chatStream).getByText('Done')
    const link = within(chatStream).getByRole('link', { name: 'Docs' })

    expect(heading.tagName).toBe('H2')
    expect(strong.tagName).toBe('STRONG')
    expect(link.getAttribute('href')).toBe('https://example.com')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(chatStream.querySelector('script')).toBeNull()
  })

  it('shows separate process links for completed and failed zero-step runs in conversation order', async () => {
    const thread = createAgentThread('First request', { now: 1000 })
    beginThreadRun(thread, { runId: 'empty-done', modelConfig: { model: 'm' }, now: 1100 })
    recordThreadStatus(thread, 'done', undefined, { now: 1200 })
    recordThreadUserMessage(thread, 'Second request', { now: 1200 })
    beginThreadRun(thread, { runId: 'empty-error', modelConfig: { model: 'm' }, now: 1200 })
    recordThreadStatus(thread, 'error', 'Offline', { now: 1200 })
    const onOpenRunLog = vi.fn()
    renderConversationPanel({
      thread, conversation: thread.messages, interactionItems: buildInteractionStream(thread), onOpenRunLog,
      sessionSummary: {
        status: 'error', stepNumber: 0, turnCount: 0, runStepCount: 0, updatedAt: 1200,
        pendingUserMessageCount: 0, contextCompactedThroughStep: 0,
      },
    })
    const done = await screen.findByRole('region', { name: 'Done' })
    const failed = await screen.findByRole('region', { name: APP_COPY['en-US'].sessionStatusError })
    expect(screen.getAllByText('0 steps')).toHaveLength(2)
    expect(done.querySelector('.run-progress-summary-icon.success')).toBeTruthy()
    expect(failed.querySelector('.run-progress-summary-icon.failed')).toBeTruthy()
    const secondRequest = await screen.findByText('Second request')
    expect(done.compareDocumentPosition(secondRequest) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(secondRequest.compareDocumentPosition(failed) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(within(done).getByRole('button', { name: 'View process' }))
    fireEvent.click(within(failed).getByRole('button', { name: 'View process' }))
    expect(onOpenRunLog.mock.calls).toEqual([['empty-done'], ['empty-error']])
  })

  it('keeps a finished answer without checkable evidence marked for review', async () => {
    const thread = createAgentThread('Read settings')
    beginThreadRun(thread, { runId: 'unverified', modelConfig: { model: 'm' } })
    const action = { action: 'done', summary: 'Finished' } as const
    const turn = startThreadTurn(thread, {
      index: 1, task: thread.task, promptContext: '', modelOutput: JSON.stringify(action),
      action, executionAction: action, preview: 'Finished',
      deviceSnapshot: { currentApp: 'Settings', deviceState: { app: 'Settings' } },
      timing: { captureMs: 1, currentAppMs: 1, modelMs: 1, parseMs: 1, totalMs: 4 },
    })
    recordThreadTurnExecution(thread, turn.id, {
      status: 'done', review: {
        verified: false, reason: 'unchecked', sources: [],
        grounding: { ok: true, checkedValues: 0, violations: [] },
      },
    })
    recordThreadStatus(thread, 'done')
    renderConversationPanel({
      thread, conversation: thread.messages, interactionItems: buildInteractionStream(thread),
      sessionSummary: {
        status: 'done', stepNumber: 1, turnCount: 1, runStepCount: 1, updatedAt: thread.updatedAt,
        pendingUserMessageCount: 0, contextCompactedThroughStep: 0,
      },
    })
    const block = await screen.findByRole('region', { name: 'Unfinished' })
    expect(within(block).getByText('Needs review')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('Needs review')
    expect(document.querySelector('.run-progress-summary-icon.success')).toBeNull()
    expect(screen.queryByText('0 steps')).toBeNull()
  })

  it('renders agent steps with their execution result in the chat stream', async () => {
    const thread = createAgentThread('Open Wi-Fi settings', { now: 1000 })
    const action: AgentAction = { action: 'tap', x: 120, y: 240, reason: 'open Wi-Fi' }
    const turn = startThreadTurn(thread, {
      id: 'turn-1',
      index: 1,
      task: 'Open Wi-Fi settings',
      latestUserMessage: 'Open Wi-Fi settings',
      promptContext: 'Task: Open Wi-Fi settings',
      modelOutput: '{"action":"tap","x":120,"y":240}',
      action,
      executionAction: action,
      preview: 'tap (120, 240) - open Wi-Fi',
      deviceSnapshot: {
        currentApp: 'Settings',
        deviceState: { app: 'Settings', packageName: 'com.android.settings' },
        screenshot,
      },
      timing: {
        captureMs: 1,
        currentAppMs: 2,
        executionMs: 890,
        modelMs: 3,
        parseMs: 4,
        totalMs: 2010,
      },
      now: 1100,
    })
    recordThreadTurnExecution(thread, turn.id, {
      executionResult: 'input tap 120 240',
      toolName: 'tap',
      success: true,
      now: 1200,
    })

    renderConversationPanel({
      busyTask: { id: 'run-agent', label: 'Run agent', startedAt: 1000 },
      conversation: thread.messages,
      interactionItems: buildInteractionStream(thread),
      sessionSummary: {
        status: 'running',
        stepNumber: 1,
        turnCount: 1,
        pendingUserMessageCount: 0,
        contextCompactedThroughStep: 0,
        runStartedAt: 1000,
        runStepCount: 1,
        updatedAt: 1200,
      },
    })

    const chatStream = screen.getByLabelText('Conversation')
    const step = await within(chatStream).findByLabelText('Step 1: Tap')

    expect(within(step).getByText('Tap')).toBeTruthy()
    expect(within(step).getByText('#1')).toBeTruthy()
    expect(within(step).getByText('Executed')).toBeTruthy()
    expect(step.querySelector('.run-progress-step-time')).toBeTruthy()
    expect(within(step).getByText('2 s')).toBeTruthy()
    expect(within(step).queryByText('Settings')).toBeNull()
    expect(within(step).queryByText('tap')).toBeNull()
    expect(within(step).queryByText('input tap 120 240')).toBeNull()
    fireEvent.click(step)
    const stepRow = step.closest('.run-progress-step') as HTMLElement
    expect(within(stepRow).getByText('Result')).toBeTruthy()
    expect(within(stepRow).getByText('Tool')).toBeTruthy()
    expect(within(stepRow).getByText('App')).toBeTruthy()
    expect(within(stepRow).getByText('Model output')).toBeTruthy()
    expect(within(stepRow).getByText('Settings')).toBeTruthy()
    expect(within(stepRow).getByText('tap')).toBeTruthy()
    expect(within(stepRow).getByText('tap (120, 240) - open Wi-Fi')).toBeTruthy()
    expect(within(stepRow).getByText('input tap 120 240')).toBeTruthy()
    expect(within(chatStream).queryAllByText('input tap 120 240')).toHaveLength(1)
  })

  it('stretches action cards across the chat stream', () => {
    expect(agentStepCardCss).toMatch(/\.agent-step-card\s*\{[^}]*justify-self:\s*stretch/)
    expect(agentStepCardCss).toMatch(/\.agent-step-card\s*\{[^}]*width:\s*100%/)
    expect(agentStepCardCss).not.toMatch(/\.agent-step-card\s*\{[^}]*width:\s*fit-content/)
    expect(conversationPanelCss).toMatch(
      /\.chat-stream\s*>\s*\.pending-action\s*\{[^}]*width:\s*100%/,
    )
  })

  it('styles the chat sidebar toggle like AMC', () => {
    expect(chatHistoryCss).toMatch(/\.chat-history-toggle\s*\{[^}]*background:\s*transparent/)
    expect(chatHistoryCss).toMatch(/\.chat-history-toggle\s*\{[^}]*border-radius:\s*var\(--radius-md\)/)
    expect(chatHistoryCss).toMatch(/\.chat-history-toggle\s*\{[^}]*height:\s*34px/)
    expect(chatHistoryCss).toMatch(/\.chat-history-toggle\s*\{[^}]*width:\s*34px/)
    expect(chatHistoryCss).toMatch(
      /\.chat-history-toggle\s*\{[^}]*transition:\s*[^}]*color/,
    )
  })

  it('renders the structured takeover kind as the matching card', async () => {
    renderConversationPanel({
      sessionSummary: {
        status: 'awaiting_takeover',
        stepNumber: 1,
        turnCount: 1,
        pendingUserMessageCount: 0,
        contextCompactedThroughStep: 0,
        latestStatusMessage: 'Please complete the captcha.',
        latestTakeoverKind: 'login',
        runStepCount: 1,
        updatedAt: 2000,
      },
    })

    expect(
      await screen.findByRole('heading', { name: 'Sign in to continue' }),
    ).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Complete the verification' })).toBeNull()
  })

  it('resumes a paused run from the needs-you card', async () => {
    const onResumeRun = vi.fn()
    renderConversationPanel({
      onResumeRun,
      sessionSummary: {
        status: 'paused',
        stepNumber: 1,
        turnCount: 1,
        pendingUserMessageCount: 0,
        contextCompactedThroughStep: 0,
        latestStatusMessage: 'Run paused',
        runStepCount: 1,
        updatedAt: 2000,
      },
    })

    expect(await screen.findByRole('heading', { name: 'Paused' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Resume run' }))
    expect(onResumeRun).toHaveBeenCalledTimes(1)
  })

  it('opens the original run for an unconfirmed phone action without starting another task', async () => {
    const onResumeRun = vi.fn()
    const onSubmitChatMessage = vi.fn()
    const onOpenRunLog = vi.fn()
    renderConversationPanel({
      onResumeRun, onSubmitChatMessage, onOpenRunLog, runId: 'original-run',
      sessionSummary: {
        status: 'awaiting_review', latestFailureClass: 'device_write_unknown', latestReviewKind: 'other',
        stepNumber: 2, turnCount: 2, pendingUserMessageCount: 0, contextCompactedThroughStep: 0,
        runStepCount: 2, updatedAt: 2000,
      },
    })
    const card = await screen.findByRole('article', { name: 'Check the result on your phone' })
    expect(within(card).getAllByRole('button')).toHaveLength(1)
    fireEvent.click(within(card).getByRole('button', { name: 'Open run log' }))
    expect(onOpenRunLog).toHaveBeenCalledExactlyOnceWith('original-run')
    expect(onResumeRun).not.toHaveBeenCalled()
    expect(onSubmitChatMessage).not.toHaveBeenCalled()
  })

  it('draws a subtle divider below the chat header', () => {
    expect(chatPanelCss).toMatch(/\.chat-shell-header\s*\{[^}]*border-bottom/)
  })

  it('submits chat with Enter while keeping Shift Enter for multiline input', () => {
    const onSubmitChatMessage = vi.fn()
    renderConversationPanel({
      onSubmitChatMessage,
    })

    const input = screen.getByRole('textbox', { name: /chat message/i })
    fireEvent.change(input, { target: { value: 'Open Wi-Fi settings' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmitChatMessage).toHaveBeenCalledTimes(1)
    expect(onSubmitChatMessage).toHaveBeenCalledWith('Open Wi-Fi settings')

    fireEvent.change(input, { target: { value: 'Another line' } })
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(onSubmitChatMessage).toHaveBeenCalledTimes(1)
  })

  it.each(['connect-device', 'update-history', 'capture-screen', 'run-agent'] as const)(
    'keeps a draft while %s cannot accept messages', (id) => {
      const onSubmitChatMessage = vi.fn()
      renderConversationPanel({
        busyTask: { id, label: 'Busy', startedAt: 1000 },
        runStopping: id === 'run-agent',
        onSubmitChatMessage,
      })
      const input = screen.getByRole('textbox', { name: /chat message/i })
      fireEvent.change(input, { target: { value: 'Keep this draft' } })
      fireEvent.keyDown(input, { key: 'Enter' })
      expect(onSubmitChatMessage).not.toHaveBeenCalled()
      expect(input).toHaveProperty('value', 'Keep this draft')
      const button = screen.getByRole('button', {
        name: id === 'run-agent' ? 'Stopping…' : 'Wait for the current run to finish.',
      })
      expect(button).toHaveProperty('disabled', true)
    },
  )

  it('keeps IME confirmation and repeated Enter from submitting incomplete text', () => {
    const onSubmitChatMessage = vi.fn()
    renderConversationPanel({ onSubmitChatMessage })
    const input = screen.getByRole('textbox', { name: /chat message/i })
    fireEvent.change(input, { target: { value: '打开设置' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(input, { key: 'Enter', repeat: true })
    expect(onSubmitChatMessage).not.toHaveBeenCalled()
    expect(input).toHaveProperty('value', '打开设置')
  })

  it('shows a stop button in the send position while the agent run is active', () => {
    const onStopRun = vi.fn()
    const onSubmitChatMessage = vi.fn()
    renderConversationPanel({
      busyTask: { id: 'run-agent', label: 'Run agent', startedAt: 1000 },
      onStopRun,
      onSubmitChatMessage,
    })

    expect(screen.queryByRole('button', { name: /^send$/i })).toBeNull()

    const stopButton = screen.getByRole('button', { name: /^stop run$/i })
    expect(stopButton.closest('.chat-composer')).toBeTruthy()
    fireEvent.click(stopButton)

    expect(onStopRun).toHaveBeenCalledTimes(1)
    expect(onSubmitChatMessage).not.toHaveBeenCalled()
  })

  it('lets a running task explicitly receive a supplement or queue a new task with its run id', () => {
    const onSubmitChatMessage = vi.fn()
    renderConversationPanel({
      busyTask: { id: 'run-agent', label: 'Run agent', startedAt: 1000 },
      runId: 'run-active',
      onSubmitChatMessage,
    })

    const input = screen.getByRole('textbox', { name: /chat message/i })
    const supplementMode = screen.getByRole('button', { name: 'Supplement this run' })
    const queueMode = screen.getByRole('button', { name: 'Queue next task' })
    expect(queueMode.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(supplementMode)
    expect(supplementMode.getAttribute('aria-pressed')).toBe('true')
    fireEvent.change(input, { target: { value: 'Only show options for today.' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmitChatMessage).toHaveBeenCalledWith(
      'Only show options for today.',
      'supplement',
      'run-active',
    )

    fireEvent.change(input, { target: { value: 'Open calendar next.' } })
    fireEvent.click(queueMode)
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }))
    expect(onSubmitChatMessage).toHaveBeenLastCalledWith('Open calendar next.', 'queue', 'run-active')
  })

  it('shows supplement receipt and adoption status including its step', () => {
    renderConversationPanel({
      supplements: [
        { id: 's1', message: 'Only today', status: 'received' },
        { id: 's2', message: 'Prefer downtown', status: 'applied', step: 4 },
        { id: 's3', message: 'Old request', status: 'unapplied' },
      ],
    })

    expect(screen.getByText('Only today')).toBeTruthy()
    expect(screen.getByText('Received')).toBeTruthy()
    expect(screen.getByText('Applied from step 4')).toBeTruthy()
    expect(screen.getByText('Not applied')).toBeTruthy()
  })

  it('uses a structured question card for editable options and sends a separate next task to the queue', async () => {
    const onResolveExchange = vi.fn()
    const onSubmitChatMessage = vi.fn()
    renderConversationPanel({
      runId: 'run-question',
      deviceConnected: true,
      hasModelConfig: true,
      busyTask: { id: 'run-agent', label: 'Run agent', startedAt: 1000 },
      exchange: {
        id: 'exchange-2',
        kind: 'question',
        message: 'Which matching account should I select?',
        options: ['Personal account', 'Work account'],
      },
      onResolveExchange,
      onSubmitChatMessage,
    })

    expect(await screen.findByRole('heading', { name: 'The agent needs an answer' })).toBeTruthy()
    expect(screen.getByText('Next task · queued while this request is waiting')).toBeTruthy()
    const answer = screen.getByRole('textbox', { name: 'Your answer' })
    fireEvent.click(screen.getByRole('button', { name: 'Work account' }))
    expect(answer).toHaveProperty('value', 'Work account')
    fireEvent.change(screen.getByRole('textbox', { name: 'Chat message' }), {
      target: { value: 'Search for another account later.' },
    })
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }))
    expect(onSubmitChatMessage).toHaveBeenCalledWith('Search for another account later.', 'queue', 'run-question')
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
    expect(onResolveExchange).toHaveBeenCalledWith('exchange-2', 'answered', 'Work account')
  })

  it.each([true, false])('keeps a follow-up draft out of the offline queue (phone connected: %s)', (deviceConnected) => {
    const onSubmitChatMessage = vi.fn()
    renderConversationPanel({
      runId: 'run-takeover', deviceConnected, hasModelConfig: !deviceConnected,
      exchange: { id: 'awaiting-user', kind: 'takeover', message: 'Choose a seat' },
      onSubmitChatMessage,
    })
    const copy = APP_COPY['en-US']
    expect(screen.getByText(copy.chatQueueOffline)).toBeTruthy()
    expect(screen.queryByText(copy.chatIntentNextTask)).toBeNull()
    const composer = screen.getByRole('textbox', { name: 'Chat message' })
    expect(composer.getAttribute('placeholder')).toBe(deviceConnected ? copy.chatPlaceholderNeedsModel : copy.chatPlaceholderNeedsDevice)
    fireEvent.change(composer, { target: { value: 'Open calendar' } })
    fireEvent.keyDown(composer, { key: 'Enter' })
    expect(screen.getByRole('button', { name: copy.chatQueueOffline })).toHaveProperty('disabled', true)
    expect(composer).toHaveProperty('value', 'Open calendar')
    expect(onSubmitChatMessage).not.toHaveBeenCalled()
  })

  it('does not silently requeue an unsent supplement after its run ends', () => {
    const onSubmitChatMessage = vi.fn()
    const props: Parameters<typeof ConversationPanel>[0] = {
      activeThreadId: 'thread-current',
      busyTask: { id: 'run-agent', label: 'Run agent', startedAt: 1000 },
      conversation: [],
      runId: 'run-ended',
      historySidebarOpen: false,
      onCloseHistorySidebar: vi.fn(),
      onDeleteThread: vi.fn(),
      onExecutePendingStep: vi.fn(),
      onOpenRunLog: vi.fn(),
      onPauseRun: vi.fn(),
      onResumeRun: vi.fn(),
      onSelectThread: vi.fn(),
      onStartNewChat: vi.fn(),
      onStopRun: vi.fn(),
      onSubmitChatMessage,
      onToggleHistorySidebar: vi.fn(),
      pendingStep: null,
      queuedChatMessageCount: 0,
      threadSummaries: [],
    }
    const { rerender } = render(
      <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
        <ConversationPanel {...props} />
      </AppProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Supplement this run' }))
    const input = screen.getByRole('textbox', { name: 'Chat message' })
    fireEvent.change(input, { target: { value: 'Keep the same filters.' } })
    rerender(
      <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
        <ConversationPanel {...props} busyTask={null} />
      </AppProvider>,
    )
    expect(screen.getByText('This run has ended. Choose “Queue next task” before sending.')).toBeTruthy()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onSubmitChatMessage).not.toHaveBeenCalled()
    expect(input).toHaveProperty('value', 'Keep the same filters.')
    fireEvent.click(screen.getByRole('button', { name: 'Queue next task' }))
    fireEvent.click(screen.getByRole('button', { name: /^send$/i }))
    expect(onSubmitChatMessage).toHaveBeenCalledWith('Keep the same filters.')
  })

  it('routes manual phone takeover outcomes by exchange id and automatically reports timeout', async () => {
    const onResolveExchange = vi.fn()
    renderConversationPanel({
      exchange: {
        id: 'takeover-7',
        kind: 'takeover',
        message: 'Complete verification in the banking app.',
      },
      onResolveExchange,
    })
    expect(await screen.findByRole('heading', { name: 'Take over the phone' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    expect(onResolveExchange).toHaveBeenCalledWith('takeover-7', 'skipped', undefined)

    cleanup()
    onResolveExchange.mockClear()
    vi.useFakeTimers()
    const expiresAt = Date.now() + 1000
    renderConversationPanel({
      exchange: { id: 'takeover-expired', kind: 'takeover', message: 'Handle this', expiresAt },
      onResolveExchange,
    })
    await act(async () => Promise.resolve())
    act(() => vi.advanceTimersByTime(1000))
    expect(onResolveExchange).toHaveBeenCalledWith('takeover-expired', 'timeout')
  })

  it('preserves each chat draft independently while switching threads', () => {
    const props: Parameters<typeof ConversationPanel>[0] = {
      activeThreadId: 'thread-a',
      busyTask: null,
      conversation: [],
      historySidebarOpen: false,
      onCloseHistorySidebar: vi.fn(),
      onDeleteThread: vi.fn(),
      onExecutePendingStep: vi.fn(),
      onOpenRunLog: vi.fn(),
      onPauseRun: vi.fn(),
      onResumeRun: vi.fn(),
      onSelectThread: vi.fn(),
      onStartNewChat: vi.fn(),
      onStopRun: vi.fn(),
      onSubmitChatMessage: vi.fn(),
      onToggleHistorySidebar: vi.fn(),
      pendingStep: null,
      queuedChatMessageCount: 0,
      threadSummaries: [],
    }
    const { rerender } = render(
      <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
        <ConversationPanel {...props} />
      </AppProvider>,
    )
    fireEvent.change(screen.getByRole('textbox', { name: 'Chat message' }), {
      target: { value: 'Draft for thread A' },
    })
    rerender(
      <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
        <ConversationPanel {...props} activeThreadId="thread-b" />
      </AppProvider>,
    )
    fireEvent.change(screen.getByRole('textbox', { name: 'Chat message' }), {
      target: { value: 'Draft for thread B' },
    })
    rerender(
      <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
        <ConversationPanel {...props} activeThreadId="thread-a" />
      </AppProvider>,
    )
    expect(screen.getByRole('textbox', { name: 'Chat message' })).toHaveProperty('value', 'Draft for thread A')
    rerender(
      <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
        <ConversationPanel {...props} activeThreadId="thread-b" />
      </AppProvider>,
    )
    expect(screen.getByRole('textbox', { name: 'Chat message' })).toHaveProperty('value', 'Draft for thread B')
  })

  it('saves history as a reusable local template and fills repeated fields only once', async () => {
    // Keep module compilation outside the time budget for opening the dialog.
    await import('./TaskTemplateDialog')
    const onSubmitChatMessage = vi.fn()
    renderConversationPanel({
      conversation: [{ id: 'history-1', role: 'user', content: 'Search {{date}} from {{city}} and compare {{city}} results.' }],
      onSubmitChatMessage,
    })
    fireEvent.click(screen.getByRole('button', { name: /^Save message as template: Search/ }))
    expect(await screen.findByRole('dialog', { name: 'Templates' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Template name'), { target: { value: 'Daily search' } })
    expect(screen.getByLabelText('Task template')).toHaveProperty(
      'value',
      'Search {{date}} from {{city}} and compare {{city}} results.',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save template' }))
    expect(JSON.parse(localStorage.getItem('webdroid.taskTemplates.v1') ?? '[]')).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: 'Use template Daily search' }))
    expect(screen.getByRole('textbox', { name: 'date' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'city' })).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'date' }), { target: { value: 'Friday' } })
    fireEvent.change(screen.getByRole('textbox', { name: 'city' }), { target: { value: 'Osaka' } })
    fireEvent.click(screen.getByRole('button', { name: 'Use in draft' }))
    expect(screen.getByRole('textbox', { name: 'Chat message' })).toHaveProperty(
      'value',
      'Search Friday from Osaka and compare Osaka results.',
    )
    expect(JSON.parse(localStorage.getItem('webdroid.taskTemplates.v1') ?? '[]')[0].prompt).toBe(
      'Search {{date}} from {{city}} and compare {{city}} results.',
    )
    expect(screen.getByRole('button', { name: /^send$/i })).toHaveProperty('disabled', false)
    expect(onSubmitChatMessage).not.toHaveBeenCalled()
  })

  it('cancels template filling without changing the existing draft and does not retain old field values', async () => {
    saveTaskTemplate('Commute', 'Check {{date}} from {{from}} to {{to}}.', { id: 'commute', now: 10 })
    renderConversationPanel()
    const input = screen.getByRole('textbox', { name: 'Chat message' })
    fireEvent.change(input, { target: { value: 'Keep this edited draft.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Templates' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Use template Commute' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'date' }), { target: { value: 'Monday' } })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(input).toHaveProperty('value', 'Keep this edited draft.')

    fireEvent.click(screen.getByRole('button', { name: 'Templates' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Use template Commute' }))
    expect(screen.getByRole('textbox', { name: 'date' })).toHaveProperty('value', '')
  })

  it('shows run status and reveals a latest-message control when scrolled away from bottom', () => {
    renderConversationPanel({
      busyTask: { id: 'run-agent', label: 'Run agent', startedAt: 1000 },
      conversation: [
        { id: 'u1', role: 'user', content: 'Open Settings.' },
        { id: 'o1', role: 'observation', content: 'Captured current screen.' },
      ],
    })

    const chatStream = screen.getByLabelText('Conversation')
    Object.defineProperty(chatStream, 'scrollHeight', { configurable: true, value: 1000 })
    Object.defineProperty(chatStream, 'clientHeight', { configurable: true, value: 400 })
    Object.defineProperty(chatStream, 'scrollTop', {
      configurable: true,
      writable: true,
      value: 0,
    })
    fireEvent.scroll(chatStream)

    expect(screen.getByRole('status').textContent).toContain('Run agent')
    expect(screen.getByRole('button', { name: /scroll to latest/i })).toBeTruthy()
  })

  it('offers an explicit way to reveal messages hidden by the render cap', () => {
    const conversation = Array.from({ length: 165 }, (_, index) => ({
      id: `message-${index}`,
      role: 'user' as const,
      content: `Message ${index}`,
    }))

    renderConversationPanel({ conversation })

    const loadEarlier = screen.getByRole('button', { name: /show 5 earlier messages/i })
    expect(screen.queryByText('Message 0')).toBeNull()

    fireEvent.click(loadEarlier)
    expect(screen.getByText('Message 0')).toBeTruthy()
  })

  it('explains disabled chat without showing advanced run actions or an inert execute button', () => {
    renderConversationPanel()

    expect(screen.getByRole('button', { name: 'Type a message first.' }).getAttribute('title')).toBe(
      'Type a message first.',
    )
    expect(screen.queryByText('Advanced/debug')).toBeNull()
    expect(screen.queryByRole('button', { name: /plan next step/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /run agent/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /^execute$/i })).toBeNull()
  })

  it('does not keep max steps in the conversation panel after moving it to settings', () => {
    renderConversationPanel()

    expect(screen.queryByLabelText(/max steps/i)).toBeNull()
  })

  it('renders a task-template library entry next to the composer', async () => {
    renderConversationPanel()

    expect(screen.getByRole('button', { name: 'Templates' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Templates' }))
    expect(await screen.findByRole('dialog', { name: 'Templates' })).toBeTruthy()
    expect(screen.getByText('No templates saved yet.')).toBeTruthy()
  })

  it('shows a read error instead of an empty library and preserves the template editor on failed save', async () => {
    const key = 'webdroid.taskTemplates.v1'
    localStorage.setItem(key, '{')
    renderConversationPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Templates' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Templates' }))
    expect(dialog.getByRole('alert').textContent).toContain('Could not read all templates')
    expect(dialog.queryByText('No templates saved yet.')).toBeNull()
    fireEvent.click(dialog.getByRole('button', { name: 'Save as template' }))
    fireEvent.change(dialog.getByLabelText('Template name'), { target: { value: 'Train' } })
    fireEvent.change(dialog.getByLabelText('Task template'), { target: { value: 'Check tomorrow' } })
    fireEvent.click(dialog.getByRole('button', { name: 'Save template' }))
    expect(dialog.getByLabelText('Task template')).toHaveProperty('value', 'Check tomorrow')
    expect(localStorage.getItem(key)).toBe('{')
  })

  it('refreshes an open template library after a save or clear in another tab', async () => {
    renderConversationPanel()
    fireEvent.click(screen.getByRole('button', { name: 'Templates' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Templates' }))
    saveTaskTemplate('Train', 'Check tomorrow')
    fireEvent(window, new StorageEvent('storage', { key: 'webdroid.taskTemplates.v1' }))
    expect(dialog.getByRole('button', { name: 'Use template Train' })).toBeTruthy()
    localStorage.clear()
    fireEvent(window, new StorageEvent('storage', { key: null }))
    expect(dialog.getByText('No templates saved yet.')).toBeTruthy()
  })

  it('hides the pending action panel when there is no pending step', () => {
    renderConversationPanel({ pendingStep: null })

    expect(document.querySelector('.pending-action')).toBeNull()
    expect(screen.queryByText('Pending action')).toBeNull()
    expect(screen.queryByText('None')).toBeNull()
  })

  it('keeps the pending action panel for a real pending step', () => {
    const pendingStep = {
      index: 2,
      action: {
        action: 'tap',
        x: 120,
        y: 240,
        reason: 'open Wi-Fi',
      },
      preview: 'tap at 120, 240 - open Wi-Fi',
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
    } as AgentStep

    renderConversationPanel({ pendingStep })

    const pendingAction = document.querySelector('.pending-action')
    const chatStream = document.querySelector('.chat-stream')
    expect(pendingAction).toBeTruthy()
    expect(pendingAction?.tagName).toBe('ARTICLE')
    expect(pendingAction?.getAttribute('aria-label')).toBe('Pending action: Tap')
    expect(pendingAction?.parentElement).toBe(chatStream)
    expect(pendingAction?.querySelector('.agent-step-action-icon.pending-action-icon svg')).toBeTruthy()
    expect(within(pendingAction as HTMLElement).getByText('Pending action')).toBeTruthy()
    expect(within(pendingAction as HTMLElement).getByText('Step 2')).toBeTruthy()
    expect(pendingAction?.querySelector('.pending-action-meta')).toBeTruthy()
    expect(within(pendingAction as HTMLElement).getByText('10 ms')).toBeTruthy()
    expect(within(pendingAction as HTMLElement).getByText('tap')).toBeTruthy()
    expect(within(pendingAction as HTMLElement).queryByText('Total 10 ms')).toBeNull()
    expect(within(pendingAction as HTMLElement).getByText('Tap')).toBeTruthy()
    expect(within(pendingAction as HTMLElement).getByText('open Wi-Fi')).toBeTruthy()
    expect(within(pendingAction as HTMLElement).queryByText('tap (120, 240)')).toBeNull()
    expect(pendingAction?.querySelector('.pending-action-preview')).toBeTruthy()
    expect(
      within(pendingAction as HTMLElement).getByRole('button', { name: /^execute$/i }),
    ).toBeTruthy()
  })

  it('shows only the nested reason for detailed pending repeat actions', () => {
    const pendingStep = {
      index: 52,
      action: {
        action: 'repeat',
        count: 10,
        actionToRepeat: {
          action: 'swipe',
          fromX: 350,
          fromY: 520,
          toX: 350,
          toY: 1260,
          durationMs: 400,
          reason: '当前商品列表已到底部，按用户要求在广告/逛街任务期间反向持续滑动保持活跃并继续累计金币',
        },
        delayMs: 1000,
      },
      preview:
        'repeat 10x swipe (350, 520) -> (350, 1260), 400ms, 1000ms delay - 当前商品列表已到底部，按用户要求在广告/逛街任务期间反向持续滑动保持活跃并继续累计金币',
      timing: { captureMs: 1, currentAppMs: 2, modelMs: 3, parseMs: 4, totalMs: 10 },
    } as AgentStep

    renderConversationPanel({ pendingStep })

    const pendingAction = document.querySelector('.pending-action') as HTMLElement

    expect(within(pendingAction).getByText('Repeat')).toBeTruthy()
    expect(
      within(pendingAction).getByText(
        '当前商品列表已到底部，按用户要求在广告/逛街任务期间反向持续滑动保持活跃并继续累计金币',
      ),
    ).toBeTruthy()
    expect(within(pendingAction).queryByText(/repeat 10x swipe/)).toBeNull()
  })
})
