import { describe, expect, it, vi } from 'vitest'
import { DeviceBackendError } from './deviceTypes'
import { retryDeviceOperation, withTimeout, writeDeviceOnce } from './deviceRetry'

describe('withTimeout', () => {
  it('resolves when the operation settles in time', async () => {
    await expect(withTimeout(async () => 'ok', 50, 'test')).resolves.toBe('ok')
  })

  it('rejects with a DeviceBackendError when the operation never settles', async () => {
    await expect(withTimeout(() => new Promise<never>(() => {}), 10, 'screenshot')).rejects.toThrow(
      /screenshot timed out after 10ms/,
    )
  })

  it('propagates the underlying failure unchanged', async () => {
    const error = new Error('boom')
    await expect(
      withTimeout(async () => {
        throw error
      }, 50, 'test'),
    ).rejects.toBe(error)
  })
})

describe('retryDeviceOperation timeouts', () => {
  it('retries a hung attempt instead of blocking forever', async () => {
    let attempts = 0
    const result = await retryDeviceOperation(
      () => {
        attempts += 1
        return attempts < 3 ? new Promise<never>(() => {}) : Promise.resolve('ok')
      },
      { label: 'screen tree', timeoutMs: 10, retryDelaysMs: [0], wait: async () => {} },
    )

    expect(result).toBe('ok')
    expect(attempts).toBe(3)
  })

  it('fails with a DeviceBackendError that mentions the timeout', async () => {
    await expect(
      retryDeviceOperation(() => new Promise<never>(() => {}), {
        label: 'device state',
        timeoutMs: 5,
        maxAttempts: 2,
        retryDelaysMs: [0],
        wait: async () => {},
      }),
    ).rejects.toThrow(DeviceBackendError)
  })

  it('leaves retry behaviour unchanged when the timeout is disabled', async () => {
    let attempts = 0
    const result = await retryDeviceOperation(
      async () => {
        attempts += 1
        if (attempts === 1) {
          throw new Error('flaky')
        }
        return 'ok'
      },
      { label: 'screenshot', timeoutMs: 0, retryDelaysMs: [0], wait: async () => {} },
    )

    expect(result).toBe('ok')
    expect(attempts).toBe(2)
  })
})

describe('retryDeviceOperation error kinds', () => {
  it('keeps kind timeout when a hung operation exhausts every attempt', async () => {
    const error = await retryDeviceOperation(() => new Promise<never>(() => {}), {
      label: 'device state',
      timeoutMs: 5,
      maxAttempts: 2,
      retryDelaysMs: [0],
      wait: async () => {},
    }).catch((caught) => caught)

    expect(error).toBeInstanceOf(DeviceBackendError)
    expect((error as DeviceBackendError).kind).toBe('timeout')
  })

  it('reports kind io when the exhausted failure is not a timeout', async () => {
    const error = await retryDeviceOperation(
      async () => {
        throw new Error('dumpsys unavailable')
      },
      { label: 'device state', maxAttempts: 3, retryDelaysMs: [0], wait: async () => {} },
    ).catch((caught) => caught)

    expect(error).toBeInstanceOf(DeviceBackendError)
    expect((error as DeviceBackendError).kind).toBe('io')
  })

  it('forwards the kind of a DeviceBackendError that exhausts every attempt', async () => {
    const error = await retryDeviceOperation(
      async () => {
        throw new DeviceBackendError('adb command failed')
      },
      { label: 'device state', maxAttempts: 2, retryDelaysMs: [0], wait: async () => {} },
    ).catch((caught) => caught)

    expect(error).toBeInstanceOf(DeviceBackendError)
    // Not the hardcoded fallback: a non-timeout DeviceBackendError keeps 'io'.
    expect((error as DeviceBackendError).kind).toBe('io')
  })
})

describe('DeviceBackendError.kind', () => {
  it('defaults to io so existing call sites keep their meaning', () => {
    expect(new DeviceBackendError('boom').kind).toBe('io')
  })

  it('marks a withTimeout rejection as timeout', async () => {
    const never = () => new Promise<string>(() => {})
    const error = await withTimeout(never, 5, 'device command').catch((caught) => caught)
    expect(error).toBeInstanceOf(DeviceBackendError)
    expect((error as DeviceBackendError).kind).toBe('timeout')
  })

  it('keeps the timeout message unchanged', async () => {
    const never = () => new Promise<string>(() => {})
    const error = await withTimeout(never, 5, 'device command').catch((caught) => caught)
    expect((error as Error).message).toBe('device command timed out after 5ms.')
  })
})

describe('writeDeviceOnce', () => {
  it('never retries a write whose acknowledgement is missing', async () => {
    let attempts = 0
    const error = await writeDeviceOnce(async () => {
      attempts += 1
      throw new Error('USB disconnected')
    }, 'Tap').catch((caught) => caught)
    expect(attempts).toBe(1)
    expect(error).toMatchObject({ writeOutcome: 'unknown', kind: 'io' })
    expect((error as Error).message).not.toContain('USB disconnected')
  })

  it('stops outer retry machinery even when a single write times out', async () => {
    const write = vi.fn<() => Promise<never>>(() => new Promise(() => {}))
    const recover = vi.fn()
    await expect(retryDeviceOperation(() => writeDeviceOnce(write, 'Tap', undefined, 5), {
      label: 'tap', retryDelaysMs: [0], recover, recoverAfterAttempt: 1,
    })).rejects.toMatchObject({ writeOutcome: 'unknown', kind: 'timeout' })
    expect(write).toHaveBeenCalledOnce()
    expect(recover).not.toHaveBeenCalled()
  })

  it('tags a disconnected preflight as definitely unsent', async () => {
    let attempts = 0
    const error = await writeDeviceOnce(async () => {
      attempts++
      throw new DeviceBackendError('Connect an Android device first.', 'io', 'device-not-connected', 'not_sent')
    }, 'Tap').catch((caught) => caught)
    expect(attempts).toBe(1)
    expect(error).toMatchObject({ writeOutcome: 'not_sent', code: 'device-not-connected' })
  })

  it('does not invoke a write operation when already aborted', async () => {
    const operation = vi.fn(async () => true)
    const controller = new AbortController()
    controller.abort()
    await expect(writeDeviceOnce(operation, 'Tap', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(operation).not.toHaveBeenCalled()
  })
})
