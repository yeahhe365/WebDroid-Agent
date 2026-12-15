// @vitest-environment jsdom
/// <reference types="node" />
import { webcrypto } from 'node:crypto'
import type { ComponentProps } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRoutes } from '../hooks/useRoutes'
import { readRouteDraft, saveRouteDraft } from '../lib/routeDraft'
import { changeRoute, loadRoutes, routeHash, ROUTES_KEY, type Route } from '../lib/routeReplay'
import { RoutesPanel } from './RoutesPanel'

const serial = 'mock-phone'
const key = 'sha256:' + 'f'.repeat(64)
const draftKey = 'webdroid.routeDraft.v1'
function route(): Route {
  const source = 'com.android.settings'
  const [a, b, c] = ['a', 'b', 'c'].map(s => s.repeat(64))
  return { id: crypto.randomUUID(), title: '查看电量', device: a, steps: [
    { source, before: a, after: b, target: { kind: 'tap', label: '电池', key: c } },
    { source, before: b, after: c, target: { kind: 'back' } },
  ] }
}
function storage() {
  const entries = new Map<string, string>()
  return {
    getItem: (name: string) => entries.get(name) ?? null,
    setItem: vi.fn((name: string, value: string) => { entries.set(name, value) }),
    removeItem: vi.fn((name: string) => { entries.delete(name) }),
  }
}
beforeEach(() => {
  vi.stubGlobal('crypto', webcrypto)
  vi.stubGlobal('localStorage', storage())
  vi.stubGlobal('sessionStorage', storage())
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
function setup() {
  const controller = new AbortController()
  const runTask = vi.fn(async (_id, _label, action) => { await action() })
  const execute = vi.fn()
  const refreshDisplayedSnapshot = vi.fn(async () => { throw new Error('test phone offline') })
  function Panel({ taskDeviceKey = key, signal = controller.signal }) {
    const routes = useRoutes()
    const device = { taskDeviceKey, connectionSignal: signal, activeBackend: { execute },
      refreshDisplayedSnapshot, state: { deviceInfo: { serial } } } as unknown as ComponentProps<typeof RoutesPanel>['device']
    return <RoutesPanel zh routes={routes} device={device} runTask={runTask} onClose={vi.fn()} />
  }
  const view = render(<Panel />)
  return { ...view, runTask, execute, refreshDisplayedSnapshot, controller, Panel }
}

describe('demonstration drafts', () => {
  it('restores verified steps without starting anything, then persists edits and discards explicitly', () => {
    const draft = { ...route(), title: '' }
    expect(saveRouteDraft(draft)).toBe(true)
    const { unmount, runTask } = setup()
    expect(screen.getByRole('status').textContent).toContain('已找回')
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '测试 123456' } })
    expect(screen.getByRole('button', { name: '保存路线' })).toHaveProperty('disabled', true)
    expect(readRouteDraft()).toEqual(draft)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '新名称' } })
    click('移除末步')
    unmount()
    setup()
    expect(screen.getByRole('textbox')).toHaveProperty('value', '新名称')
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
    click('放弃草稿')
    expect(readRouteDraft()).toBeUndefined()
    expect(loadRoutes()).toEqual([])
    expect(runTask).not.toHaveBeenCalled()
  })

  it('keeps a draft through failed writes and only clears it after saving the route', () => {
    const draft = route()
    saveRouteDraft(draft)
    setup()
    vi.mocked(sessionStorage.setItem).mockImplementationOnce(() => { throw new Error('quota') })
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '已修改' } })
    expect(screen.getByRole('alert').textContent).toContain('临时草稿')
    vi.mocked(localStorage.setItem).mockImplementationOnce(() => { throw new Error('quota') })
    click('保存路线')
    expect(readRouteDraft()).toEqual(draft)
    expect(screen.getByRole('textbox')).toHaveProperty('value', '已修改')
    click('保存路线')
    expect(loadRoutes()).toEqual([{ ...draft, title: '已修改' }])
    expect(readRouteDraft()).toBeUndefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('can save a copied tab’s draft without overwriting the route saved by its original tab', () => {
    const draft = route()
    const original = { ...draft, title: '原标签页的路线' }
    saveRouteDraft(draft)
    changeRoute(undefined, original)
    setup()
    click('保存路线')
    const saved = loadRoutes()!
    expect(saved).toEqual([{ ...draft, id: expect.any(String) }, original])
    expect(saved[0].id).not.toBe(original.id)
    expect(readRouteDraft()).toBeUndefined()
  })

  it('warns that a discarded draft may return if the browser cannot clear it', () => {
    saveRouteDraft(route())
    setup()
    vi.mocked(sessionStorage.removeItem).mockImplementationOnce(() => { throw new Error('blocked') })
    click('放弃草稿')
    expect(screen.getByRole('alert').textContent).toContain('刷新后可能再次出现')
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('rejects damaged records and drops metadata that does not belong to a step', () => {
    const draft = route()
    for (const value of ['{', 'null', JSON.stringify({ ...draft, id: 'invalid' }),
      JSON.stringify({ ...draft, steps: [{ ...draft.steps[0], after: ['d'.repeat(64)] }] })]) {
      sessionStorage.setItem(draftKey, value)
      expect(readRouteDraft()).toBeUndefined()
    }
    const extra = { ...draft, label: serial, steps: draft.steps.map(step => ({ ...step,
      title: serial, target: { ...step.target, x: 100, y: 200, title: serial }, screenshot: 'data:image' })) }
    sessionStorage.setItem(draftKey, JSON.stringify(extra))
    expect(readRouteDraft()).toEqual(draft)
    expect(saveRouteDraft(extra)).toBe(true)
    expect(JSON.parse(sessionStorage.getItem(draftKey)!)).toEqual(draft)
  })

  it('rejects raw serials and temporary connections, and keeps the recovered count in sync', () => {
    const { result } = renderHook(useRoutes)
    const signal = new AbortController().signal
    for (const id of [serial, 'connection:temporary', '']) expect(result.current.start(signal, id)).toBe(false)
    const draft = route()
    act(() => result.current.setDraft(draft))
    expect(result.current.start(signal, key)).toBe(false)
    expect(result.current.stepCount).toBe(2)
    act(() => result.current.setDraft({ ...draft, steps: draft.steps.slice(0, 1) }))
    expect(result.current.stepCount).toBe(1)
  })
})

describe('legacy route binding', () => {
  async function legacy() {
    const old = { ...route(), device: await routeHash(serial) }
    changeRoute(undefined, old)
    const view = setup()
    click('回放路线')
    await screen.findByRole('button', { name: '确认绑定原手机' })
    return { old, ...view }
  }

  it('requires an explicit bind and a separate replay even after cancelling and trying again', async () => {
    const { old, runTask, refreshDisplayedSnapshot, execute } = await legacy()
    click('取消')
    expect(loadRoutes()).toEqual([old])
    click('回放路线')
    fireEvent.click(await screen.findByRole('button', { name: '确认绑定原手机' }))
    expect(loadRoutes()).toEqual([{ ...old, device: await routeHash(key) }])
    expect(runTask).not.toHaveBeenCalled()
    expect(refreshDisplayedSnapshot).not.toHaveBeenCalled()
    click('回放路线')
    await screen.findByText(/页面或控件无法核对/)
    expect(runTask).toHaveBeenCalledOnce()
    expect(refreshDisplayedSnapshot).toHaveBeenCalledOnce()
    expect(execute).not.toHaveBeenCalled()
  })

  it('drops confirmation on a phone switch and refuses temporary devices', async () => {
    const { old, rerender, Panel, runTask } = await legacy()
    rerender(<Panel signal={new AbortController().signal} taskDeviceKey={'sha256:' + 'e'.repeat(64)} />)
    expect(screen.queryByText('确认绑定原手机')).toBeNull()
    rerender(<Panel taskDeviceKey="connection:temporary" />)
    expect(screen.getByRole('button', { name: '回放路线' })).toHaveProperty('disabled', true)
    expect(screen.getByRole('button', { name: '开始示范' })).toHaveProperty('disabled', true)
    expect(loadRoutes()).toEqual([old])
    expect(runTask).not.toHaveBeenCalled()
  })

  it('does not rebind after disconnect or overwrite a route edited elsewhere', async () => {
    const { old, controller, runTask, unmount } = await legacy()
    controller.abort()
    click('确认绑定原手机')
    expect(loadRoutes()).toEqual([old])
    unmount()
    setup()
    click('回放路线')
    await screen.findByRole('button', { name: '确认绑定原手机' })
    const updated = { ...old, title: '其他页面已修改' }
    localStorage.setItem(ROUTES_KEY, JSON.stringify([updated]))
    click('确认绑定原手机')
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(loadRoutes()).toEqual([updated])
    expect(runTask).not.toHaveBeenCalled()
  })
})

describe('route import preview', () => {
  async function choose() {
    click('导入路线')
    const input = await screen.findByLabelText(/选择路线文件/)
    const sample = route()
    const json = JSON.stringify({ type: 'webdroid-route', version: 1, data: sample })
    fireEvent.change(input, { target: { files: [{ name: 'route.json', size: json.length, text: async () => json }] } })
    const bind = await screen.findByRole('button', { name: '确认绑定并保存' })
    return { bind, sample, input, json }
  }

  it('displays the chosen file and accepts the same name again without reviving a stale preview', async () => {
    setup()
    const { input, json } = await choose()
    expect(input).toHaveProperty('hidden', true)
    expect(screen.getByText('route.json').getAttribute('title')).toBe('route.json')
    const opened = vi.fn()
    input.addEventListener('click', opened)
    click('重新选择文件')
    expect(opened).toHaveBeenCalledOnce()
    let finish!: (value: string) => void
    const slow = new Promise<string>(resolve => { finish = resolve })
    const upload = (name: string, text: Promise<string>) => fireEvent.change(input,
      { target: { files: [{ name, size: json.length, text: () => text }] } })
    upload('slow.json', slow)
    expect(screen.queryByRole('textbox')).toBeNull()
    upload('route.json', Promise.resolve('invalid'))
    await screen.findByRole('alert')
    upload('route.json', Promise.resolve(json.replace('查看电量', '重新导入')))
    await screen.findByDisplayValue('重新导入')
    await act(async () => { finish(json) })
    expect(screen.getByRole('textbox')).toHaveProperty('value', '重新导入')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(loadRoutes()).toEqual([])
  })

  it('requires a new confirmation after switching away and back during save, and only saves once', async () => {
    const { rerender, Panel } = setup()
    const { bind, input } = await choose()
    fireEvent.click(bind)
    expect(bind).toHaveProperty('disabled', true)
    expect(input).toHaveProperty('disabled', true)
    rerender(<Panel taskDeviceKey={'sha256:' + 'e'.repeat(64)} />)
    rerender(<Panel />)
    await screen.findByRole('alert')
    expect(loadRoutes()).toEqual([])
    expect(bind).toHaveProperty('disabled', false)
    fireEvent.click(bind)
    fireEvent.click(bind)
    await screen.findByText('查看电量')
    expect(loadRoutes()).toHaveLength(1)
    expect(localStorage.setItem).toHaveBeenCalledOnce()
  })

  it('cancels an in-flight save when returning to the list', async () => {
    setup()
    const { bind } = await choose()
    fireEvent.click(bind)
    click('返回路线列表')
    await act(async () => { await routeHash(key) })
    expect(loadRoutes()).toEqual([])
  })

  it('previews read-only steps and only creates a new local route after a deliberate bind', async () => {
    const { execute, runTask } = setup()
    const { sample, bind } = await choose()
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getAllByRole('textbox')).toHaveLength(1)
    expect(loadRoutes()).toEqual([])
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '验证码 123456' } })
    expect(bind).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' 新路线 ' } })
    fireEvent.click(bind)
    await screen.findByText('新路线')
    const saved = loadRoutes()![0]
    expect(saved.id).not.toBe(sample.id)
    expect(saved).toEqual({ id: saved.id, title: '新路线', device: await routeHash(key), steps: sample.steps })
    expect(execute).not.toHaveBeenCalled()
    expect(runTask).not.toHaveBeenCalled()
  })

  it('keeps preview available offline and cancels an in-flight bind on disconnect', async () => {
    const { controller, rerender, Panel, execute } = setup()
    rerender(<Panel taskDeviceKey="connection:temporary" />)
    const { bind } = await choose()
    expect(bind).toHaveProperty('disabled', true)
    rerender(<Panel />)
    fireEvent.click(bind)
    controller.abort()
    await screen.findByRole('alert')
    click('返回路线列表')
    expect(loadRoutes()).toEqual([])
    expect(execute).not.toHaveBeenCalled()
  })
})
