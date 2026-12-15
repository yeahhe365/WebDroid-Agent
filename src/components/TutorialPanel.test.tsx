// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_COPY } from '../lib/appCopy'
import { TutorialPanel } from './TutorialPanel'

afterEach(cleanup)

const copy = APP_COPY['en-US']

describe('TutorialPanel', () => {
  it('reveals the tutorial and focuses it even when the page was scrolled down', () => {
    document.documentElement.scrollTop = 400
    render(<TutorialPanel copy={copy} onClose={vi.fn()} />)

    expect(document.documentElement.scrollTop).toBe(0)
    expect(document.activeElement).toBe(screen.getByLabelText(copy.tutorial))
  })

  it.each(['Escape', 'close button'])('returns focus to the tutorial trigger on %s', (action) => {
    const onClose = vi.fn()
    render(<>
      <button aria-controls="tutorial-panel">Guide</button>
      <TutorialPanel copy={copy} onClose={onClose} />
    </>)
    const close = screen.getByLabelText(copy.closeTutorial)
    close.focus()
    if (action === 'Escape') fireEvent.keyDown(close, { key: 'Escape' })
    else close.click()

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(document.activeElement).toBe(screen.getByText('Guide'))
  })

  it('does not trap focus, because it is inline content rather than a modal', () => {
    // It renders in normal flow with the toolbar still visible and usable above it.
    // A focus trap here would stop keyboard users from reaching the rest of the page;
    // every actual modal in this app is position:fixed with a backdrop, and this is not.
    const outside = document.createElement('button')
    outside.textContent = 'Toolbar button'
    document.body.append(outside)

    render(<TutorialPanel copy={copy} onClose={vi.fn()} />)

    outside.focus()

    expect(document.activeElement).toBe(outside)

    outside.remove()
  })

  it('does not steal focus from the workspace on Escape', () => {
    render(<>
      <button aria-controls="tutorial-panel">Guide</button>
      <TutorialPanel copy={copy} onClose={vi.fn()} />
      <textarea />
    </>)
    const composer = screen.getByRole('textbox')
    composer.focus()
    fireEvent.keyDown(composer, { key: 'Escape' })
    expect(document.activeElement).toBe(composer)
  })
})
