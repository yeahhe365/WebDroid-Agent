import type { AgentAction, ScreenSize } from '../lib/actionTypes'
import type { ActionCoordinateMode } from '../lib/actionProtocol'
import type { DeviceScreenTree } from './uiAutomator'

export type { DeviceScreenTree } from './uiAutomator'

export type DeviceInfo = {
  hardware?: { vendor?: number; model?: string; product?: string; device?: string }
  serial: string
  name: string
}

export type DeviceScreenshot = {
  bytes?: Uint8Array
  dataUrl: string
  screen: ScreenSize
  modelDataUrl?: string
  modelScreen?: ScreenSize
  modelGridDivisions?: number
}

export type DeviceScreenshotOptions = {
  coordinateMode?: ActionCoordinateMode
}

export type DeviceState = {
  app: string
  packageName?: string
  activity?: string
  orientation?: 'portrait' | 'landscape' | 'unknown'
  keyboard?: string
}

export type InstalledApp = {
  packageName: string
  activity?: string
  label?: string
}

export type DeviceCommandStep = readonly string[] | { waitMs: number }

/** Safe to surface for type_secret without forwarding device output. */
export const INPUT_METHOD_RESTORE_WARNING = 'Warning: the previous Android input method could not be restored.'

/**
 * The argv a backend should report for a command step, or null for timer
 * steps. Kept pure so the "waits are not commands" rule is testable without a
 * device.
 */
export function toReportableDeviceCommand(step: DeviceCommandStep): readonly string[] | null {
  return Array.isArray(step) ? [...step] : null
}

export type ExecuteActionOptions = {
  /** Secrets must never be checked by reading the editable field. */
  sensitiveInput?: boolean
  confirmSensitiveAction?: (message: string, action: AgentAction) => boolean | Promise<boolean>
  signal?: AbortSignal
  /** Reports each argv the backend is about to send, in order. */
  onDeviceCommand?: (argv: readonly string[]) => void
}

export type DeviceTimingConfig = {
  actionSettleMs: number
  doubleTapIntervalMs: number
  keyboardStepMs: number
}

export type DeviceRetryOptions = {
  label: string
  maxAttempts?: number
  retryDelaysMs?: readonly number[]
  /** Per-attempt timeout; a hung device command is turned into a retryable error. */
  timeoutMs?: number
  recoverAfterAttempt?: number
  recover?: (error: unknown, attempt: number) => Promise<void> | void
  wait?: (ms: number) => Promise<void>
  shouldRetry?: (error: unknown, attempt: number) => boolean
}

export type DeviceBackend = {
  connect(excludedSerials?: ReadonlySet<string>): Promise<DeviceInfo>
  disconnect(): Promise<void>
  screenshot(options?: DeviceScreenshotOptions): Promise<DeviceScreenshot>
  getCurrentApp(): Promise<string>
  getDeviceState(): Promise<DeviceState>
  getScreenTree?(): Promise<DeviceScreenTree>
  getInputMethods?(): Promise<string>
  getInstalledApps?(): Promise<InstalledApp[]>
  installAdbKeyboard?(apkBytes: Uint8Array, signal?: AbortSignal): Promise<string>
  startScreenBlackout?(): Promise<string>
  stopScreenBlackout?(): Promise<string>
  execute(action: AgentAction, options?: ExecuteActionOptions): Promise<string>
}

export type DeviceBackendErrorKind = 'io' | 'timeout'

/**
 * Failures the user is expected to read. The adapter cannot translate (it has
 * no access to the active locale), so it tags the message with a code and the
 * UI maps that code onto `AppCopy`. Untagged errors keep their raw message and
 * stay in the log, where English is acceptable.
 */
export type DeviceBackendErrorCode =
  | 'webusb-unavailable'
  | 'no-device-selected'
  | 'device-already-connected'
  | 'device-busy'
  | 'usb-open-failed'
  | 'auth-failed'
  | 'device-not-connected'
  | 'invalid-screenshot'

export class DeviceBackendError extends Error {
  /** A missing receipt is not evidence that a write failed to reach the device. */
  readonly writeOutcome?: 'not_sent' | 'unknown'
  readonly kind: DeviceBackendErrorKind
  readonly code?: DeviceBackendErrorCode

  constructor(
    message: string,
    kind: DeviceBackendErrorKind = 'io',
    code?: DeviceBackendErrorCode,
    writeOutcome?: 'not_sent' | 'unknown',
  ) {
    super(message)
    this.name = 'DeviceBackendError'
    this.writeOutcome = writeOutcome
    this.kind = kind
    this.code = code
  }
}
