// @vitest-environment jsdom
import { cleanup, fireEvent, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useDialogFocusTrap } from './useDialogFocusTrap'

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

function openDialog() {
  const root = document.createElement('div')
  root.innerHTML = '<button>First</button><fieldset disabled><input></fieldset><button>Last</button>'
  document.body.append(root)
  const containerRef = { current: root }
  renderHook(() => useDialogFocusTrap({ active: true, containerRef }))
  return root.querySelectorAll('button')
}

describe('useDialogFocusTrap', () => {
  it('skips controls disabled by a fieldset in both directions', () => {
    const [first, last] = openDialog()
    expect(document.activeElement).toBe(first)
    fireEvent.keyDown(window, { key: 'Tab' })
    expect(document.activeElement).toBe(last)
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true })
    expect(document.activeElement).toBe(first)
  })

  it.each(['isComposing', 'ctrlKey', 'metaKey', 'altKey'])('leaves Tab with %s alone', (modifier) => {
    const [first] = openDialog()
    expect(fireEvent.keyDown(window, { key: 'Tab', [modifier]: true })).toBe(true)
    expect(document.activeElement).toBe(first)
  })
})
