// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DeviceScreenshot } from '../adapters/deviceTypes'
import { createAgentThread } from '../lib/agentThread'
import { APP_COPY } from '../lib/appCopy'
import { UNKNOWN_APP_NAME } from '../lib/deviceState'
import { DEFAULT_SETTINGS } from '../lib/settings'
import { useBusyTask } from './useBusyTask'
import { useDeviceController, type BeforeDirectAction } from './useDeviceController'

vi.mock('../lib/openAiRuntimeConfig', () => ({
  OPENAI_PROXY_TOKEN_URL: '/api/proxy-token',
  OPENAI_PROXY_URL: '/api/proxy',
}))

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function shot(name: string): DeviceScreenshot {
  return { dataUrl: `data:image/png;base64,${name}`, screen: { width: 100, height: 200 } }
}

function makeBackend() {
  return {
    connect: vi.fn(async () => ({ name: 'Phone', serial: 'phone-1' })),
    disconnect: vi.fn(async () => {}),
    execute: vi.fn(async () => 'ok'),
    screenshot: vi.fn(async () => shot('live')),
    getCurrentApp: vi.fn(async () => 'Live'),
    getDeviceState: vi.fn(async () => ({ app: 'Live' })),
    getInputMethods: vi.fn(async () => 'com.autoglm.keyboard/.IME'),
    getInstalledApps: vi.fn(async () => [{ packageName: 'app.live' }]),
    installAdbKeyboard: vi.fn(async () => 'installed'),
    enableAdbKeyboard: vi.fn(async () => 'enabled'),
    setPreferAdbKeyboard: vi.fn(),
    setTimingConfig: vi.fn(),
    disconnected: undefined as Promise<void> | undefined,
  }
}

function setup(beforeDirectAction?: BeforeDirectAction) {
  const usb = new EventTarget()
  vi.stubGlobal('navigator', { usb })
  const unplug = (serialNumber?: string) =>
    usb.dispatchEvent(Object.assign(new Event('disconnect'), { device: { serialNumber } }))
  const backend = makeBackend()
  const second = makeBackend()
  second.connect.mockResolvedValue({ serial: 'phone-2', name: 'Tablet' })
  second.screenshot.mockResolvedValue(shot('tablet'))
  second.getDeviceState.mockResolvedValue({ app: 'Tablet App' })
  second.getInstalledApps.mockResolvedValue([{ packageName: 'app.tablet' }])
  const createBackend = vi.fn(() => second)
  const addLog = vi.fn()
  const onPendingStepReset = vi.fn()
  const { result, unmount } = renderHook(() => {
    const { busyTask, runTask, error } = useBusyTask()
    const device = useDeviceController({
      backend, busyTask, runTask, addLog, onPendingStepReset, createBackend, beforeDirectAction,
      copy: APP_COPY['en-US'],
      confirmSensitiveActionRequest: () => true,
      initialSettings: DEFAULT_SETTINGS,
      modelConfig: { provider: 'gemini', model: 'flash', baseUrl: 'https://example.com', apiKey: 'test' },
    })
    return { ...device, error }
  })
  const connect = () => act(() => result.current.actions.onConnectDevice())
  const add = () => act(() => result.current.devices.addDevice())
  const select = (id: string) => act(() => result.current.devices.selectDevice(id))
  const remove = (id: string) => act(() => result.current.devices.removeDevice(id))
  return { backend, second, createBackend, result, onPendingStepReset, addLog, connect, add, select, remove, unplug, unmount }
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('device connection lifecycle', () => {
  it('handles cable loss while the first capture is busy and discards its late result', async () => {
    const { backend, result, unplug, onPendingStepReset, addLog } = setup()
    const pending = deferred<DeviceScreenshot>()
    backend.screenshot.mockReturnValueOnce(pending.promise)
    let connecting!: Promise<void>
    act(() => { connecting = result.current.actions.onConnectDevice() })
    await waitFor(() => expect(result.current.connected).toBe(true))
    act(() => { unplug('phone-1') })
    expect(result.current.connected).toBe(false)
    expect(onPendingStepReset).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve(shot('old')); await connecting })
    expect(result.current.screenshot).toBeNull()
    expect(result.current.currentApp).toBe(UNKNOWN_APP_NAME)
    expect(result.current.error).toBeNull()
    expect(backend.getDeviceState).not.toHaveBeenCalled()
    expect(backend.getInstalledApps).not.toHaveBeenCalled()
    expect(addLog).not.toHaveBeenCalledWith(expect.objectContaining({ title: APP_COPY['en-US'].screenCaptured }))
  })

  it('ignores unrelated USB events and clears the preview even if closing fails', async () => {
    const { backend, connect, result, unplug } = setup()
    await connect()
    await act(async () => { unplug('other'); unplug() })
    expect(backend.disconnect).not.toHaveBeenCalled()
    backend.disconnect.mockRejectedValueOnce(new Error('USB unavailable'))
    await act(() => result.current.actions.onDisconnectDevice())
    expect(result.current.error).toBe('USB unavailable')
    expect(result.current.connected).toBe(false)
    expect(result.current.screenshot).toBeNull()
    expect(result.current.state.installedApps).toEqual([])
    await connect()
    expect(result.current.connected).toBe(true)
  })

  it('drops the old connection on transport termination without waiting for a USB event', async () => {
    const { backend, result, connect } = setup()
    const lost = deferred<void>()
    backend.disconnected = lost.promise
    await connect()
    await act(async () => { lost.resolve() })
    expect(result.current.connected).toBe(false)
    expect(backend.disconnect).toHaveBeenCalledTimes(1)
  })

  it('does not let a previous close or old callbacks affect a reconnected phone', async () => {
    const { backend, result, connect, unplug } = setup()
    const close = deferred<void>()
    backend.disconnect.mockReturnValueOnce(close.promise)
    await connect()
    const previous = result.current
    await act(async () => { unplug('phone-1'); unplug('phone-1') })
    expect(backend.disconnect).toHaveBeenCalledTimes(1)
    let connecting!: Promise<void>
    act(() => { connecting = result.current.actions.onConnectDevice() })
    expect(backend.connect).toHaveBeenCalledTimes(1)
    await act(async () => { close.resolve(); await connecting })
    expect(backend.connect).toHaveBeenCalledTimes(2)
    await act(async () => {
      previous.invalidateInteractiveFrame()
      previous.applyDeviceSnapshot({ currentApp: 'Old', deviceState: { app: 'Old' }, screenshot: shot('old') })
      previous.runScreenshotAction({ action: 'tap', x: 5, y: 10 })
      await previous.actions.onRunDirectAction({ action: 'home' })
    })
    expect(backend.execute).not.toHaveBeenCalled()
    expect(result.current.frameStale).toBe(false)
    expect(result.current.currentApp).toBe('Live')
    expect(result.current.screenshot).toEqual(shot('live'))
  })

  it('does not revive a phone when the user returns from page history', async () => {
    const { backend, result, connect } = setup()
    await connect()
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(result.current.connected).toBe(false)
    expect(result.current.screenshot).toBeNull()
    expect(backend.disconnect).toHaveBeenCalledTimes(1)
  })

  it('allows offline history previews but never sends actions or replaces a live screen with them', async () => {
    const { backend, result, connect } = setup()
    const thread = createAgentThread('old')
    thread.currentApp = 'Old'
    thread.lastScreenshot = shot('old')
    act(() => { result.current.applySessionDeviceState(thread) })
    expect(result.current.screenshot).toEqual(shot('old'))
    await act(async () => { result.current.runScreenshotAction({ action: 'tap', x: 5, y: 10 }) })
    expect(backend.execute).not.toHaveBeenCalled()
    await connect()
    act(() => { result.current.applySessionDeviceState(thread) })
    expect(result.current.screenshot).toEqual(shot('live'))
    act(() => { result.current.applySessionDeviceState(createAgentThread('new')) })
    expect(result.current.currentApp).toBe('Live')
    expect(result.current.screenshot).toEqual(shot('live'))
  })

  it('rejects a delayed tap on a previous frame from the same phone', async () => {
    const { result, backend, connect } = setup()
    await connect()
    const oldTap = result.current.runScreenshotAction
    backend.screenshot.mockResolvedValueOnce(shot('next'))
    await act(() => result.current.actions.onCaptureScreen())
    await act(async () => { oldTap({ action: 'tap', x: 1, y: 2 }) })
    expect(backend.execute).not.toHaveBeenCalled()
    expect(result.current.screenshot).toEqual(shot('next'))
  })

  it.each(['execute', 'screenshot', 'getDeviceState'] as const)(
    'revokes old and current taps after a direct command fails at %s until a new capture succeeds',
    async (failure) => {
      const { result, backend, connect } = setup()
      await connect()
      const oldTap = result.current.runScreenshotAction
      const tap = { action: 'tap', x: 5, y: 10 } as const
      backend[failure].mockRejectedValueOnce(new Error('interrupted'))
      await act(() => result.current.actions.onRunDirectAction({ action: 'home' }))
      expect(result.current.error).toBe('interrupted')
      expect(result.current.connected).toBe(true)
      expect(result.current.frameStale).toBe(true)
      expect(result.current.state.installedApps).toHaveLength(1)
      await act(async () => { oldTap(tap); result.current.runScreenshotAction(tap) })
      expect(backend.execute).toHaveBeenCalledTimes(1)
      backend.screenshot.mockRejectedValueOnce(new Error('still unavailable'))
      await act(() => result.current.actions.onCaptureScreen())
      expect(result.current.frameStale).toBe(true)
      await act(() => result.current.actions.onCaptureScreen())
      expect(result.current.frameStale).toBe(false)
      await act(async () => { oldTap(tap) })
      expect(backend.execute).toHaveBeenCalledTimes(1)
      await act(async () => { result.current.runScreenshotAction(tap) })
      expect(backend.execute).toHaveBeenCalledTimes(2)
      expect(backend.execute).toHaveBeenLastCalledWith(tap)
    },
  )

  it('ignores a late pre-write capture even when it finishes after a newer agent snapshot', async () => {
    const { result, backend, connect } = setup()
    await connect()
    const pending = deferred<DeviceScreenshot>()
    backend.screenshot.mockReturnValueOnce(pending.promise)
    const oldRead = result.current.refreshDisplayedSnapshot()
    act(() => { result.current.invalidateInteractiveFrame() })
    expect(result.current.frameStale).toBe(true)
    act(() => {
      result.current.applyDeviceSnapshot({ currentApp: 'Next', deviceState: { app: 'Next' }, screenshot: shot('next') })
    })
    pending.resolve(shot('old'))
    await expect(oldRead).rejects.toMatchObject({ name: 'AbortError' })
    expect(result.current.frameStale).toBe(false)
    expect(result.current.screenshot).toEqual(shot('next'))
  })

  it('clears the offline preview when the first live capture fails and lets the user retry', async () => {
    const { backend, result, connect } = setup()
    const thread = createAgentThread('old')
    thread.lastScreenshot = shot('old')
    act(() => { result.current.applySessionDeviceState(thread) })
    backend.screenshot.mockRejectedValueOnce(new Error('no capture'))
    await connect()
    expect(result.current.screenshot).toBeNull()
    expect(result.current.error).toBe('no capture')
    await act(() => result.current.actions.onCaptureScreen())
    expect(result.current.screenshot).toEqual(shot('live'))
  })

  it('releases a late connection after leaving the page with the picker open', async () => {
    const { backend, result } = setup()
    const pending = deferred<{ name: string; serial: string }>()
    backend.connect.mockReturnValueOnce(pending.promise)
    let connecting!: Promise<void>
    act(() => { connecting = result.current.actions.onConnectDevice() })
    await act(async () => {
      window.dispatchEvent(new Event('pagehide'))
      pending.resolve({ name: 'Late', serial: 'phone-1' })
      await connecting
    })
    expect(result.current.connected).toBe(false)
    expect(backend.screenshot).not.toHaveBeenCalled()
    expect(backend.disconnect).toHaveBeenCalledOnce()
  })

  it('aborts refresh after a user stop without ending the phone connection', async () => {
    const { backend, result, connect } = setup()
    await connect()
    const pending = deferred<DeviceScreenshot>()
    const run = new AbortController()
    backend.screenshot.mockReturnValueOnce(pending.promise)
    const refresh = result.current.refreshDisplayedSnapshot(run.signal)
    run.abort()
    await expect(refresh).rejects.toMatchObject({ name: 'AbortError' })
    await act(async () => { pending.resolve(shot('stopped')) })
    expect(result.current.connected).toBe(true)
    expect(result.current.screenshot).toEqual(shot('live'))
    expect(backend.getDeviceState).toHaveBeenCalledOnce()
  })

  it('releases the connection on unmount and ignores late transport events', async () => {
    const { backend, connect, unmount, unplug, onPendingStepReset } = setup()
    const lost = deferred<void>()
    backend.disconnected = lost.promise
    await connect()
    unmount()
    lost.resolve()
    unplug('phone-1')
    await lost.promise
    expect(backend.disconnect).toHaveBeenCalledOnce()
    expect(onPendingStepReset).not.toHaveBeenCalled()
  })

  it('uses an existing compatible keyboard without downloading another one', async () => {
    const { backend, result, connect } = setup()
    const fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchMock)
    await connect()
    await act(() => result.current.actions.onConfigureAdbKeyboard())
    expect(fetchMock).not.toHaveBeenCalled()
    expect(backend.enableAdbKeyboard).toHaveBeenCalledOnce()
  })

  it('probes Gemini directly without a proxy token when the OpenAI proxy is enabled', async () => {
    const { result } = setup()
    const fetchMock = vi.fn(async () => Response.json({ candidates: [] }))
    vi.stubGlobal('fetch', fetchMock)
    await act(() => result.current.actions.onRunDoctor())
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/models/flash:generateContent'), expect.anything())
    expect(result.current.state.doctorResults.find(({ id }) => id === 'model_api')?.status).toBe('ok')
  })
})

describe('multiple USB phones', () => {
  it('adds a standby phone and targets only the explicitly selected phone, including preferences', async () => {
    const { connect, add, select, result, backend, second, onPendingStepReset } = setup()
    await connect()
    const first = result.current
    await add()
    const [a, b] = result.current.devices.available
    expect(result.current.findTaskPhone(first.taskDeviceKey)).toBe(a.id)
    expect(a.serial).toBe('phone-1')
    expect(b.serial).toBe('phone-2')
    expect(result.current.devices.activeId).toBe(a.id)
    expect(result.current.activeBackend).toBe(backend)
    expect(first.connectionSignal?.aborted).toBe(false)
    expect(second.screenshot).not.toHaveBeenCalled()
    act(() => { result.current.actions.onActionSettleMsChange(510) })
    await select(b.id)
    expect(first.connectionSignal?.aborted).toBe(true)
    expect(result.current.findTaskPhone(first.taskDeviceKey)).toBe(a.id)
    expect(result.current.findTaskPhone(result.current.taskDeviceKey)).toBe(b.id)
    expect(onPendingStepReset).toHaveBeenCalledTimes(1)
    expect(backend.disconnect).not.toHaveBeenCalled()
    expect(result.current.devices.activeId).toBe(b.id)
    expect(result.current.activeBackend).toBe(second)
    expect(result.current.currentApp).toBe('Tablet App')
    expect(result.current.screenshot).toEqual(shot('tablet'))
    expect(result.current.state.installedApps).toEqual([{ packageName: 'app.tablet' }])
    expect(second.setTimingConfig).toHaveBeenCalledWith(expect.objectContaining({ actionSettleMs: 510 }))
    await act(() => result.current.actions.onRunDirectAction({ action: 'home' }))
    expect(second.execute).toHaveBeenCalledWith({ action: 'home' })
    expect(backend.execute).not.toHaveBeenCalled()
    backend.screenshot.mockResolvedValueOnce(shot('renewed'))
    await select(a.id)
    expect(result.current.screenshot).toEqual(shot('renewed'))
    expect(result.current.connectionSignal?.aborted).toBe(false)
    await act(async () => {
      first.runScreenshotAction({ action: 'tap', x: 1, y: 1 })
      await first.actions.onRunDirectAction({ action: 'back' })
      await first.actions.onDisconnectDevice()
      await first.devices.selectDevice(b.id)
    })
    expect(result.current.devices.activeId).toBe(a.id)
    expect(backend.execute).not.toHaveBeenCalled()
    expect(backend.disconnect).not.toHaveBeenCalled()
  })

  it('never promotes a standby phone when the selected phone is unplugged', async () => {
    const { connect, add, select, unplug, result, second, backend } = setup()
    await connect()
    await add()
    const standby = result.current.devices.available[1]
    await act(async () => { unplug('phone-1') })
    expect(result.current.connected).toBe(false)
    expect(result.current.devices.activeId).toBeUndefined()
    expect(result.current.screenshot).toBeNull()
    expect(result.current.devices.available).toEqual([standby])
    await act(() => result.current.actions.onRunDirectAction({ action: 'home' }))
    expect(second.execute).not.toHaveBeenCalled()
    expect(backend.execute).not.toHaveBeenCalled()
    await select(standby.id)
    expect(result.current.connected).toBe(true)
    expect(result.current.activeBackend).toBe(second)
  })

  it('does not expose a still connected standby backend to a controller after deselection', async () => {
    const { result, connect, add, select, backend, second, unplug } = setup()
    await connect()
    await add()
    await select(result.current.devices.available[1].id)
    await act(async () => { unplug('phone-2') })
    expect(result.current.connected).toBe(false)
    expect(result.current.activeBackend).not.toBe(backend)
    expect(second.disconnect).toHaveBeenCalledOnce()
    expect(backend.disconnect).not.toHaveBeenCalled()
  })

  it('keeps an added phone in standby if the original target disconnects during the picker', async () => {
    const { result, connect, second, unplug } = setup()
    await connect()
    const picker = deferred<{ serial: string; name: string }>()
    second.connect.mockReturnValueOnce(picker.promise)
    let adding!: Promise<void>
    act(() => { adding = result.current.devices.addDevice() })
    await act(async () => {
      unplug('phone-1')
      picker.resolve({ serial: 'new', name: 'New' })
      await adding
    })
    expect(result.current.connected).toBe(false)
    expect(result.current.devices.available.map((d) => d.serial)).toEqual(['new'])
    expect(second.screenshot).not.toHaveBeenCalled()
  })

  it('ignores the old transport after a standby device reconnects with the same serial', async () => {
    const { result, connect, add, second, remove, onPendingStepReset } = setup()
    const loss = deferred<void>()
    second.disconnected = loss.promise
    await connect()
    await add()
    const old = result.current.devices.available[1]
    const live = result.current.connectionSignal
    await remove(old.id)
    second.disconnected = undefined
    await add()
    await act(async () => { loss.resolve() })
    await remove(old.id)
    expect(second.disconnect).toHaveBeenCalledTimes(1)
    expect(result.current.devices.available).toHaveLength(2)
    expect(result.current.devices.available[1].id).not.toEqual(old.id)
    expect(result.current.connectionSignal).toBe(live)
    expect(onPendingStepReset).not.toHaveBeenCalled()
  })

  it('clears old images and app lists before a failing switch capture, then allows retry', async () => {
    const { result, connect, add, select, second, backend } = setup()
    await connect()
    await add()
    const stale = result.current
    const read = deferred<DeviceScreenshot>()
    backend.screenshot.mockReturnValueOnce(read.promise)
    const oldRead = stale.refreshDisplayedSnapshot().catch((error: Error) => error.name)
    second.screenshot.mockRejectedValueOnce(new Error('Capture failed'))
    await select(result.current.devices.available[1].id)
    read.resolve(shot('late'))
    expect(await oldRead).toBe('AbortError')
    expect(result.current.devices.error).toBe('Capture failed')
    expect(result.current.state.installedApps).toEqual([])
    expect(result.current.screenshot).toBeNull()
    expect(result.current.frameStale).toBe(true)
    await act(() => result.current.actions.onCaptureScreen())
    expect(result.current.screenshot).toEqual(shot('tablet'))
    expect(result.current.devices.error).toBe('')
    expect(result.current.state.installedApps).toEqual([{ packageName: 'app.tablet' }])
  })

  it('retires anonymous assignments on reconnect and trims serials on cable loss', async () => {
    const { connect, result, unplug, backend, addLog } = setup()
    await connect()
    expect(JSON.stringify(addLog.mock.calls)).not.toContain('phone-1')
    await act(async () => { unplug(' phone-1 ') })
    expect(result.current.connected).toBe(false)
    backend.connect.mockResolvedValue({ serial: '', name: 'Phone' })
    await connect()
    const key = result.current.taskDeviceKey
    expect(key).toMatch(/^connection:/)
    await act(() => result.current.actions.onDisconnectDevice())
    await connect()
    expect(result.current.taskDeviceKey).not.toBe(key)
    expect(result.current.findTaskPhone(key)).toBeUndefined()
  })

  it('rejects a duplicate serial and keeps the current phone and image', async () => {
    const { connect, result, add, second, backend } = setup()
    await connect()
    second.connect.mockResolvedValueOnce({ serial: 'phone-1', name: 'Duplicate' })
    await add()
    expect(result.current.devices.available).toHaveLength(1)
    expect(result.current.activeBackend).toBe(backend)
    expect(result.current.screenshot).toEqual(shot('live'))
    expect(second.disconnect).toHaveBeenCalledOnce()
    expect(second.connect).toHaveBeenCalledWith(new Set(['phone-1']))
    expect(result.current.devices.error).toContain('Duplicate')
  })

  it('rejects a factory that would reuse a live backend', async () => {
    const { connect, add, result, createBackend, backend } = setup()
    await connect()
    createBackend.mockReturnValueOnce(backend)
    await add()
    expect(backend.connect).toHaveBeenCalledOnce()
    expect(result.current.devices.available).toHaveLength(1)
  })

  it('drops only a standby device when it disconnects during a command', async () => {
    const { connect, add, result, second, backend, unplug, onPendingStepReset } = setup()
    await connect()
    await add()
    const write = deferred<string>()
    backend.execute.mockReturnValueOnce(write.promise)
    let pending!: Promise<void>
    act(() => { pending = result.current.actions.onRunDirectAction({ action: 'back' }) })
    await act(() => result.current.devices.selectDevice(result.current.devices.available[1].id))
    await act(async () => { unplug('phone-2'); write.resolve('ok'); await pending })
    expect(result.current.activeBackend).toBe(backend)
    expect(result.current.devices.available).toHaveLength(1)
    expect(second.disconnect).toHaveBeenCalledOnce()
    expect(second.execute).not.toHaveBeenCalled()
    expect(backend.screenshot).toHaveBeenCalledTimes(2)
    expect(onPendingStepReset).not.toHaveBeenCalled()
  })

  it.each(['pagehide', 'unmount'])('releases all phones on %s', async (reason) => {
    const { connect, add, unmount, backend, second, result } = setup()
    await connect()
    await add()
    const signal = result.current.connectionSignal
    if (reason === 'pagehide') {
      await act(async () => { window.dispatchEvent(new Event('pagehide')) })
      expect(result.current.devices.available).toHaveLength(0)
    }
    unmount()
    expect(signal?.aborted).toBe(true)
    expect(backend.disconnect).toHaveBeenCalledOnce()
    expect(second.disconnect).toHaveBeenCalledOnce()
  })
})

describe('manual demonstration callbacks', () => {
  it('observes the chosen backend and refreshed frame for explicit manual actions only', async () => {
    const finish = vi.fn(async () => {})
    const before = vi.fn(async () => finish)
    const { connect, add, select, second, result } = setup(before)
    await connect()
    await add()
    await select(result.current.devices.available[1].id)
    expect(before).not.toHaveBeenCalled()
    const action = { action: 'home' } as const
    await act(() => result.current.actions.onRunDirectAction(action))
    expect(before).toHaveBeenCalledWith(action, result.current.connectionSignal, second, shot('tablet').screen)
    expect(before.mock.invocationCallOrder[0]).toBeLessThan(second.execute.mock.invocationCallOrder[0])
    expect(finish).toHaveBeenCalledWith(true)
    expect(finish.mock.invocationCallOrder[0]).toBeGreaterThan(second.screenshot.mock.invocationCallOrder[1])
    second.screenshot.mockRejectedValueOnce(new Error('refresh'))
    await act(() => result.current.actions.onRunDirectAction(action))
    expect(finish).toHaveBeenLastCalledWith(false)
  })

  it('does not send a pending manual action after disconnect while learning', async () => {
    const finish = vi.fn(async () => {})
    const observation = deferred<typeof finish>()
    const { connect, result, backend, unplug } = setup(() => observation.promise)
    await connect()
    let pending!: Promise<void>
    act(() => { pending = result.current.actions.onRunDirectAction({ action: 'back' }) })
    await act(async () => { unplug('phone-1'); observation.resolve(finish); await pending })
    expect(backend.execute).not.toHaveBeenCalled()
    expect(finish).toHaveBeenCalledWith(false)
  })
})
