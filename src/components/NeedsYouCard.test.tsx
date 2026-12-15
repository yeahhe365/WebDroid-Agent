// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_COPY } from '../lib/appCopy'
import { AppProvider } from './AppContext'
import { NeedsYouCard } from './NeedsYouCard'

afterEach(cleanup)

function renderCard(props: Partial<Parameters<typeof NeedsYouCard>[0]> = {}, locale: keyof typeof APP_COPY = 'en-US') {
  const onContinue = vi.fn()
  const onOpenRunLog = vi.fn()
  render(
    <AppProvider value={{ copy: APP_COPY[locale], locale }}>
      <NeedsYouCard
        onContinue={onContinue}
        onOpenRunLog={onOpenRunLog}
        status="awaiting_takeover"
        {...props}
      />
    </AppProvider>,
  )
  return { onContinue, onOpenRunLog }
}

describe('NeedsYouCard', () => {
  it('turns a captcha takeover into one clear action', () => {
    const { onContinue, onOpenRunLog } = renderCard({ message: 'Please complete the captcha.' })

    expect(screen.getByRole('heading', { name: 'Complete the verification' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Handled — continue' }))
    expect(onContinue).toHaveBeenCalledWith(APP_COPY['en-US'].resumeAfterTakeoverMessage)

    fireEvent.click(screen.getByRole('button', { name: 'View process' }))
    expect(onOpenRunLog).toHaveBeenCalledTimes(1)
  })

  it('lets a takeover be retried when the controller rejects synchronously', () => {
    const onResolveExchange = vi.fn()
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(undefined)
    renderCard({
      exchange: { id: 'takeover-1', kind: 'takeover', message: 'Check the phone.' },
      onResolveExchange,
    })

    const handled = screen.getByRole('button', { name: 'Handled' })
    fireEvent.click(handled)
    fireEvent.click(handled)

    expect(onResolveExchange).toHaveBeenCalledTimes(2)
    expect(onResolveExchange).toHaveBeenNthCalledWith(1, 'takeover-1', 'handled', undefined)
    expect(onResolveExchange).toHaveBeenNthCalledWith(2, 'takeover-1', 'handled', undefined)
  })

  it('unlocks a takeover after an asynchronous controller rejection', async () => {
    const onResolveExchange = vi.fn()
      .mockRejectedValueOnce(new Error('wrong phone'))
      .mockResolvedValueOnce(undefined)
    renderCard({
      exchange: { id: 'takeover-async', kind: 'takeover', message: 'Check the phone.' },
      onResolveExchange,
    })

    const handled = screen.getByRole('button', { name: 'Handled' })
    fireEvent.click(handled)
    await waitFor(() => expect(onResolveExchange).toHaveBeenCalledTimes(1))
    fireEvent.click(handled)
    await waitFor(() => expect(onResolveExchange).toHaveBeenCalledTimes(2))
  })

  it('uses the structured takeover kind even when the message mentions another flow', () => {
    renderCard({
      message: 'Please complete the captcha.',
      takeoverKind: 'login',
    })

    expect(screen.getByRole('heading', { name: 'Sign in to continue' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Complete the verification' })).toBeNull()
  })


  it('focuses the composer instead of sending a canned answer', () => {
    const onAnswer = vi.fn()
    const onResume = vi.fn()
    const { onContinue } = renderCard({
      message: 'Which Wi-Fi network should I use?',
      onAnswer,
      onResume,
      status: 'awaiting_review',
    })

    expect(screen.getByRole('heading', { name: 'The agent needs an answer' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Answer below' }))
    expect(onAnswer).toHaveBeenCalledTimes(1)
    expect(onResume).not.toHaveBeenCalled()
    expect(onContinue).not.toHaveBeenCalled()
  })

  it('uses the structured review kind for answer and confirmation cards', () => {
    renderCard({
      message: 'Which account should I use',
      reviewKind: 'answer',
      status: 'awaiting_review',
    })
    expect(screen.getByRole('heading', { name: 'The agent needs an answer' })).toBeTruthy()
  })

  it('renders a real paused run with a resume action', () => {
    const onResume = vi.fn()
    const { onContinue } = renderCard({
      status: 'paused',
      onResume,
    })

    expect(screen.getByRole('heading', { name: 'Paused' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Resume run' }))
    expect(onResume).toHaveBeenCalledTimes(1)
    expect(onContinue).not.toHaveBeenCalled()
  })

  it('renders an aborted run as paused with a continue action', () => {
    const { onContinue } = renderCard({
      failureClass: 'aborted',
      message: 'Run stopped',
      status: 'stopped',
    })

    expect(screen.getByRole('heading', { name: 'Paused' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onContinue).toHaveBeenCalledWith(APP_COPY['en-US'].continueAfterStopMessage)
  })

  it.each([
    ['awaiting_review', 'confirm', undefined, 'Continue'],
    ['awaiting_review', 'other', undefined, 'Continue'],
    ['awaiting_review', 'max_steps', undefined, 'Continue'],
    ['awaiting_review', 'limit', undefined, 'Continue'],
    ['awaiting_takeover', undefined, undefined, 'Handled — continue'],
    ['error', undefined, 'model_transport', 'Try again'],
    ['stopped', undefined, 'loop_guard', 'Try again'],
    ['stopped', undefined, 'aborted', 'Continue'],
  ] as const)('keeps the task when resuming %s / %s / %s', (status, reviewKind, failureClass, label) => {
    const onResume = vi.fn()
    const { onContinue } = renderCard({ status, reviewKind, failureClass, onResume })
    fireEvent.click(screen.getByRole('button', { name: label }))
    expect(onResume).toHaveBeenCalledTimes(1)
    expect(onContinue).not.toHaveBeenCalled()
  })

  it.each([
    ['zh-CN', 'awaiting_review', '请先核对手机上的操作结果', '打开运行日志'],
    ['en-US', 'error', 'Check the result on your phone', 'Open run log'],
  ] as const)('only offers the log after an uncertain write in %s', (locale, status, title, action) => {
    const onResume = vi.fn()
    const onAnswer = vi.fn()
    const { onOpenRunLog, onContinue } = renderCard({
      status, onResume, onAnswer, failureClass: 'device_write_unknown', message: 'Temporary failure. Retry?',
    }, locale)

    expect(screen.getByRole('heading', { name: title })).toBeTruthy()
    expect(screen.getByText(APP_COPY[locale].needsYouUnknownWriteBody)).toBeTruthy()
    expect(screen.queryByText('Temporary failure. Retry?')).toBeNull()
    expect(screen.getAllByRole('button')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: action }))
    expect(onOpenRunLog).toHaveBeenCalledTimes(1)
    expect(onAnswer).not.toHaveBeenCalled()
    expect(onResume).not.toHaveBeenCalled()
    expect(onContinue).not.toHaveBeenCalled()
  })

  it('shows the card guidance instead of repeating the generic pause or stop message', () => {
    // The controller stores "Run paused" / "Run stopped" as the status message. As
    // the body it just echoes the title and hides the guidance below it.
    const { unmount } = render(
      <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
        <NeedsYouCard
          message={APP_COPY['en-US'].runPaused}
          onContinue={vi.fn()}
          onOpenRunLog={vi.fn()}
          status="paused"
        />
      </AppProvider>,
    )
    expect(screen.getByText(APP_COPY['en-US'].needsYouPausedBody)).toBeTruthy()
    expect(screen.queryByText(APP_COPY['en-US'].runPaused)).toBeNull()
    // "Paused" above "Paused" adds nothing, so the eyebrow is dropped.
    expect(document.querySelector('.needs-you-eyebrow')).toBeNull()
    unmount()

    // A thread saved in another language keeps its original message; it is still generic.
    render(
      <AppProvider value={{ copy: APP_COPY['en-US'], locale: 'en-US' }}>
        <NeedsYouCard
          message={APP_COPY['zh-CN'].runStopped}
          onContinue={vi.fn()}
          onOpenRunLog={vi.fn()}
          status="stopped"
        />
      </AppProvider>,
    )
    expect(screen.getByText(APP_COPY['en-US'].needsYouStoppedBody)).toBeTruthy()
    expect(screen.queryByText(APP_COPY['zh-CN'].runStopped)).toBeNull()
  })

  it('keeps a specific stop reason as the card body', () => {
    renderCard({ message: 'Loop guard: the same tap repeated 5 times.', status: 'stopped' })

    expect(screen.getByText('Loop guard: the same tap repeated 5 times.')).toBeTruthy()
  })

  it('gives a blocked action its own card with nothing to resume', () => {
    const onResume = vi.fn()
    const { onContinue, onOpenRunLog } = renderCard({
      onResume,
      message: 'Safety policy blocked a potentially irreversible action.',
      reviewKind: 'blocked',
      status: 'awaiting_review',
    })

    expect(screen.getByRole('heading', { name: 'Blocked by safety policy' })).toBeTruthy()
    // A blocked action must not offer a "continue" that would just re-block.
    expect(screen.queryByRole('button', { name: 'Continue' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open run log' }))
    expect(onOpenRunLog).toHaveBeenCalledTimes(1)
    expect(onResume).not.toHaveBeenCalled()
    expect(onContinue).not.toHaveBeenCalled()
  })

  it('explains a step-limit stop instead of showing the generic review card', () => {
    const { onContinue } = renderCard({
      message: 'Reached the step limit.',
      reviewKind: 'max_steps',
      status: 'awaiting_review',
    })

    expect(screen.getByRole('heading', { name: 'Step limit reached' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Needs your confirmation' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(onContinue).toHaveBeenCalledWith(APP_COPY['en-US'].resumeAfterReviewMessage)
  })

  it('shows the payment card for a payment stop', () => {
    const { onContinue } = renderCard({ takeoverKind: 'payment' })

    expect(screen.getByRole('heading', { name: 'Payment needs you' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Handled — continue' }))
    expect(onContinue).toHaveBeenCalledWith(APP_COPY['en-US'].resumeAfterTakeoverMessage)
  })
})
