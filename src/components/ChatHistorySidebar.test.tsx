// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { APP_COPY } from '../lib/appCopy'
import { AppProvider } from './AppContext'
import { ChatHistorySidebar } from './ChatHistorySidebar'

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers() })

function openHistory(desktop = false) {
  vi.stubGlobal('matchMedia', () => ({ matches: desktop }))
  const close = vi.fn()
  const remove = vi.fn()
  const copy = APP_COPY['en-US']
  render(<AppProvider value={{ copy, locale: 'en-US' }}>
    <ChatHistorySidebar
      activeThreadId="a" busyTask={null} copy={copy} isOpen
      onNewChat={vi.fn()} onSelectThread={vi.fn()} onDeleteThread={remove} onClose={close}
      threadSummaries={[
        { id: 'a', title: 'Trip [A]', task: 'Buy tickets', createdAt: 1, updatedAt: 1, status: 'done' },
        { id: 'b', title: 'Trip B', task: 'Timetable', createdAt: 2, updatedAt: 2, status: 'done' },
      ]}
      loadHistoryMessages={async () => [{ id: 'm', role: 'user', content: 'Seat [a]' }]}
    />
  </AppProvider>)
  return { input: screen.getByRole('textbox'), close, remove }
}

it('highlights literal matches in titles and messages without changing case or the accessible label', async () => {
  const { input } = openHistory(true)
  expect(document.activeElement).toBe(input)
  fireEvent.change(input, { target: { value: '[a]' } })
  expect(await screen.findByRole('heading', { name: 'Search results · 2' })).toBeTruthy()
  const row = screen.getByRole('button', { name: 'Open chat Trip [A] · Buy tickets · Seat [a]' })
  expect(Array.from(row.querySelectorAll('mark'), mark => mark.textContent)).toEqual(['[A]', '[a]'])
})

it('keeps touch keyboards closed on entry, respects IME and dismisses nested dialogs before clearing the search', () => {
  const { input, close, remove } = openHistory()
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /close history/i }))
  fireEvent.change(input, { target: { value: 'Trip' } })
  fireEvent.keyDown(input, { key: 'Escape', isComposing: true })
  expect(input).toHaveProperty('value', 'Trip')
  fireEvent.click(screen.getByRole('button', { name: /delete chat trip b/i }))
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(remove).not.toHaveBeenCalled()
  expect(input).toHaveProperty('value', 'Trip')
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input).toHaveProperty('value', '')
  expect(document.activeElement).toBe(input)
  expect(close).not.toHaveBeenCalled()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(close).toHaveBeenCalledOnce()
})

it('paginates long history and clears an open delete prompt when its row disappears', async () => {
  const copy = APP_COPY['en-US']
  const remove = vi.fn()
  const summaries = Array.from({ length: 101 }, (_, i) => ({
    id: String(i), title: 'Chat ' + i, task: 'Task ' + i, createdAt: i, updatedAt: i, status: 'done' as const,
  }))
  function Sidebar({ rows, isOpen = true }: { rows: typeof summaries; isOpen?: boolean }) {
    return <AppProvider value={{ copy, locale: 'en-US' }}>
      <ChatHistorySidebar activeThreadId="0" busyTask={null} copy={copy} isOpen={isOpen}
        onNewChat={vi.fn()} onSelectThread={vi.fn()} onDeleteThread={remove} onClose={vi.fn()}
        threadSummaries={rows} />
    </AppProvider>
  }
  const view = render(<Sidebar rows={summaries} />)
  expect(screen.queryByRole('button', { name: /open chat chat 100/i })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show more (1)' }))
  expect(screen.getByRole('button', { name: /open chat chat 100/i })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /delete chat chat 100/i }))
  expect(screen.getByRole('dialog')).toBeTruthy()
  view.rerender(<Sidebar rows={summaries.slice(0, -1)} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  view.rerender(<Sidebar rows={summaries} />)
  fireEvent.click(screen.getByRole('button', { name: /delete chat chat 100/i }))
  expect(screen.getByRole('dialog')).toBeTruthy()
  view.rerender(<Sidebar rows={summaries} isOpen={false} />)
  expect(screen.queryByRole('dialog')).toBeNull()
  view.rerender(<Sidebar rows={summaries} />)
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('groups chats by local calendar date and shows a matching task summary', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2026, 0, 10, 12))
  const dateRows = [0, 1, 2, 8, 9].map((days, index) => {
    const date = new Date(2026, 0, 10 - days, 10).getTime()
    return { id: String(index), title: 'Trip ' + index, task: index === 0 ? 'Book a return ticket' : 'Trip ' + index, createdAt: date, updatedAt: date, status: 'done' as const }
  })
  render(<AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
    <ChatHistorySidebar activeThreadId='0' busyTask={null} copy={APP_COPY['en-US']} isOpen
      onNewChat={vi.fn()} onSelectThread={vi.fn()} onDeleteThread={vi.fn()} onClose={vi.fn()} threadSummaries={dateRows}/>
  </AppProvider>)
  for (const group of ['Today', 'Yesterday', 'Previous 7 days', 'Older']) {
    expect(screen.getByRole('heading', { name: group })).toBeTruthy()
  }
  expect(screen.getByText('Book a return ticket')).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'return ticket' } })
  const match = screen.getByRole('button', { name: /open chat trip 0.*book a return ticket/i })
  expect(Array.from(match.querySelectorAll('mark'), node => node.textContent)).toEqual(['return ticket'])
})
