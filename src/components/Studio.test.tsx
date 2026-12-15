// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { Studio } from './Studio'
import { AppProvider } from './AppContext'
import { APP_COPY } from '../lib/appCopy'

vi.mock('./AutomationsPanel', () => ({
  AutomationsPanel: () => <div><button type="button">New workflow</button><button type="button">Use example</button></div>,
}))

afterEach(cleanup)

function makeProps(initial: ComponentProps<typeof Studio>['initial']) {
  const thread = { id: 'thread-1', title: 'Test', createdAt: 1, updatedAt: 1, messages: [], turns: [], events: [], runs: [] } as never
  return {
    zh: false,
    initial,
    close: vi.fn(),
    ask: { zh: false, screen: null, busy: false, refreshing: false, onDraft: vi.fn(), ready: false, client: {} as never, model: {} as never },
    voice: { zh: false, phone: undefined, onDraft: vi.fn(), onDraftChange: vi.fn() },
    plans: {} as never,
    routes: { zh: false, routes: {} as never, device: { devices: { available: [], activeId: undefined } } as never, runTask: vi.fn(), blocked: false },
    models: { zh: false, models: {} as never },
    memory: { zh: false, items: [], enabled: false, onEnable: vi.fn(), onSave: vi.fn() },
    knowledge: { zh: false, cards: {}, onChange: vi.fn() },
    queue: { items: [], cancel: vi.fn(), edit: vi.fn() } as never,
    results: { zh: false, thread, onDraft: vi.fn() },
  } as unknown as ComponentProps<typeof Studio>
}

function renderStudio(initial: ComponentProps<typeof Studio>['initial']) {
  const props = makeProps(initial)
  return render(<AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}><Studio {...props} /></AppProvider>)
}

describe('Studio keyboard navigation', () => {
  it('moves focus into a selected tool and begins tab navigation among its controls', async () => {
    renderStudio('plans')
    const create = await screen.findByRole('button', { name: 'New workflow' })
    await waitFor(() => expect(document.activeElement).toBe(create))

    fireEvent.keyDown(window, { key: 'Tab' })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Use example' })))
  })

  it('places a newly selected tool home-page action within one Tab press', async () => {
    renderStudio('home')
    fireEvent.click(screen.getByRole('button', { name: /workflows/i }))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'New workflow' })))
  })

  it('restores the original tool and scroll position after navigating in the sidebar', () => {
    renderStudio('home')
    const nav = screen.getByRole('navigation')
    nav.scrollTop = 480
    fireEvent.click(screen.getByRole('button', { name: /App guides/ }))
    nav.scrollTop = 32
    fireEvent.click(screen.getByRole('button', { name: 'Workflows' }))
    fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
    expect(screen.getByRole('navigation').scrollTop).toBe(480)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /App guides/ }))
  })

  it('shows new results from the top and preserves the desktop search after Enter', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    try {
      renderStudio('home')
      const nav = screen.getByRole('navigation')
      const search = screen.getByRole('searchbox')
      nav.scrollTop = 220
      fireEvent.change(search, { target: { value: '定时' } })
      expect(nav.scrollTop).toBe(0)
      fireEvent.keyDown(search, { key: 'Enter' })
      fireEvent.click(screen.getByRole('button', { name: 'Tools' }))
      expect(document.activeElement).toBe(screen.getByDisplayValue('定时'))
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('keeps mobile keyboards closed on entry to text-first tools', () => {
    renderStudio('knowledge')
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'App guides' }))
  })

  it('focuses the tool title when no interactive control is available', () => {
    renderStudio('home')
    fireEvent.click(screen.getByRole('button', { name: /Task queue/ }))
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Task queue' }))
  })
})
