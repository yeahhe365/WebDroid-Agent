import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeviceBackend } from '../adapters/deviceTypes'
import { waitForText } from './conditionalWait'
import type { WaitAction } from './actionTypes'

function createDevice(trees: Array<{ nodes: Array<{ index: number; text?: string }> } | Error | undefined>) {
  return {
    getScreenTree: vi.fn(async () => {
      const next = trees.shift()
      if (next instanceof Error) throw next
      if (!next) throw new Error('No screen tree')
      return next
    }),
  } as unknown as DeviceBackend
}
const visible = (text: string) => ({ nodes: [{ index: 0, text }] })
const action = (overrides: Partial<WaitAction> = {}): WaitAction => ({ action: 'wait', untilText: 'Ready', ms: 1000, ...overrides })

afterEach(() => vi.useRealTimers())

describe('waitForText', () => {
  it('reads once immediately and succeeds only from visible tree text', async () => {
    const device = createDevice([visible('Ready now')])
    await expect(waitForText(action(), device)).resolves.toContain('found: Ready')
    expect(device.getScreenTree).toHaveBeenCalledTimes(1)
  })

  it('waits until text disappears from a readable tree', async () => {
    const device = createDevice([visible('Dialog'), visible('Dialog still'), visible('Other')])
    await expect(waitForText(action({ untilText: 'Dialog', absent: true, ms: 700 }), device))
      .resolves.toContain('absent: Dialog')
    expect(device.getScreenTree).toHaveBeenCalledTimes(3)
  })

  it('fails when the timeout expires without positive evidence', async () => {
    const device = createDevice([visible('Loading')])
    await expect(waitForText(action({ ms: 100 }), device)).rejects.toThrow(/Timed out after 100ms/)
    expect(device.getScreenTree).toHaveBeenCalledTimes(1)
  })

  it('never treats an unavailable or failed tree as a matched condition', async () => {
    await expect(waitForText(action(), createDevice([new Error('dump failed')]))).rejects.toThrow('dump failed')
    await expect(waitForText(action(), createDevice([]))).rejects.toThrow(/No screen tree/)
    await expect(waitForText(action({ absent: true, ms: 100 }), createDevice([visible('')]))).rejects.toThrow(/Timed out/)
    const noTree = { screenshot: vi.fn() } as unknown as DeviceBackend
    await expect(waitForText(action(), noTree)).rejects.toThrow(/without a screen tree/)
  })

  it('supports aborting a pending condition read', async () => {
    const controller = new AbortController()
    const device = {
      getScreenTree: vi.fn(() => new Promise(() => {})),
    } as unknown as DeviceBackend
    const pending = waitForText(action(), device, controller.signal)
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })
})
