import { afterEach, describe, expect, it, vi } from 'vitest'
import { OpenAiClientError } from './openAiErrors'
import { touchModelRequest, withModelRequestTimeout } from './modelRequestTimeout'

afterEach(() => {
  vi.useRealTimers()
})

function waitForAbort(signal: AbortSignal) {
  return new Promise<never>((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
  })
}

describe('withModelRequestTimeout', () => {
  it('aborts a hung request and reports it as a model error', async () => {
    vi.useFakeTimers()

    const request = withModelRequestTimeout((signal) => waitForAbort(signal), {
      timeoutMs: 1000,
      label: 'OpenAI request',
    })
    const assertion = expect(request).rejects.toThrow(
      'OpenAI request timed out after 1000ms.',
    )

    await vi.advanceTimersByTimeAsync(1000)
    await assertion
  })

  it('propagates a user abort without turning it into a timeout', async () => {
    const controller = new AbortController()
    const request = withModelRequestTimeout((signal) => waitForAbort(signal), {
      signal: controller.signal,
      timeoutMs: 60_000,
    })

    controller.abort()

    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
    await expect(request).rejects.not.toBeInstanceOf(OpenAiClientError)
  })

  it.each([0, 500])('does not start already-cancelled work with timeout %i', async timeoutMs => {
    const run = vi.fn(async () => 'unexpected')
    const signal = AbortSignal.abort()
    await expect(withModelRequestTimeout(run, { timeoutMs, signal })).rejects.toMatchObject({ name: 'AbortError' })
    expect(run).not.toHaveBeenCalled()
  })

  it('stops waiting when a transport ignores cancellation and resolves late', async () => {
    vi.useFakeTimers()
    const result = withModelRequestTimeout(
      () => new Promise(resolve => setTimeout(() => resolve('stale'), 100)),
      { timeoutMs: 10 },
    ).catch(error => error)
    await vi.advanceTimersByTimeAsync(20)
    const outcome = await Promise.race([result, Promise.resolve('still pending')])
    expect(outcome).toBeInstanceOf(OpenAiClientError)
  })

  it.each([0, 500])('rejects a late successful response after Stop with timeout %i', async timeoutMs => {
    const controller = new AbortController()
    const pending = withModelRequestTimeout(async () => 'stale', { timeoutMs, signal: controller.signal })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('returns the run result and clears the timer', async () => {
    await expect(
      withModelRequestTimeout(async () => 'ok', { timeoutMs: 10 }),
    ).resolves.toBe('ok')
  })

  it('keeps a streaming response alive while chunks keep arriving', async () => {
    vi.useFakeTimers()
    const request = withModelRequestTimeout(async (signal) => {
      for (let chunk = 0; chunk < 5; chunk += 1) {
        await new Promise((resolve) => setTimeout(resolve, 60))
        touchModelRequest(signal)
      }
      return 'done'
    }, { timeoutMs: 100 })

    await vi.advanceTimersByTimeAsync(400)
    await expect(request).resolves.toBe('done')
  })

  it('still aborts when a stream goes silent for the full timeout', async () => {
    vi.useFakeTimers()
    const request = withModelRequestTimeout(async (signal) => {
      await new Promise((resolve) => setTimeout(resolve, 30))
      touchModelRequest(signal)
      return waitForAbort(signal)
    }, { timeoutMs: 100 })
    const assertion = expect(request).rejects.toThrow('timed out after 100ms.')

    await vi.advanceTimersByTimeAsync(30)
    await vi.advanceTimersByTimeAsync(99)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(1)
    await assertion
  })

  it('detaches its parent abort listener once the run settles', async () => {
    // A lingering listener would abort a shared controller on every later run.
    const parent = new AbortController()
    const remove = vi.spyOn(parent.signal, 'removeEventListener')
    await withModelRequestTimeout(async () => 'ok', {
      signal: parent.signal,
      timeoutMs: 5000,
    })
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function))
  })
})
