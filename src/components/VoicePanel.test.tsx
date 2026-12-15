// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { VoicePanel, type VoiceDraft } from './VoicePanel'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function speech(transcript: string, isFinal = true) {
  return { 0: { transcript }, isFinal }
}

it('localizes language labels without changing recognition locales', () => {
  const panel = render(<VoicePanel zh={false} onDraft={vi.fn()} />)
  const options = () => screen.getAllByRole('option').map(node => [node.textContent, node.getAttribute('value')])
  expect(options()).toEqual([['Mandarin', 'zh-CN'], ['Cantonese', 'zh-HK'], ['English', 'en-US']])
  panel.rerender(<VoicePanel zh onDraft={vi.fn()} />)
  expect(options()).toEqual([['普通话', 'zh-CN'], ['粤语', 'zh-HK'], ['English', 'en-US']])
})

it('keeps typed and confirmed text through a disconnect, checks the new target and clears after sending', () => {
  let draft: VoiceDraft | undefined
  const onSend = vi.fn()
  const rec = { start: vi.fn(), abort: vi.fn(), onresult: vi.fn() }
  vi.stubGlobal('SpeechRecognition', function() { return rec })
  const panel = (phone?: string) => <VoicePanel key={phone} zh={false} phone={phone} onDraft={vi.fn()}
    getDraft={() => draft} onDraftChange={d => { draft = d }} onSend={phone ? onSend : undefined} />
  const view = render(panel('A'))
  fireEvent.change(screen.getByRole('textbox'), {target:{value:'First'}})
  fireEvent.click(screen.getByText('Start speaking'))
  act(() => rec.onresult({ results: [speech('Second'), speech(' Interim', false)] }))
  view.rerender(panel())
  expect(rec.abort).toHaveBeenCalledOnce()
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'First\nSecond')
  view.rerender(panel('A'))
  expect(screen.getByText('Confirm and send')).toHaveProperty('disabled', false)
  view.rerender(panel('B'))
  fireEvent.click(screen.getByText('Confirm and send'))
  expect(onSend).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Use selected phone'))
  expect(draft).toEqual({text:'First\nSecond',phone:'B'})
  expect(onSend).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Confirm and send'))
  expect(onSend).toHaveBeenCalledWith('First\nSecond')
  expect(draft).toBeUndefined()
})

it('reverts the cached transcript on cancellation and clears it when appended', () => {
  let draft: VoiceDraft | undefined
  const rec = { start: vi.fn(), abort: vi.fn(), onresult: vi.fn() }
  const onDraft = vi.fn()
  vi.stubGlobal('SpeechRecognition', function() { return rec })
  const panel = <VoicePanel zh={false} getDraft={() => draft} onDraftChange={d => { draft = d }} onDraft={onDraft} />
  const view = render(panel)
  fireEvent.change(screen.getByRole('textbox'), {target:{value:'First'}})
  fireEvent.click(screen.getByText('Start speaking'))
  act(() => rec.onresult({ results: [speech('Second')] }))
  fireEvent.click(screen.getByText('Cancel recording'))
  view.unmount()
  render(panel)
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'First')
  fireEvent.click(screen.getByText('Append to draft'))
  expect(onDraft).toHaveBeenCalledWith('First')
  expect(draft).toBeUndefined()
})

function setup(draft = '') {
  const rec = { start: vi.fn(), stop: vi.fn(), abort: vi.fn(), onstart: vi.fn(), onresult: vi.fn(), onend: vi.fn(), onerror: vi.fn() }
  vi.stubGlobal('webkitSpeechRecognition', function() { return rec })
  const onSend = vi.fn(), onDraft = vi.fn()
  const view = render(<VoicePanel zh={false} onSend={onSend} onDraft={onDraft} />)
  if (draft) fireEvent.change(screen.getByRole('textbox'), { target: { value: draft } })
  expect(rec.start).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Start speaking'))
  return { onSend, onDraft, rec, view }
}

it('replaces partial speech and requires explicit confirmation before sending', () => {
  const { rec, onSend } = setup()
  act(() => {
    rec.onresult({ results: [speech('Open', false)] })
    rec.onresult({ results: [speech('Open settings')] })
    rec.onend()
  })
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Open settings')
  expect(onSend).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Confirm and send'))
  expect(onSend).toHaveBeenCalledWith('Open settings')
})
it('discards late voice callbacks on close', () => {
  const { view, rec, onSend, onDraft } = setup()
  view.unmount()
  expect(rec.abort).toHaveBeenCalledOnce()
  rec.onresult({results: [[{transcript: 'late'}]]})
  expect(onSend).not.toHaveBeenCalled()
  expect(onDraft).not.toHaveBeenCalled()
})
it('allows a typed draft after microphone permission was declined', () => {
  const { rec, onDraft, onSend } = setup()
  act(() => rec.onerror({error: 'not-allowed'}))
  expect(screen.getByRole('alert').textContent).toContain('microphone')
  fireEvent.change(screen.getByRole('textbox'), {target:{value:'Check storage'}})
  fireEvent.click(screen.getByText('Append to draft'))
  expect(onDraft).toHaveBeenCalledWith('Check storage')
  expect(onSend).not.toHaveBeenCalled()
})

it('waits for permission to start, and for final results when stopping', () => {
  const { rec, onSend, onDraft } = setup('First')
  expect(screen.getByRole('status').textContent).toContain('Starting')
  expect(screen.getByText('Finish')).toHaveProperty('disabled', true)
  act(() => rec.onstart())
  expect(screen.getByRole('status').textContent).toContain('Listening')
  expect(screen.getByText(/audio to its speech service/)).toBeTruthy()
  fireEvent.click(screen.getByText('Finish'))
  act(() => {
    rec.onstart()
    rec.onresult({ results: [speech('Second')] })
  })
  expect(screen.getByRole('status').textContent).toContain('Waiting')
  fireEvent.click(screen.getByText('Finish'))
  fireEvent.click(screen.getByText('Confirm and send'))
  fireEvent.click(screen.getByText('Append to draft'))
  expect(rec.stop).toHaveBeenCalledOnce()
  expect(onSend).not.toHaveBeenCalled()
  expect(onDraft).not.toHaveBeenCalled()
  act(() => rec.onend())
  fireEvent.click(screen.getByText('Append to draft'))
  expect(onDraft).toHaveBeenCalledWith('First\nSecond')
})

it('removes an interim command when the browser withdraws it', () => {
  const { rec } = setup('First')
  act(() => rec.onresult({ results: [speech('Unconfirmed', false)] }))
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'First\nUnconfirmed')
  act(() => rec.onresult({ results: [] }))
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'First')
  act(() => {
    rec.onresult({ results: [speech('Second'), speech(' Unconfirmed', false)] })
    rec.onend()
  })
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'First\nSecond')
})

it('restores the original draft on cancel and ignores late callbacks after restarting', () => {
  const { rec } = setup('Original  ')
  const previous = { ...rec }
  act(() => rec.onresult({ results: [speech('Discard me')] }))
  fireEvent.click(screen.getByText('Cancel recording'))
  expect(rec.abort).toHaveBeenCalledOnce()
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Original  ')
  fireEvent.click(screen.getByText('Start speaking'))
  act(() => {
    rec.onresult({ results: [speech('New')] })
    previous.onresult({ results: [speech('Late')] })
    previous.onerror({ error: 'network' })
    previous.onend()
  })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('Finish')).toHaveProperty('disabled', false)
  act(() => rec.onend())
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'Original\nNew')
})

it.each(['visibilitychange', 'pagehide', 'error'])('keeps confirmed words on %s even when abort throws', event => {
  const { rec, onSend } = setup('First')
  rec.abort.mockImplementation(() => { throw Error('Already stopped') })
  act(() => {
    rec.onresult({ results: [speech('Second'), speech(' Unconfirmed', false)] })
    if (event === 'visibilitychange') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      document.dispatchEvent(new Event(event))
    } else if (event === 'pagehide') window.dispatchEvent(new Event(event))
    else rec.onerror({ error: 'network' })
    rec.onresult({ results: [speech('Late')] })
    rec.onend()
  })
  expect(rec.abort).toHaveBeenCalledOnce()
  if (event !== 'error') expect(screen.getByRole('status').textContent).toContain('incomplete')
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'First\nSecond')
  expect(screen.getByRole('textbox')).toHaveProperty('readOnly', false)
  expect(onSend).not.toHaveBeenCalled()
})

it('recovers from a stalled start or stop without committing provisional speech', () => {
  vi.useFakeTimers()
  const { rec } = setup()
  act(() => vi.advanceTimersByTime(60000))
  expect(rec.abort).toHaveBeenCalledOnce()
  expect(screen.getByRole('alert').textContent).toContain('timed out')
  fireEvent.click(screen.getByText('Start speaking'))
  act(() => rec.onresult({ results: [speech('Unconfirmed', false)] }))
  fireEvent.click(screen.getByText('Finish'))
  act(() => vi.advanceTimersByTime(3000))
  expect(rec.abort).toHaveBeenCalledTimes(2)
  expect(screen.getByRole('textbox')).toHaveProperty('value', '')
  expect(screen.getByText('Confirm and send')).toHaveProperty('disabled', true)
  expect(vi.getTimerCount()).toBe(0)
})
