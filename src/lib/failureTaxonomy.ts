import { DeviceBackendError } from '../adapters/deviceTypes'
import { isAbortError } from './abortSignal'
import { ActionValidationError } from './actionTypes'
import { OpenAiClientError } from './openAiErrors'
import type { ActionToolResult } from './toolRegistry'

/**
 * Failure classes are decided where the failure happens, never inferred by
 * pattern-matching human-readable summaries.
 *
 * There is deliberately no `device_unavailable` class: the codebase has no
 * distinct connection-loss error signal today, so such a class could only ever
 * be guessed. Connection-time failures classify as `device_io` for now.
 */
export const FAILURE_CLASSES = [
  'model_transport',
  'model_output',
  'action_invalid',
  'action_stale',
  'unsupported_action',
  'device_io',
  'device_timeout',
  'device_not_sent',
  'checkpoint_failed',
  'device_write_unknown',
  'loop_guard',
  'aborted',
  'unknown',
] as const

export type FailureClass = (typeof FAILURE_CLASSES)[number]

export function isFailureClass(value: unknown): value is FailureClass {
  return typeof value === 'string' && FAILURE_CLASSES.includes(value as FailureClass)
}

export type FailureClassificationHints = {
  /**
   * Some error classes are module-private (e.g. InvalidModelActionError lives
   * inside agent.ts), so the throw site must be able to name the class itself.
   */
  force?: FailureClass
}

export function classifyThrownFailure(
  error: unknown,
  hints: FailureClassificationHints = {},
): FailureClass {
  if (hints.force) {
    return hints.force
  }
  if (isAbortError(error)) {
    return 'aborted'
  }
  if (error instanceof DeviceBackendError) {
    if (error.writeOutcome === 'unknown') return 'device_write_unknown'
    if (error.writeOutcome === 'not_sent') return 'device_not_sent'
    return error.kind === 'timeout' ? 'device_timeout' : 'device_io'
  }
  if (error instanceof OpenAiClientError) {
    return 'model_transport'
  }
  if (error instanceof ActionValidationError) {
    return 'action_invalid'
  }
  return 'unknown'
}

/** Transient device hiccups are worth one more attempt; nothing else is. */
export const AUTO_RECOVERABLE_FAILURES: ReadonlySet<FailureClass> = new Set([
  // A stale ref is an ordinary situation: the screen moved on, so the model
  // reads the new dump and picks again. It must not end the run.
  'action_stale',
  'device_io',
  'device_timeout',
  'device_not_sent',
])

export function isAutoRecoverableFailureClass(value: FailureClass) {
  return AUTO_RECOVERABLE_FAILURES.has(value)
}

// A registered command callback records intent before the transport is opened.
// Only an explicit pre-dispatch failure rules out a possibly applied write.
const NON_WRITING_TOOLS = new Set([
  'wait', 'wait_until', 'note', 'view_screenshot', 'take_over', 'interact', 'done',
])

export function isDeviceWriteOutcomeUnknown(result: Pick<ActionToolResult, 'toolName' | 'success' | 'failureKind'>): boolean {
  if (result.success) return false
  if (result.failureKind === 'device_write_unknown') return true
  if (result.failureKind !== 'device_io' && result.failureKind !== 'device_timeout') return false
  return !NON_WRITING_TOOLS.has(result.toolName)
}

export function isAutoRecoverableExecutionFailure(result: ActionToolResult) {
  return result.failureKind !== undefined &&
    isAutoRecoverableFailureClass(result.failureKind) &&
    !isDeviceWriteOutcomeUnknown(result)
}
