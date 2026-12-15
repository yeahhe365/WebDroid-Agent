import { delayWithAbort, isAbortError, throwIfAborted, withAbort } from './abortSignal'

export type SettleOutcome = {
  settled: boolean
  polls: number
  waitedMs: number
}

type Frame = Uint8Array | string
export type SettleOptions = {
  /** Return null if unavailable. The signal expires at cancellation or the deadline. */
  capture: (lifetime: AbortSignal) => Promise<Frame | null>
  minDelayMs: number
  maxWaitMs: number
  pollMs?: number
  signal?: AbortSignal
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export const DEFAULT_SETTLE_POLL_MS = 250
const MAX_POLLS = 24
const GRID_WIDTH = 16
const GRID_HEIGHT = 28

/** Downsample before reading pixels. No JPEG re-encoding or coordinate grid. */
export async function captureLuminanceGrid(bytes: Uint8Array) {
  const blobBytes = bytes.buffer instanceof ArrayBuffer
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes)
  const bitmap = await createImageBitmap(new Blob([blobBytes], { type: 'image/png' }), {
    resizeWidth: GRID_WIDTH,
    resizeHeight: GRID_HEIGHT,
    resizeQuality: 'high',
  })
  try {
    const canvas = document.createElement('canvas')
    canvas.width = GRID_WIDTH
    canvas.height = GRID_HEIGHT
    const ctx = canvas.getContext('2d')
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0, GRID_WIDTH, GRID_HEIGHT)
    return luminanceGrid(ctx.getImageData(0, 0, GRID_WIDTH, GRID_HEIGHT).data)
  } finally {
    bitmap.close()
  }
}

export function luminanceGrid(rgba: Uint8ClampedArray) {
  const grid = new Uint8Array(rgba.length / 4)
  for (let i = 0; i < grid.length; i++) {
    const offset = i * 4
    grid[i] = (54 * rgba[offset] + 183 * rgba[offset + 1] + 19 * rgba[offset + 2]) >> 8
  }
  return grid
}

/** A timing hint only. A small control can change inside a stable frame. */
export function framesLookStable(a: Frame, b: Frame) {
  if (typeof a === 'string' || typeof b === 'string') return a === b
  if (!a.length || a.length !== b.length) return false
  let delta = 0
  let changed = 0
  for (let i = 0; i < a.length; i++) {
    const difference = Math.abs(a[i] - b[i])
    delta += difference
    if (difference > 10) changed++
  }
  return delta <= 2 * a.length && changed <= a.length * 0.02
}

export async function waitForSettle({
  capture,
  minDelayMs,
  maxWaitMs,
  pollMs = DEFAULT_SETTLE_POLL_MS,
  now = () => Date.now(),
  signal,
  sleep = (ms) => delayWithAbort(ms, signal),
}: SettleOptions): Promise<SettleOutcome> {
  const startedAt = now()
  const floor = Math.max(0, minDelayMs)
  const cap = Math.max(floor, maxWaitMs)
  const remaining = () => cap - (now() - startedAt)
  let polls = 0
  const outcome = (settled: boolean) => ({ settled, polls, waitedMs: now() - startedAt })
  throwIfAborted(signal)
  if (floor > 0) await withAbort(sleep(floor), signal)

  // Even one hung screencap must not consume the full device retry budget.
  const read = async (): Promise<Frame | null> => {
    throwIfAborted(signal)
    const budget = remaining()
    if (budget <= 0) return null
    const timeout = new AbortController()
    const lifetime = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
    const timer = globalThis.setTimeout(() => timeout.abort(), budget)
    try {
      const frame = await withAbort(capture(lifetime), lifetime)
      throwIfAborted(signal)
      return remaining() > 0 ? frame : null
    } catch (caught) {
      throwIfAborted(signal)
      if (!timeout.signal.aborted && isAbortError(caught)) throw caught
      return null
    } finally {
      globalThis.clearTimeout(timer)
    }
  }

  let previous = await read()
  if (previous === null) return outcome(false)
  while (polls < MAX_POLLS && remaining() > pollMs) {
    await withAbort(sleep(pollMs), signal)
    polls++
    const current = await read()
    if (current === null) return outcome(false)
    if (framesLookStable(current, previous)) return outcome(true)
    previous = current
  }
  return outcome(false)
}
