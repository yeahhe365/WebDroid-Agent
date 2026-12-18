import { createAbortError, throwIfAborted } from './abortSignal'
import { OpenAiClientError } from './openAiErrors'

/**
 * A hung model endpoint used to leave the agent waiting forever: the fetch had
 * no timeout and the only escape was the user pressing Stop. 180s is generous
 * for a vision model with reasoning, while still bounding a dead connection.
 */
export const DEFAULT_MODEL_REQUEST_TIMEOUT_MS = 180_000

const MODEL_REQUEST_TOUCH = Symbol('modelRequestTouch')
type TouchableSignal = AbortSignal & { [MODEL_REQUEST_TOUCH]?: () => void }

/**
 * Restart the idle timer. Streaming callers report every received chunk, so a
 * long answer that keeps producing output is never cut off; only a connection
 * that goes silent for the full timeout is aborted.
 */
export function touchModelRequest(signal?: AbortSignal): void {
  ;(signal as TouchableSignal | undefined)?.[MODEL_REQUEST_TOUCH]?.()
}

export type ModelRequestTimeoutOptions = {
  signal?: AbortSignal
  timeoutMs?: number
  label?: string
}

/**
 * Runs a model request (including reading the response body) under an overall
 * timeout. The timeout aborts the request and surfaces as an
 * `OpenAiClientError`, so the failure taxonomy classifies it as
 * `model_transport` instead of an unknown error. A user-initiated abort
 * remains an `AbortError` so the runner can report `stopped`.
 */
export async function withModelRequestTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  {
    signal,
    timeoutMs = DEFAULT_MODEL_REQUEST_TIMEOUT_MS,
    label = 'Model request',
  }: ModelRequestTimeoutOptions = {},
): Promise<T> {
  throwIfAborted(signal)
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let rejectOnAbort: (() => void) | undefined
  const abortFromParent = () => controller.abort(createAbortError())

  try {
    const armIdleTimer = () => {
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        return
      }
      globalThis.clearTimeout(timer)
      timer = globalThis.setTimeout(() => {
        controller.abort(new OpenAiClientError(`${label} timed out after ${timeoutMs}ms.`))
      }, timeoutMs)
    }
    armIdleTimer()
    ;(controller.signal as TouchableSignal)[MODEL_REQUEST_TOUCH] = armIdleTimer
    signal?.addEventListener('abort', abortFromParent, { once: true })
    // A proxy initializer or response body may ignore abort. Always settle the
    // caller immediately and keep a rejection handler on the abandoned work.
    return await new Promise<T>((resolve, reject) => {
      rejectOnAbort = () => reject(controller.signal.reason)
      controller.signal.addEventListener('abort', rejectOnAbort, { once: true })
      run(controller.signal).then(resolve, reject)
    })
  } finally {
    globalThis.clearTimeout(timer)
    if (rejectOnAbort) controller.signal.removeEventListener('abort', rejectOnAbort)
    signal?.removeEventListener('abort', abortFromParent)
  }
}
