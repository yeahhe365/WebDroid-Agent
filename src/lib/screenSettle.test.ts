import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureLuminanceGrid, framesLookStable, luminanceGrid, waitForSettle } from './screenSettle'

type Harness = ReturnType<typeof harness>

function harness(frames: Array<string | null>, options: { startAt?: number } = {}) {
  let clock = options.startAt ?? 0
  const sleeps: number[] = []
  let index = 0
  return {
    sleeps,
    get clock() {
      return clock
    },
    capture: async () => {
      const frame = frames[Math.min(index, frames.length - 1)]
      index += 1
      return frame ?? null
    },
    now: () => clock,
    sleep: async (ms: number) => {
      sleeps.push(ms)
      clock += ms
    },
  }
}

async function settle(harnessed: Harness, minDelayMs = 100, maxWaitMs = 1000) {
  return waitForSettle({
    capture: harnessed.capture,
    minDelayMs,
    maxWaitMs,
    pollMs: 250,
    now: harnessed.now,
    sleep: harnessed.sleep,
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('screen settle', () => {
  it('stops a hanging capture at the total deadline and expires its signal', async () => {
    vi.useFakeTimers()
    const capture = vi.fn<(signal: AbortSignal) => Promise<string>>(() => new Promise(() => {}))
    const pending = waitForSettle({ minDelayMs: 60, maxWaitMs: 400, capture })
    await vi.advanceTimersByTimeAsync(400)
    await expect(pending).resolves.toEqual({ settled: false, waitedMs: 400, polls: 0 })
    expect(capture).toHaveBeenCalledOnce()
    expect(capture.mock.calls[0][0].aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('propagates cancellation during the minimum delay and skips capture', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const capture = vi.fn(async () => 'frame')
    const pending = waitForSettle({ capture, signal: controller.signal, minDelayMs: 100, maxWaitMs: 800 })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(capture).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a hung read immediately and clears the deadline timer', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const capture = vi.fn<(signal: AbortSignal) => Promise<string>>(() => new Promise(() => {}))
    const pending = waitForSettle({ capture, signal: controller.signal, minDelayMs: 0, maxWaitMs: 800 })
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(capture.mock.calls[0][0].aborted).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops as soon as two reads agree', async () => {
    const harnessed = harness(['a', 'a'])
    const outcome = await settle(harnessed)

    expect(outcome.settled).toBe(true)
    expect(outcome.polls).toBe(1)
  })

  it('keeps polling while the screen is still changing', async () => {
    const harnessed = harness(['a', 'b', 'c', 'c'])
    const outcome = await settle(harnessed)

    expect(outcome.settled).toBe(true)
    expect(outcome.polls).toBe(3)
  })

  it('always waits the configured floor first', async () => {
    const harnessed = harness(['a', 'a'])
    await settle(harnessed)

    expect(harnessed.sleeps[0]).toBe(100)
  })

  it('gives up at the cap instead of polling forever', async () => {
    const frames = Array.from({ length: 40 }, (_, index) => `frame-${index}`)
    const harnessed = harness(frames)
    const outcome = await settle(harnessed)

    expect(outcome.settled).toBe(false)
    expect(outcome.waitedMs).toBeLessThanOrEqual(1000)
  })

  it('falls back to the fixed delay when capture is unavailable', async () => {
    const harnessed = harness([null])
    const outcome = await settle(harnessed)

    expect(outcome.settled).toBe(false)
    expect(outcome.polls).toBe(0)
    expect(harnessed.sleeps).toEqual([100])
  })

  it('treats a capture error as a failed settle, not a crash', async () => {
    const sleep = async () => undefined
    const outcome = await waitForSettle({
      capture: async () => {
        throw new Error('screencap failed')
      },
      minDelayMs: 0,
      maxWaitMs: 100,
      now: () => 0,
      sleep,
    })

    expect(outcome.settled).toBe(false)
  })

  it('does not poll when the budget is only the floor', async () => {
    const harnessed = harness(['a', 'a'])
    const outcome = await settle(harnessed, 200, 200)

    expect(outcome.polls).toBe(0)
    expect(harnessed.sleeps).toEqual([200])
  })
})

describe('brightness grid stability token', () => {
  it('releases the resized bitmap even when canvas access fails', async () => {
    const close = vi.fn()
    const decode = vi.fn(async () => ({ close }))
    vi.stubGlobal('createImageBitmap', decode)
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) })
    await expect(captureLuminanceGrid(new Uint8Array([1, 2, 3]))).resolves.toBeNull()
    expect(decode).toHaveBeenCalledWith(expect.any(Blob), expect.objectContaining({ resizeWidth: 16, resizeHeight: 28 }))
    expect(close).toHaveBeenCalledOnce()
  })

  it('filters a one-cell caret blink as minor image noise', async () => {
    const a = new Uint8Array(448).fill(40)
    const b = a.slice()
    b[210] = 255
    expect(framesLookStable(a, b)).toBe(true)
  })

  it('does not call a visible localized control change stable', async () => {
    const a = new Uint8Array(448).fill(40)
    const b = a.slice()
    for (let i = 200; i < 220; i++) b[i] = 240
    expect(framesLookStable(a, b)).toBe(false)
  })

  it('converts rgba colors to brightness values', async () => {
    expect([...luminanceGrid(new Uint8ClampedArray([0, 0, 0, 255, 255, 255, 255, 255]))]).toEqual([0, 255])
  })
})
