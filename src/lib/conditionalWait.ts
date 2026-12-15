import type { DeviceBackend } from '../adapters/deviceTypes'
import { delayWithAbort, throwIfAborted, withAbort } from './abortSignal'
import { ActionValidationError, type WaitAction } from './actionTypes'
import { screenTexts } from './screenDiagnosis'

const POLL_INTERVAL_MS = 300

/** A missing or unreadable tree cannot establish that a label disappeared. */
export async function waitForText(
  action: WaitAction,
  device: DeviceBackend,
  signal?: AbortSignal,
): Promise<string> {
  throwIfAborted(signal)
  const text = action.untilText?.trim()
  if (!text || !Number.isFinite(action.ms) || action.ms <= 0) {
    throw new ActionValidationError('Conditional wait requires untilText and a positive timeout.')
  }
  if (!device.getScreenTree) {
    throw new Error('Cannot check text without a screen tree.')
  }

  // Include the tree dump itself in the deadline. USB reads may outlive the
  // operation, so only a read completed before that deadline can satisfy it.
  const deadline = performance.now() + action.ms
  const timeout = new AbortController()
  const timer = globalThis.setTimeout(() => timeout.abort(), action.ms)
  const lifetime = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
  try {
    while (performance.now() < deadline) {
      throwIfAborted(lifetime)
      const tree = await withAbort(device.getScreenTree(), lifetime)
      throwIfAborted(lifetime)
      if (performance.now() >= deadline) break
      const texts = screenTexts(tree)
      if (texts.length && texts.some((label) => label.includes(text)) !== Boolean(action.absent)) {
        return `Text ${action.absent ? 'absent' : 'found'}: ${text}`
      }
      const remaining = deadline - performance.now()
      // A timer may fire a fraction early. Never issue another dump before the next poll.
      if (remaining <= POLL_INTERVAL_MS) {
        await delayWithAbort(Math.ceil(remaining), lifetime)
        break
      }
      await delayWithAbort(POLL_INTERVAL_MS, lifetime)
    }
  } catch (caught) {
    throwIfAborted(signal)
    if (!timeout.signal.aborted) throw caught
  } finally {
    globalThis.clearTimeout(timer)
  }
  throw new Error(`Timed out after ${action.ms}ms waiting for "${text}" to ${action.absent ? 'disappear' : 'appear'}.`)
}
