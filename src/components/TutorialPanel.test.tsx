// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_COPY } from '../lib/appCopy'
import { TutorialPanel } from './TutorialPanel'

afterEach(cleanup)

const copy = APP_COPY['en-US']

describe('TutorialPanel', () => {
  it('takes focus on open so its heading is announced', () => {
    render(<TutorialPanel copy={copy} onClose={vi.fn()} />)

    expect(document.activeElement).toBe(screen.getByLabelText(copy.tutorial))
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

  it('closes through its close button', () => {
    const onClose = vi.fn()
    render(<TutorialPanel copy={copy} onClose={onClose} />)

    screen.getByLabelText(copy.closeTutorial).click()

    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
