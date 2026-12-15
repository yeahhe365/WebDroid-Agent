import { isAbortError, throwIfAborted, withAbort } from '../lib/abortSignal'
import { DeviceBackendError, type DeviceRetryOptions } from './deviceTypes'

export const DEFAULT_DEVICE_READ_RETRY_DELAYS_MS = [250, 750, 1500] as const
export const DEFAULT_DEVICE_READ_MAX_ATTEMPTS = 4
/** A single hung ADB command must not block the agent forever. */
export const DEFAULT_DEVICE_OPERATION_TIMEOUT_MS = 15_000
export const DEFAULT_DEVICE_WRITE_TIMEOUT_MS = 30_000

/**
 * Reject when `operation` has not settled within `timeoutMs`. The underlying
 * device command may still be running on the device; the caller gets a normal
 * error instead of hanging forever.
 */
export function withTimeout<T>(
  operation: () => Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = globalThis.setTimeout(() => {
      reject(new DeviceBackendError(`${label} timed out after ${timeoutMs}ms.`, 'timeout'))
    }, timeoutMs)
    let pending: Promise<T>
    try {
      pending = operation()
    } catch (error) {
      globalThis.clearTimeout(timer)
      reject(error)
      return
    }
    pending.then(
      (value) => {
        globalThis.clearTimeout(timer)
        resolve(value)
      },
      (error) => {
        globalThis.clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/** Once dispatched a write may succeed even when the USB response is lost. */
export async function writeDeviceOnce<T>(
  operation: () => Promise<T>,
  label: string,
  signal?: AbortSignal,
  timeoutMs = DEFAULT_DEVICE_WRITE_TIMEOUT_MS,
): Promise<T> {
  throwIfAborted(signal)
  try {
    return await withAbort(withTimeout(operation, timeoutMs, label), signal)
  } catch (error) {
    if (isAbortError(error) || (error instanceof DeviceBackendError && error.writeOutcome)) {
      throw error
    }
    // Never include the command, device output, or field contents here.
    throw new DeviceBackendError(
      `${label} may have taken effect. Check the device before repeating the action.`,
      error instanceof DeviceBackendError ? error.kind : 'io',
      undefined,
      'unknown',
    )
  }
}

export async function retryDeviceOperation<T>(
  operation: () => Promise<T>,
  {
    label,
    maxAttempts = DEFAULT_DEVICE_READ_MAX_ATTEMPTS,
    retryDelaysMs = DEFAULT_DEVICE_READ_RETRY_DELAYS_MS,
    recoverAfterAttempt,
    recover,
    wait = delay,
    shouldRetry,
    timeoutMs = DEFAULT_DEVICE_OPERATION_TIMEOUT_MS,
  }: DeviceRetryOptions,
): Promise<T> {
  let lastError: unknown
  let attempts = 0
  let recoveryAttempted = false

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    attempts = attempt
    try {
      return await (timeoutMs > 0 ? withTimeout(operation, timeoutMs, label) : operation())
    } catch (caught) {
      if (isAbortError(caught) ||
        (caught instanceof DeviceBackendError && caught.writeOutcome === 'unknown')) {
        throw caught
      }
      lastError = caught
      const isLastAttempt = attempt >= maxAttempts
      if (isLastAttempt || shouldRetry?.(caught, attempt) === false) {
        break
      }

      if (
        recover &&
        recoverAfterAttempt !== undefined &&
        attempt >= recoverAfterAttempt &&
        !recoveryAttempted
      ) {
        recoveryAttempted = true
        try {
          await recover(caught, attempt)
        } catch {
          // Recovery is best-effort; preserve the original read error.
        }
      }

      const delayMs = retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)] ?? 0
      if (delayMs > 0) {
        await wait(delayMs)
      }
    }
  }

  throw new DeviceBackendError(
    `Failed to get ${label} after ${attempts} attempts: ${describeError(lastError)}`,
    lastError instanceof DeviceBackendError ? lastError.kind : 'io',
    lastError instanceof DeviceBackendError ? lastError.code : undefined,
    lastError instanceof DeviceBackendError ? lastError.writeOutcome : undefined,
  )
}

export function delay(ms: number) {
  return new Promise<void>((resolve) => globalThis.setTimeout(resolve, ms))
}

function describeError(error: unknown) {
  if (error instanceof Error && error.message) {
    return error.message
  }
  if (typeof error === 'string' && error.trim()) {
    return error.trim()
  }
  return String(error || 'unknown error')
}
