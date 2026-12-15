import { describe, expect, it } from 'vitest'
import { ActionValidationError } from './actionTypes'
import { DeviceBackendError } from '../adapters/deviceTypes'
import { OpenAiClientError } from './openAiErrors'
import {
  AUTO_RECOVERABLE_FAILURES,
  classifyThrownFailure,
  isAutoRecoverableExecutionFailure,
  isDeviceWriteOutcomeUnknown,
  isFailureClass,
} from './failureTaxonomy'

describe('classifyThrownFailure', () => {
  it('splits device errors by kind', () => {
    expect(classifyThrownFailure(new DeviceBackendError('adb failed'))).toBe('device_io')
    expect(classifyThrownFailure(new DeviceBackendError('slow', 'timeout'))).toBe('device_timeout')
    expect(classifyThrownFailure(new DeviceBackendError('tap uncertain', 'timeout', undefined, 'unknown'))).toBe('device_write_unknown')
    expect(classifyThrownFailure(new DeviceBackendError('tap not sent', 'io', undefined, 'not_sent'))).toBe('device_not_sent')
  })

  it('classifies transport, validation and abort failures', () => {
    expect(classifyThrownFailure(new OpenAiClientError('429'))).toBe('model_transport')
    expect(classifyThrownFailure(new ActionValidationError('bad package'))).toBe('action_invalid')
    expect(classifyThrownFailure(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe('aborted')
  })

  it('honours an explicit force hint, because some error classes are module-private', () => {
    expect(classifyThrownFailure(new Error('not json'), { force: 'model_output' })).toBe('model_output')
  })

  it('lets the hint win over the error’s own type, not merely over unknown', () => {
    // Without a hint this classifies as device_timeout; if someone moves the
    // force check last, this assertion is what catches it.
    expect(classifyThrownFailure(new DeviceBackendError('slow', 'timeout'))).toBe('device_timeout')
    expect(
      classifyThrownFailure(new DeviceBackendError('slow', 'timeout'), { force: 'model_output' }),
    ).toBe('model_output')
  })

  it('falls back to unknown instead of guessing', () => {
    expect(classifyThrownFailure(new Error('mystery'))).toBe('unknown')
    expect(classifyThrownFailure('a string')).toBe('unknown')
  })
})

describe('auto-recoverable whitelist', () => {
  it('contains exactly the transient device classes and a stale ref', () => {
    expect([...AUTO_RECOVERABLE_FAILURES].sort()).toEqual([
      'action_stale',
      'device_io',
      'device_not_sent',
      'device_timeout',
    ])
  })

  it('never retries a write with an unknown outcome but allows a known-unsent write to replan', () => {
    const unknown = { toolName: 'tap', success: false, summary: 'check first', failureKind: 'device_write_unknown' as const }
    const timeout = { toolName: 'input_text', success: false, summary: 'timeout', failureKind: 'device_timeout' as const }
    const notSent = { toolName: 'tap', success: false, summary: 'not sent', failureKind: 'device_not_sent' as const }
    expect(isDeviceWriteOutcomeUnknown(unknown)).toBe(true)
    expect(isDeviceWriteOutcomeUnknown(timeout)).toBe(true)
    expect(isAutoRecoverableExecutionFailure(unknown)).toBe(false)
    expect(isAutoRecoverableExecutionFailure(timeout)).toBe(false)
    expect(isAutoRecoverableExecutionFailure(notSent)).toBe(true)
    expect(isDeviceWriteOutcomeUnknown({ ...timeout, toolName: 'view_screenshot' })).toBe(false)
  })

  it.each(['device_io', 'device_timeout'] as const)('only retries read-only tools on %s', (failureKind) => {
    const result = { success: false, summary: 'x', failureKind }
    expect(isAutoRecoverableExecutionFailure({ ...result, toolName: 'view_screenshot' })).toBe(true)
    expect(isAutoRecoverableExecutionFailure({ ...result, toolName: 'wait' })).toBe(true)
    expect(isAutoRecoverableExecutionFailure({ ...result, toolName: 'tap' })).toBe(false)
    expect(isAutoRecoverableExecutionFailure({ ...result, toolName: 'sequence' })).toBe(false)
  })

  it('does not retry unsupported or unclassified failures', () => {
    expect(isAutoRecoverableExecutionFailure({ toolName: 'call_api', success: false, summary: 'x', failureKind: 'unsupported_action' })).toBe(false)
    expect(isAutoRecoverableExecutionFailure({ toolName: 'tap', success: false, summary: 'x' })).toBe(false)
  })
})

describe('isFailureClass', () => {
  it('accepts known classes and rejects everything else', () => {
    expect(isFailureClass('device_timeout')).toBe(true)
    expect(isFailureClass('device_unavailable')).toBe(false)
    expect(isFailureClass('device_write_unknown')).toBe(true)
    expect(isFailureClass('device_not_sent')).toBe(true)
    expect(isFailureClass(42)).toBe(false)
  })
})
