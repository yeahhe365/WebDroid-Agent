// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { APP_COPY } from '../lib/appCopy'
import { AppProvider } from './AppContext'
import { ChatPanel } from './ChatPanel'
import { ReadAloud } from './ReadAloud'
import { VoicePanel } from './VoicePanel'
import './MarkdownContent'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const cn = { lang: 'zh-CN', localService: true }
const en = { lang: 'en-GB', localService: true }
const remote = { lang: 'en-US', localService: false }

function mockSpeech(voices = [remote, cn, en]) {
  vi.stubGlobal('SpeechSynthesisUtterance', class {
    text: string
    constructor(text: string) { this.text = text }
  })
  const lines: SpeechSynthesisUtterance[] = []
  const synth = Object.assign(new EventTarget(), {
    getVoices: vi.fn(() => voices), cancel: vi.fn(), speak: vi.fn((u: SpeechSynthesisUtterance) => lines.push(u)),
  })
  vi.stubGlobal('speechSynthesis', synth)
  const end = (i: number) => act(() => lines[i].onend!(new Event('end') as SpeechSynthesisEvent))
  return { synth, lines, end }
}

function answer(text: string, zh = false) {
  const locale = zh ? 'zh-CN' : 'en-US'
  return <AppProvider value={{ locale, copy: APP_COPY[locale] }}><ReadAloud content={text} /></AppProvider>
}

function click(name = 'Read aloud') {
  fireEvent.click(screen.getByRole('button', { name }))
}

it('reads rendered text only after a click, using a local voice matching the answer language', async () => {
  const { synth, lines, end } = mockSpeech()
  render(answer('**First.** [Second.](https://example.org)', true))
  await screen.findByRole('link')
  expect(synth.getVoices).not.toHaveBeenCalled()
  click('朗读回答')
  expect(lines[0]).toMatchObject({ voice: en, text: 'First.' })
  expect(lines).toHaveLength(1)
  end(0)
  expect(lines[1]).toMatchObject({ voice: en, text: 'Second.' })
  end(1)
  expect(screen.getByRole('button', { name: '朗读回答' })).toBeTruthy()
})

it('bounds long Chinese speech and ignores late events after a stop or restart', () => {
  const { synth, lines, end } = mockSpeech()
  render(answer('电'.repeat(160)))
  click()
  expect(lines[0].voice).toBe(cn)
  expect(lines[0].text.length).toBeLessThan(80)
  click('Stop reading')
  expect(synth.cancel).toHaveBeenCalledOnce()
  click()
  end(0)
  expect(lines).toHaveLength(2)
  end(1)
  expect(lines).toHaveLength(3)
  act(() => { window.dispatchEvent(new Event('pagehide')) })
  expect(synth.cancel).toHaveBeenCalledTimes(2)
})

it('rejects cloud voices and gives installation instructions for the missing language', () => {
  const { synth } = mockSpeech([remote, cn])
  render(answer('English only'))
  click()
  expect(screen.getByRole('alert').textContent).toContain('local English voice')
  expect(synth.speak).not.toHaveBeenCalled()
})

it('waits for delayed browser voices, permits cancellation and times out when none arrive', () => {
  vi.useFakeTimers()
  const { synth, lines } = mockSpeech([])
  render(answer('中文', true))
  click('朗读回答')
  click('停止朗读')
  act(() => { synth.dispatchEvent(new Event('voiceschanged')) })
  expect(lines).toHaveLength(0)
  click('朗读回答')
  act(() => { vi.advanceTimersByTime(2000) })
  expect(screen.getByRole('alert').textContent).toContain('安装中文本机语音')
  click('朗读回答')
  synth.getVoices.mockReturnValue([cn])
  act(() => { synth.dispatchEvent(new Event('voiceschanged')) })
  expect(lines[0].voice).toBe(cn)
})

it('stops before microphone capture and ignores any remaining speech', () => {
  const { synth, lines, end } = mockSpeech()
  const start = vi.fn()
  vi.stubGlobal('SpeechRecognition', function () { return { start, abort: vi.fn() } })
  render(<>{answer('First. Second.')}<VoicePanel zh={false} onDraft={vi.fn()} /></>)
  click()
  click('Start speaking')
  expect(synth.cancel).toHaveBeenCalledBefore(start)
  end(0)
  expect(lines).toHaveLength(1)
})

it('offers only assistant answers and stops when the same message id appears in another chat', () => {
  const { synth } = mockSpeech()
  const panel = (id: string) => <AppProvider value={{ locale: 'en-US', copy: APP_COPY['en-US'] }}>
    <ChatPanel activeThreadId={id} conversation={[
      { id: 'question', role: 'user', content: 'Test' }, { id: 'tool', role: 'observation', content: 'Tool' },
      { id: 'answer', role: 'assistant', content: 'Hello' },
    ]} busyTask={null} historySidebarOpen={false} pendingStep={null} queuedChatMessageCount={0} threadSummaries={[]}
      onCloseHistorySidebar={vi.fn()} onDeleteThread={vi.fn()} onExecutePendingStep={vi.fn()} onOpenRunLog={vi.fn()}
      onPauseRun={vi.fn()} onResumeRun={vi.fn()} onSelectThread={vi.fn()} onStartNewChat={vi.fn()} onStopRun={vi.fn()}
      onSubmitChatMessage={vi.fn()} onToggleHistorySidebar={vi.fn()} />
  </AppProvider>
  const chat = render(panel('a'))
  click()
  chat.rerender(panel('b'))
  expect(synth.cancel).toHaveBeenCalledOnce()
  expect(screen.getByRole('button', { name: 'Read aloud' })).toBeTruthy()
})
