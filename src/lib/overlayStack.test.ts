// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  hasOpenOverlay,
  openOverlayCount,
  pushOverlayLayer,
  resetOverlayStackForTests,
  subscribeOverlayStack,
} from './overlayStack'

afterEach(() => {
  resetOverlayStackForTests()
})

function pressEscape() {
  window.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
}

describe('overlayStack', () => {
  it('routes Escape to the top-most layer only', () => {
    const outer = vi.fn()
    const inner = vi.fn()
    const popOuter = pushOverlayLayer(outer)
    const popInner = pushOverlayLayer(inner)

    pressEscape()
    expect(inner).toHaveBeenCalledTimes(1)
    expect(outer).not.toHaveBeenCalled()

    popInner()
    pressEscape()
    expect(outer).toHaveBeenCalledTimes(1)

    popOuter()
    expect(hasOpenOverlay()).toBe(false)
  })

  it('ignores Escape while a native select is open', () => {
    const handler = vi.fn()
    pushOverlayLayer(handler)
    const select = document.createElement('select')

    select.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))

    expect(handler).not.toHaveBeenCalled()
  })

  it('counts open layers so shortcuts can be blocked, and notifies subscribers', () => {
    // App used to keep its own list of modal flags and missed the overlays owned by
    // child components, so global shortcuts fired straight through them.
    const seen: number[] = []
    const unsubscribe = subscribeOverlayStack(() => seen.push(openOverlayCount()))

    const popFirst = pushOverlayLayer(() => {})
    const popSecond = pushOverlayLayer(() => {})
    expect(openOverlayCount()).toBe(2)

    popFirst()
    expect(openOverlayCount()).toBe(1)

    popSecond()
    expect(openOverlayCount()).toBe(0)
    expect(seen).toEqual([1, 2, 1, 0])

    unsubscribe()
    pushOverlayLayer(() => {})()
    expect(seen).toEqual([1, 2, 1, 0])
  })

  it('lets a second Escape close the overlay after a select swallowed the first', () => {
    // A select keeps focus after its popup closes, so treating every Escape aimed at
    // it as "the popup's" left the dialog impossible to close from the keyboard.
    const handler = vi.fn()
    pushOverlayLayer(handler)
    const select = document.createElement('select')
    document.body.append(select)
    select.focus()

    select.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Escape' }))
    expect(handler).not.toHaveBeenCalled()
    expect(document.activeElement).not.toBe(select)

    pressEscape()
    expect(handler).toHaveBeenCalledTimes(1)

    select.remove()
  })
})
