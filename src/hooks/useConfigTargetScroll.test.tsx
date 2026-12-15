// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useConfigTargetScroll } from './useConfigTargetScroll'

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

describe('useConfigTargetScroll', () => {
  it('keeps a requested destination until the lazy configuration panel mounts', async () => {
    const scrollIntoView = vi.fn()
    const { result, rerender } = renderHook(({ open }) => useConfigTargetScroll(open, () => undefined), {
      initialProps: { open: false },
    })

    act(() => result.current('model'))
    rerender({ open: true })
    await act(async () => {
      document.body.insertAdjacentHTML('beforeend', '<section id="config-model"><details></details></section>')
      const target = document.getElementById('config-model') as HTMLElement
      target.scrollIntoView = scrollIntoView
      await Promise.resolve()
    })

    await waitFor(() => expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' }))
    expect((document.querySelector('#config-model details') as HTMLDetailsElement).open).toBe(true)
  })

  it('scrolls immediately when the selected section already exists', () => {
    const scrollIntoView = vi.fn()
    document.body.insertAdjacentHTML('beforeend', '<section id="config-options"></section>')
    document.getElementById('config-options')!.scrollIntoView = scrollIntoView
    const { result, rerender } = renderHook(({ open }) => useConfigTargetScroll(open, () => undefined), {
      initialProps: { open: false },
    })
    act(() => result.current('options'))
    rerender({ open: true })
    expect(scrollIntoView).toHaveBeenCalledOnce()
  })
})
