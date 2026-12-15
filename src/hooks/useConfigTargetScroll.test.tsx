// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useConfigTargetScroll } from './useConfigTargetScroll'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('useConfigTargetScroll', () => {
  it('expands the target when the lazy drawer mounts and leaves the next visit alone', () => {
    document.body.innerHTML = '<section id="config-model"><details></details></section>'
    const section = document.getElementById('config-model')!
    const scroll = vi.fn()
    section.scrollIntoView = scroll
    const details = section.querySelector('details')!
    const { rerender, unmount } = renderHook(() => useConfigTargetScroll('model'))
    expect(details.open).toBe(true)
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' })
    details.open = false
    rerender()
    unmount()
    renderHook(() => useConfigTargetScroll(null))
    expect(details.open).toBe(false)
    expect(scroll).toHaveBeenCalledOnce()
  })

  it('respects reduced motion and can open a details target itself', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }))
    document.body.innerHTML = '<details id="config-options"></details>'
    const details = document.querySelector('details')!
    details.scrollIntoView = vi.fn()
    renderHook(() => useConfigTargetScroll('options'))
    expect(details.open).toBe(true)
    expect(details.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'instant' })
  })
})
