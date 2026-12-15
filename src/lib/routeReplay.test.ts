import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DeviceBackend, DeviceScreenTree } from '../adapters/deviceTypes'
import { changeRoute, loadRoutes, recordTarget, replayRoute, routeFrame, routeHash, validRoute, type Route } from './routeReplay'

const serial = 'simulated-phone'
const pkg = 'com.android.settings'
const size = { width: 720, height: 1600 }
const bounds = { left: 100, right: 500, top: 40, bottom: 140 }
const node = { index: 0, text: 'Battery', clickable: true, enabled: true, bounds, packageName: pkg, className: 'Button' }
const tap = { action: 'tap' as const, x: 150, y: 80 }
const data = new Map<string, string>()
beforeEach(() => {
  data.clear()
  vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) })
})
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers() })

async function scenario() {
  const controller = new AbortController()
  const signal = controller.signal
  const trees: DeviceScreenTree[] = [
    { nodes: [node, { ...node, index: 1, text: 'private unrelated text', clickable: false, bounds: { ...bounds, top: 180, bottom: 200 } }] },
    { nodes: [{ ...node, text: 'Details' }] },
    { nodes: [{ ...node, text: 'Usage' }] },
  ]
  let index = 0
  const execute = vi.fn(async () => { index++; return 'ok' })
  const backend: DeviceBackend = {
    connect: vi.fn(), disconnect: vi.fn(), getCurrentApp: vi.fn(), execute,
    screenshot: vi.fn(async () => ({ screen: size, dataUrl: 'data:fake' })),
    getDeviceState: vi.fn(async () => ({ app: 'Settings', packageName: pkg })),
    getScreenTree: vi.fn(async () => trees[index]),
  }
  const route: Route = { id: 'r1', device: await routeHash(serial), title: 'Battery usage', steps: [] }
  while (index < trees.length - 1) {
    const before = (await routeFrame(backend, signal, size))!
    const target = (await recordTarget(before, tap))!
    index++
    const after = (await routeFrame(backend, signal, size))!
    route.steps.push({ source: before.source, before: before.signature, after: after.signature, target })
  }
  index = 0
  const progress = vi.fn()
  const invalidate = vi.fn()
  const input = { signal, backend, route, refresh: vi.fn(async () => ({ screenshot: { screen: size } })),
    invalidate, progress, serial, paused: () => undefined }
  return { controller, backend, signal, execute, trees, input, route, progress, invalidate }
}

describe('demonstration playback', () => {
  it('finds the live target after a small move and verifies both transitions without a model', async () => {
    const { trees, input, execute, invalidate, progress, route } = await scenario()
    trees[0].nodes[0] = { ...node, bounds: { ...bounds, left: 40 } }
    expect(await replayRoute(input)).toBe('done')
    expect(execute).toHaveBeenCalledTimes(2)
    expect(input.refresh).toHaveBeenCalledTimes(4)
    expect(execute).toHaveBeenNthCalledWith(1, { action: 'tap', x: 270, y: 90 }, expect.objectContaining({ signal: input.signal }))
    expect(invalidate).toHaveBeenCalledTimes(2)
    expect(progress).toHaveBeenLastCalledWith(2)
    expect(JSON.stringify(route)).not.toMatch(/private unrelated text|simulated-phone|data:fake|"x":/)
  })

  it('rechecks a loading start and a stale result once, without resending a tap', async () => {
    const { input, backend, execute, trees, progress } = await scenario()
    vi.mocked(backend.getScreenTree!).mockResolvedValueOnce({ nodes: [] })
      .mockResolvedValueOnce(trees[0]).mockResolvedValueOnce(trees[0])
    expect(await replayRoute(input)).toBe('done')
    expect(input.refresh).toHaveBeenCalledTimes(6)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(progress.mock.calls).toEqual([[1], [2]])
  })

  it('checks a briefly changed control again and resolves its new position', async () => {
    const { input, backend, trees, execute } = await scenario()
    vi.mocked(backend.getScreenTree!).mockResolvedValueOnce({ nodes: [{ ...node, enabled: false }] })
    trees[0].nodes[0] = { ...node, bounds: { ...bounds, left: 200 } }
    expect(await replayRoute(input)).toBe('done')
    expect(input.refresh).toHaveBeenCalledTimes(5)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(execute.mock.calls[0]).toContainEqual({ action: 'tap', x: 350, y: 90 })
  })

  it('ignores a passive system clock but stops immediately for overlays and sensitive pages', async () => {
    const { input, backend, trees, execute } = await scenario()
    const clock = { ...node, text: '18:05', packageName: 'com.android.systemui', clickable: false }
    trees[0].nodes.push(clock)
    for (const overlay of [{ ...clock, clickable: true }, { ...node, password: true }]) {
      vi.mocked(backend.getScreenTree!).mockResolvedValueOnce({ nodes: [node, overlay] })
      expect(await replayRoute(input)).toBe('changed')
      expect(execute).not.toHaveBeenCalled()
    }
    expect(await replayRoute(input)).toBe('done')
    expect(input.refresh).toHaveBeenCalledTimes(6)
  })

  it.each([false, true])('stops during the recheck delay (command already sent: %s)', async sent => {
    const { input, trees, execute, controller, progress } = await scenario()
    trees[Number(sent)].nodes = []
    vi.useFakeTimers()
    const pending = replayRoute(input)
    await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
    controller.abort()
    expect(await pending).toBe(sent ? 'review' : 'stopped')
    expect(vi.getTimerCount()).toBe(0)
    expect(input.refresh).toHaveBeenCalledTimes(sent ? 2 : 1)
    expect(execute).toHaveBeenCalledTimes(Number(sent))
    expect(progress).not.toHaveBeenCalled()
  })

  it('bounds the second observation even when the snapshot never settles', async () => {
    const { input, trees, execute } = await scenario()
    trees[0].nodes = []
    input.refresh.mockResolvedValueOnce({ screenshot: { screen: size } })
      .mockImplementationOnce(() => new Promise(() => {}))
    const timeout = new AbortController()
    const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal)
    const pending = replayRoute(input)
    await vi.waitFor(() => expect(input.refresh).toHaveBeenCalledTimes(2))
    expect(timer).toHaveBeenCalledWith(5000)
    timeout.abort()
    expect(await pending).toBe('changed')
    expect(execute).not.toHaveBeenCalled()
  })

  it('does not wait for a hanging command or send another after stop', async () => {
    const { input, execute, controller, progress } = await scenario()
    execute.mockImplementationOnce(() => new Promise(() => {}))
    const pending = replayRoute(input)
    await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1))
    controller.abort()
    expect(await pending).toBe('review')
    expect(input.refresh).toHaveBeenCalledTimes(1)
    expect(progress).not.toHaveBeenCalled()
  })

  it('rejects an unerased foreign selection, a new app or an unreadable page', async () => {
    const { input, trees, execute } = await scenario()
    expect(await replayRoute({ ...input, serial: 'other' })).toBe('device')
    trees[0].nodes[0] = { ...node, packageName: 'com.example.other' }
    expect(await replayRoute(input)).toBe('changed')
    trees[0].nodes = []
    expect(await replayRoute(input)).toBe('changed')
    expect(input.refresh).toHaveBeenCalledTimes(3)
    expect(execute).not.toHaveBeenCalled()
  })

  it('stops if an action is sent but a later read does not match or the response is lost', async () => {
    const { input, trees, execute, progress } = await scenario()
    trees[1].nodes[0].text = 'Unexpected'
    expect(await replayRoute(input)).toBe('review')
    expect(input.refresh).toHaveBeenCalledTimes(3)
    expect(execute).toHaveBeenCalledTimes(1)
    expect(progress).not.toHaveBeenCalled()
    const other = await scenario()
    other.execute.mockRejectedValueOnce(new Error('timeout'))
    expect(await replayRoute(other.input)).toBe('review')
    expect(other.input.refresh).toHaveBeenCalledTimes(1)
    expect(other.execute).toHaveBeenCalledTimes(1)
  })

  it('revalidates after pause and cancels on disconnect while paused', async () => {
    const { input, trees, execute } = await scenario()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const paused = vi.fn<() => Promise<void> | undefined>().mockReturnValueOnce(gate)
    const result = replayRoute({ ...input, paused })
    await vi.waitFor(() => expect(paused).toHaveBeenCalled())
    expect(execute).not.toHaveBeenCalled()
    trees[0].nodes[0] = { ...node, enabled: false }
    release()
    expect(await result).toBe('changed')
    const second = await scenario()
    const pending = replayRoute({ ...second.input, paused: () => new Promise<void>(() => {}) })
    second.controller.abort()
    expect(await pending).toBe('stopped')
    expect(second.execute).not.toHaveBeenCalled()
  })

  it('does not learn account fields, raw input or unidentifiable actions', async () => {
    const { backend, signal, trees } = await scenario()
    const frame = (await routeFrame(backend, signal, size))!
    expect(await recordTarget(frame, { action: 'input_text', text: 'sensitive' })).toBeNull()
    expect(await recordTarget(frame, { ...tap, risk: 'sensitive' })).toBeNull()
    expect(await recordTarget(frame, { ...tap, x: 640 })).toBeNull()
    trees[0].nodes.push({ ...node, password: true })
    expect(await routeFrame(backend, signal, size)).toBeNull()
  })

  it.each(['同意', '立即支付', '发送', '停用并删除', 'Authorize', 'Sign in', 'sk-ABCDEFGHIJKLMNOPQ', '提交订单'])('does not learn %s', async label => {
    const { backend, signal, trees } = await scenario()
    trees[0].nodes[0] = { ...node, text: label }
    const frame = await routeFrame(backend, signal, size)
    if (frame) expect(await recordTarget(frame, tap)).toBeNull()
    else expect(frame).toBeNull()
  })

  it('does not execute stale or corrupted stored actions', async () => {
    const { input, route, execute } = await scenario()
    route.steps[0].target = { kind: 'input_text', text: 'no' } as unknown as Route['steps'][number]['target']
    expect(validRoute(route)).toBe(false)
    expect(await replayRoute(input)).toBe('device')
    expect(execute).not.toHaveBeenCalled()
    expect(changeRoute(undefined, route)).toBe(false)
  })

  it('rejects stale edits and preserves unreadable storage', async () => {
    const { route } = await scenario()
    expect(changeRoute(undefined, route)).toBe(true)
    const next = { ...route, title: 'Battery' }
    expect(changeRoute(route, next)).toBe(true)
    expect(changeRoute(route)).toBe(false)
    expect(loadRoutes()).toEqual([next])
    const key = [...data.keys()][0]
    data.set(key, '{')
    expect(changeRoute(next)).toBe(false)
    expect(data.get(key)).toBe('{')
  })
})
