// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AskScreenPanel } from './AskScreenPanel'
import type { OpenAiClient } from '../lib/openAiTypes'
import { readResults, RESULT_LIST_KEY } from '../lib/resultLists'

const full = { dataUrl: 'data:image/png;base64,full', screen: { width: 600, height: 1200 } }
const crop = 'data:image/png;base64,crop'
const model = { apiKey: 'test', model: 'vision', baseUrl: 'https://model.example' }
const answer = '{"action":"done","message":"It costs $25"}'

function setup() {
  const drawImage = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(crop)
  const completeAction = vi.fn<OpenAiClient['completeAction']>().mockResolvedValue(answer)
  const props = { zh: false, ready: true, model, client: { completeAction }, screen: full }
  const view = render(<AskScreenPanel {...props} />)
  const image = screen.getByAltText('Select a screenshot area')
  Object.defineProperties(image, {
    naturalWidth: { value: 600 }, naturalHeight: { value: 1200 },
  })
  fireEvent.load(image)
  vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 300, 600))
  const select = () => {
    fireEvent.pointerDown(image, { pointerId: 2, clientX: 260, clientY: 320, button: 0 })
    fireEvent.pointerMove(image, { pointerId: 2, clientX: 50, clientY: 45 })
    fireEvent.pointerUp(image, { pointerId: 2, clientX: 50, clientY: 45 })
  }
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'What price?' } })
  const send = screen.getByRole('button', { name: 'Send crop and ask' })
  return { props, view, image, select, send, drawImage, completeAction }
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('AskScreenPanel', () => {
  it('offers device management only when disconnected and leaves capture to the user', () => {
    const { props, view, completeAction } = setup()
    const onDevices = vi.fn(), onRefresh = vi.fn()
    view.rerender(<AskScreenPanel {...props} screen={null} onDevices={onDevices} />)
    expect(onDevices).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Open devices' }))
    expect(onDevices).toHaveBeenCalledOnce()
    view.rerender(<AskScreenPanel {...props} screen={null} onRefresh={onRefresh} onDevices={onDevices} />)
    expect(screen.queryByRole('button', { name: 'Open devices' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Refresh screen' })).toHaveProperty('disabled', false)
    expect(onRefresh).not.toHaveBeenCalled()
    expect(completeAction).not.toHaveBeenCalled()
  })

  it('refreshes an identical frame, drops old answers and crops but keeps the question', async () => {
    const { view, props, select, send } = setup()
    let finish!: () => void
    const onRefresh = vi.fn(() => new Promise<void>(resolve => { finish = resolve }))
    view.rerender(<AskScreenPanel {...props} onRefresh={onRefresh} />)
    select()
    fireEvent.click(send)
    await screen.findByText('It costs $25')
    fireEvent.click(screen.getByText('Refresh screen'))
    expect(screen.getByText('Refreshing…')).toHaveProperty('disabled', true)
    expect(screen.queryByAltText('Crop to send')).toBeNull()
    await act(async () => finish())
    expect(onRefresh).toHaveBeenCalledOnce()
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'What price?')
    expect(screen.queryByText('It costs $25')).toBeNull()
    expect(screen.getByText('Send crop and ask')).toHaveProperty('disabled', true)
  })

  it('allows another capture while stale and aborts the old request on refresh', async () => {
    const { view, props, select, send, completeAction } = setup()
    completeAction.mockReturnValueOnce(new Promise(() => {}))
    const onRefresh = vi.fn().mockRejectedValueOnce(new Error('Disconnected')).mockResolvedValueOnce(undefined)
    view.rerender(<AskScreenPanel {...props} onRefresh={onRefresh} />)
    select()
    fireEvent.click(send)
    fireEvent.click(screen.getByText('Refresh screen'))
    await screen.findByText(/No current screenshot/)
    expect(completeAction.mock.calls[0][0].signal?.aborted).toBe(true)
    expect(screen.queryByAltText('Crop to send')).toBeNull()
    view.rerender(<AskScreenPanel {...props} screen={null} onRefresh={onRefresh} />)
    await act(async () => { fireEvent.click(screen.getByText('Refresh screen')) })
    view.rerender(<AskScreenPanel {...props} onRefresh={onRefresh} />)
    expect(onRefresh).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('textbox')).toHaveProperty('value', 'What price?')
    expect(screen.getByText('Send crop and ask')).toHaveProperty('disabled', true)
  })

  it('copies the answer, saves only the requested text and can append to a draft', async () => {
    const { view, props, select, send, completeAction } = setup()
    const writeText = vi.fn(), onDraft = vi.fn()
    const storage = new Map<string, string>()
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) })
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    view.rerender(<AskScreenPanel {...props} onDraft={onDraft} />)
    select()
    fireEvent.click(send)
    await screen.findByText('It costs $25')
    fireEvent.click(screen.getByText('Copy answer'))
    await screen.findByText('Copied')
    expect(writeText).toHaveBeenCalledWith('It costs $25')
    expect(readResults()).toEqual([])
    fireEvent.click(screen.getByText('Save Q&A to results'))
    await screen.findByText('Saved')
    expect(readResults()?.[0].versions[0]).toMatchObject({title:'What price?',body:'What price?\n\nIt costs $25'})
    expect(localStorage.getItem(RESULT_LIST_KEY)).not.toContain('data:image')
    fireEvent.click(screen.getByText('Append to draft'))
    expect(onDraft).toHaveBeenCalledWith('It costs $25')
    expect(completeAction).toHaveBeenCalledTimes(1)
  })

  it('uses decoded pixel dimensions for reverse drags and sends only the local preview after a separate confirmation', async () => {
    const { image, select, send, drawImage, completeAction } = setup()
    expect(send).toHaveProperty('disabled', true)
    select()
    expect(drawImage).toHaveBeenCalledWith(image, 80, 50, 420, 550, 0, 0, 420, 550)
    expect(screen.getByAltText('Crop to send')).toHaveProperty('src', crop)
    expect(completeAction).not.toHaveBeenCalled()
    fireEvent.click(send)
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'It costs $25')
    expect(completeAction.mock.calls[0][0]).toMatchObject({ screenshotDataUrl: crop, screen: {width: 420, height: 550} })
    expect(JSON.stringify(completeAction.mock.calls)).not.toContain(full.dataUrl)
  })

  it('rejects whole screen selections and pointer cancellation clears any previous crop', () => {
    const { image, select, send, completeAction } = setup()
    select()
    fireEvent.pointerDown(image, { pointerId: 3, clientX: 100, clientY: 120, button: 0 })
    fireEvent.pointerCancel(image, { pointerId: 3 })
    expect(send).toHaveProperty('disabled', true)
    fireEvent.pointerDown(image, { pointerId: 4, clientX: 10, clientY: 20, button: 0 })
    fireEvent.pointerUp(image, { pointerId: 4, clientX: 400, clientY: 750 })
    expect(screen.getByRole('alert').textContent).toMatch(/select part/i)
    expect(screen.queryByAltText('Crop to send')).toBeNull()
    fireEvent.click(send)
    expect(completeAction).not.toHaveBeenCalled()
  })

  it('can select a region using numeric fields and rejects an action response', async () => {
    const { image, send, drawImage, completeAction } = setup()
    fireEvent.click(screen.getByText(/Select by pixels/))
    fireEvent.change(screen.getByLabelText('Width'), { target: { value: '150' } })
    fireEvent.change(screen.getByLabelText('Height'), { target: { value: '320' } })
    fireEvent.click(screen.getByRole('button', { name: 'Preview crop' }))
    expect(drawImage).toHaveBeenCalledWith(image, 0, 0, 150, 320, 0, 0, 150, 320)
    fireEvent.change(screen.getByLabelText('Width'), { target: { value: '145' } })
    expect(send).toHaveProperty('disabled', true)
    expect(screen.queryByAltText('Crop to send')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Preview crop' }))
    expect(drawImage).toHaveBeenLastCalledWith(image, 0, 0, 145, 320, 0, 0, 145, 320)
    completeAction.mockResolvedValueOnce('{"action":"tap","message":"Tap here","x":1,"y":2}')
    fireEvent.click(send)
    expect((await screen.findByRole('alert')).textContent).toMatch(/no valid answer/i)
    expect(screen.queryByText('Tap here')).toBeNull()
  })

  it('cancels stalled requests and ignores late answers even after a retry', async () => {
    const { select, send, completeAction } = setup()
    let finish!: (output: string) => void
    completeAction.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    select()
    fireEvent.click(send)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(completeAction.mock.calls[0][0].signal?.aborted).toBe(true)
    fireEvent.click(send)
    expect(await screen.findByRole('status')).toHaveProperty('textContent', 'It costs $25')
    await act(async () => { finish('{"action":"done","message":"old reply"}') })
    expect(screen.getByRole('status')).toHaveProperty('textContent', 'It costs $25')
  })

  it('aborts requests and drops old previews whenever the source changes', async () => {
    const { view, props, select, send, completeAction } = setup()
    completeAction.mockReturnValueOnce(new Promise(() => {}))
    select()
    fireEvent.click(send)
    view.rerender(<AskScreenPanel {...props} screen={{...full, dataUrl: 'data:image/png;base64,new'}} />)
    await waitFor(() => expect(completeAction.mock.calls[0][0].signal?.aborted).toBe(true))
    expect(screen.queryByAltText('Crop to send')).toBeNull()
    expect(screen.getByRole('button', { name: 'Send crop and ask' })).toHaveProperty('disabled', true)
  })

  it('never sends the original when canvas cannot encode the crop', () => {
    const { select, send, completeAction } = setup()
    vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValue('data:,')
    select()
    expect(screen.getByRole('alert').textContent).toMatch(/could not crop/i)
    fireEvent.click(send)
    expect(completeAction).not.toHaveBeenCalled()
  })
})
