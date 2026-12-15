// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isPageInUse, requestTaskNotificationPermission, showTaskNotification } from './taskNotifications'

describe('isPageInUse', () => {
  it('is true only when the page is visible AND the window has focus', () => {
    expect(isPageInUse({ visibilityState: 'visible', hasFocus: () => true })).toBe(true)
  })

  it('is false for a background tab or minimized window', () => {
    expect(isPageInUse({ visibilityState: 'hidden', hasFocus: () => true })).toBe(false)
  })

  it('is false when the window is visible but another app has focus', () => {
    // The common case for a long run: the page is on screen, the user is elsewhere.
    expect(isPageInUse({ visibilityState: 'visible', hasFocus: () => false })).toBe(false)
  })

  it('treats an unreadable document as "not in use" so the notification still goes out', () => {
    expect(isPageInUse(undefined)).toBe(false)
    expect(
      isPageInUse({
        visibilityState: 'visible',
        hasFocus: () => {
          throw new Error('blocked')
        },
      }),
    ).toBe(false)
  })
})

describe('showTaskNotification', () => {
  const created: Array<{ title: string; options: NotificationOptions | undefined }> = []

  class MockNotification {
    static permission: NotificationPermission = 'granted'
    constructor(title: string, options?: NotificationOptions) {
      created.push({ title, options })
    }
  }

  function setPageState(visibility: DocumentVisibilityState, focused: boolean) {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
    vi.spyOn(document, 'hasFocus').mockReturnValue(focused)
  }

  beforeEach(() => {
    created.length = 0
    MockNotification.permission = 'granted'
    Object.defineProperty(globalThis, 'Notification', { configurable: true, value: MockNotification })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    // Drop the own-property override so jsdom's prototype getter applies again.
    delete (document as unknown as Record<string, unknown>).visibilityState
  })

  it('reports denied when a browser rejects a permission prompt', async () => {
    MockNotification.permission = 'default'
    Object.defineProperty(MockNotification, 'requestPermission', {
      configurable: true,
      value: vi.fn().mockRejectedValue(new Error('Not supported')),
    })
    await expect(requestTaskNotificationPermission()).resolves.toBe('denied')
  })

  it('stays quiet while the user is looking at the page', () => {
    setPageState('visible', true)

    expect(showTaskNotification({ title: 'Done', detail: '3 steps' })).toBe(false)
    expect(created).toHaveLength(0)
  })

  it('notifies when the tab is in the background', () => {
    setPageState('hidden', false)

    expect(showTaskNotification({ title: 'Done', detail: '3 steps' })).toBe(true)
    expect(created).toEqual([
      { title: 'Done', options: expect.objectContaining({ body: '3 steps' }) },
    ])
  })

  it('notifies when the window is visible but unfocused', () => {
    setPageState('visible', false)

    expect(showTaskNotification({ title: 'Done' })).toBe(true)
    expect(created).toHaveLength(1)
  })

  it('still respects the permission check first', () => {
    setPageState('hidden', false)
    MockNotification.permission = 'denied'

    expect(showTaskNotification({ title: 'Done' })).toBe(false)
    expect(created).toHaveLength(0)
  })
})
