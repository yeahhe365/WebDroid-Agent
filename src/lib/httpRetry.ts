import { describeCspBlock, installCspViolationTracking, wasBlockedByCspAfterFailure } from './cspBlocked'
import { OpenAiClientError } from './openAiErrors'
import { reportedUsage } from './openAiResponse'
import type { ModelRequestControls, UsageObserver } from './openAiTypes'
import { truncateRetainedText } from './textRetention'
import { wrapUntrustedWithin } from './untrusted'

const MAX_REPAIR_OUTPUT_CHARS = 2400
const MAX_REPAIR_VALIDATION_CHARS = 1200

export type RetryOptions = ModelRequestControls & {
  retryDelaysMs: readonly number[]
  label?: string
}

export async function fetchWithRetry(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  { retryDelaysMs, signal, label = 'request', beforeSend, onAttempt, onUsage }: RetryOptions,
) {
  installCspViolationTracking()

  for (let attempt = 0; ; attempt += 1) {
    signal?.throwIfAborted()
    beforeSend?.()
    try { onAttempt?.() } catch { /* Metrics cannot block dispatch. */ }
    signal?.throwIfAborted()
    try {
      const response = await fetcher(url, init)
      if (signal?.aborted) {
        void discardResponseBody(response)
        signal.throwIfAborted()
      }
      if (!shouldRetryResponse(response) || attempt >= retryDelaysMs.length) {
        return response
      }
      // Only discarded responses take this path. The provider client parses
      // the final response, including an exhausted retry, exactly once.
      if (onUsage && response.body) await readRetryUsage(response.body, onUsage, signal)
      else await discardResponseBody(response)
    } catch (caught) {
      signal?.throwIfAborted()
      // A CSP block surfaces as an ordinary fetch failure. Name it, otherwise it is
      // indistinguishable from an outage and the user debugs the wrong thing.
      if (!isAbortError(caught) && (await wasBlockedByCspAfterFailure(url))) {
        throw new OpenAiClientError(describeCspBlock(url))
      }
      if (isAbortError(caught) || attempt >= retryDelaysMs.length) {
        throw caught
      }
    }

    await waitForRetry(retryDelaysMs[attempt] ?? 0, signal, label)
  }
}

// Gateways can return an unbounded error page or leave the body open.
// Limit the cost of looking for an optional JSON receipt on a failed attempt.
async function readRetryUsage(stream: ReadableStream<Uint8Array>, onUsage: NonNullable<UsageObserver['onUsage']>, signal?: AbortSignal) {
  if (stream.locked) return
  const reader = stream.getReader()
  const cancel = () => { void reader.cancel().catch(() => {}) }
  const timer = setTimeout(cancel, 200)
  signal?.addEventListener('abort', cancel, { once: true })
  try {
    const decoder = new TextDecoder()
    let json = ''
    let bytes = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > 64 * 1024) { cancel(); return }
      json += decoder.decode(value, { stream: true })
    }
    const usage = reportedUsage(JSON.parse(json + decoder.decode()))
    if (usage) onUsage(usage)
  } catch { /* Missing or malformed receipts must not change retry behavior. */ }
  finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

export function shouldRetryResponse(response: Response) {
  return (
    response.status === 408 ||
    response.status === 409 ||
    response.status === 425 ||
    response.status === 429 ||
    response.status >= 500
  )
}

export async function discardResponseBody(response: Response) {
  try {
    await response.body?.cancel()
  } catch {
    // Best effort only; the next attempt should not be blocked by cleanup failure.
  }
}

export function waitForRetry(delayMs: number, signal?: AbortSignal, label = 'request') {
  if (signal?.aborted) {
    return Promise.reject(new DOMException(`${label} aborted.`, 'AbortError'))
  }
  if (delayMs <= 0) {
    return Promise.resolve()
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false
    const timeoutId = globalThis.setTimeout(() => {
      settled = true
      signal?.removeEventListener('abort', abort)
      resolve()
    }, delayMs)
    function abort() {
      if (settled) {
        return
      }
      settled = true
      globalThis.clearTimeout(timeoutId)
      reject(new DOMException(`${label} aborted.`, 'AbortError'))
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

export function isAbortError(error: unknown) {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  )
}

/** Appends bounded validation feedback to the actual prompt context used by the clients. */
export function buildRepairPromptContext(request: {
  promptContext?: string
  invalidOutput: string
  validationError: string
}) {
  return [request.promptContext, ...buildRepairDetails(request)].filter(Boolean).join('\n\n')
}

function buildRepairDetails(request: { invalidOutput: string; validationError: string }) {
  return [
    'The previous model action output was invalid. Repair only the action output for the same screen and task.',
    `<invalid_action_output>\n${wrapUntrustedWithin(
      truncateRetainedText(request.invalidOutput, MAX_REPAIR_OUTPUT_CHARS),
      MAX_REPAIR_OUTPUT_CHARS,
    )}\n</invalid_action_output>`,
    `<validation_error>\n${wrapUntrustedWithin(
      truncateRetainedText(request.validationError, MAX_REPAIR_VALIDATION_CHARS),
      MAX_REPAIR_VALIDATION_CHARS,
    )}\n</validation_error>`,
    'Use the original action protocol and coordinate system. Return one corrected JSON action object. No markdown or prose.',
  ]
}
