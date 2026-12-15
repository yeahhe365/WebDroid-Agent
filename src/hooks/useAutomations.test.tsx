// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTOMATIONS_KEY, checkpoint, nextOccurrence, readAutomations, slotFor, validateAutomation,
  type Automation, type AutomationInput, type TaskOutcome,
} from '../lib/automations'
import { AutomationsPanel } from '../components/AutomationsPanel'
import { useAutomations } from './useAutomations'

const monday = new Date(2026, 11, 14, 8, 0)
const phoneA = 'sha256:' + 'a'.repeat(64)
const phoneB = 'sha256:' + 'b'.repeat(64)
const plan: Automation = {
  id: 'daily', revision: 1, title: 'Morning briefing', tasks: ['Weather', 'Traffic'], repeat: 'daily',
  weekday: 1, time: '08:00', deviceId: phoneA, deviceName: 'Phone', enabled: true, history: [],
}
const start = () => ({
  deviceId: phoneA, deviceName: 'Phone', busy: false, ready: true, threadId: 'chat1',
  stop: vi.fn(), runAutomationTask: vi.fn<AutomationInput['runAutomationTask']>().mockResolvedValue('done'),
})

beforeEach(() => {
  const records = new Map([[AUTOMATIONS_KEY, JSON.stringify([plan])]])
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: vi.fn((key: string, value: string) => { records.set(key, value) }),
  })
  const held = new Set<string>()
  vi.stubGlobal('navigator', { locks: { request: async (
    name: string, opts: object | (() => unknown), callback?: (lock: object | null) => unknown,
  ) => {
    if (typeof opts === 'function') return opts()
    if (held.has(name)) return callback?.(null)
    held.add(name)
    try { return await callback?.({}) } finally { held.delete(name) }
  } } })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('scheduled workflows', () => {
  it('requires an assigned phone and a local weekday and skips repeated wall-clock minutes', () => {
    const weekly = { ...plan, repeat: 'weekly' as const }
    const slot = slotFor(weekly, monday)
    expect(slot).toBeTruthy()
    expect(slotFor({ ...weekly, lastSlot: slot }, monday)).toBeUndefined()
    expect(slotFor({ ...weekly, weekday: 2 }, monday)).toBeUndefined()
    expect(slotFor({ ...plan, enabled: false }, monday)).toBeUndefined()
    expect(slotFor({ ...plan, deviceId: '' }, monday)).toBeUndefined()
    expect(validateAutomation({ ...plan, deviceId: '' })).toBe('invalid')
    expect(validateAutomation({ ...plan, tasks: ['   '] })).toBe('invalid')
    expect(validateAutomation({ ...plan, tasks: ['password: 789011'] })).toBe('sensitive')
  })

  it('computes local dates for daily and weekly plans without reviving disabled or legacy schedules', () => {
    const at = monday.getTime()
    expect(nextOccurrence(plan, at - 1)).toEqual(monday)
    expect(nextOccurrence(plan, at)).toEqual(new Date(2026, 11, 15, 8))
    expect(nextOccurrence({ ...plan, repeat: 'weekly' }, at)).toEqual(new Date(2026, 11, 21, 8))
    expect(nextOccurrence({ ...plan, enabled: false }, at)).toBeUndefined()
    expect(nextOccurrence({ ...plan, deviceId: 'old-serial' }, at)).toBeUndefined()
  })

  it('retains the draft and original assignment when the editor closes and the selected phone changes', async () => {
    const input = start()
    function Tools({ open, id }: { open: boolean; id: string }) {
      const automations = useAutomations({ ...input, deviceId: id })
      return open && <AutomationsPanel zh automations={automations} />
    }
    const { rerender } = render(<Tools open id={phoneA} />)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('工作流名称'), { target: { value: '下周安排' } })
    fireEvent.change(screen.getByLabelText('任务 2'), { target: { value: '查询地铁' } })
    fireEvent.change(screen.getByLabelText('重复'), { target: { value: 'weekly' } })
    rerender(<Tools open={false} id={phoneB} />)
    rerender(<Tools open id={phoneB} />)
    expect(screen.getByDisplayValue('下周安排')).toBeTruthy()
    expect(screen.getByDisplayValue('查询地铁')).toBeTruthy()
    expect(screen.getByDisplayValue('每周')).toBeTruthy()
    expect(screen.getByText('Phone · aaaaaa')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /重新绑定当前手机/ }))
    expect(screen.getByText('Phone · bbbbbb')).toBeTruthy()
    expect((screen.getByLabelText('按时自动执行') as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '保存工作流' }))
    await screen.findByText('下周安排')
    expect(readAutomations()![0]).toMatchObject({ deviceId: phoneB, tasks: ['Weather', '查询地铁'], enabled: false })
  })

  it('requires a deliberate rebind of an old serial without displaying the serial or enabling a schedule', async () => {
    const input = start()
    localStorage.setItem(AUTOMATIONS_KEY, JSON.stringify([{ ...plan, deviceId: 'old-serial' }]))
    function Panel() { return <AutomationsPanel zh automations={useAutomations(input)} /> }
    render(<Panel />)
    expect(screen.queryByText(/old-serial/)).toBeNull()
    expect(screen.getByText(/旧绑定/)).toBeTruthy()
    expect((screen.getByRole('button', { name: '立即执行' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.click(screen.getByRole('button', { name: /重新绑定当前手机/ }))
    fireEvent.click(screen.getByRole('button', { name: '保存工作流' }))
    await screen.findByText('启用定时')
    expect(readAutomations()![0]).toMatchObject({ deviceId: phoneA, enabled: false })
    expect(screen.queryByText(/old-serial/)).toBeNull()
  })

  it('waits until the dispatch window closes and records an unselected phone only once across tabs', async () => {
    vi.useFakeTimers({ now: monday.getTime() - 1000 })
    const input = { ...start(), deviceId: '' }
    renderHook(() => useAutomations(input))
    renderHook(() => useAutomations(input))
    await act(() => vi.advanceTimersByTimeAsync(15999))
    expect(readAutomations()![0].history).toEqual([])
    await act(() => vi.advanceTimersByTimeAsync(1))
    expect(readAutomations()![0].history).toEqual([expect.objectContaining({ reason: 'unselected', at: monday.getTime() })])
    expect(input.runAutomationTask).not.toHaveBeenCalled()
  })

  it('leaves the scheduled slot available to a tab with the correct phone', async () => {
    vi.useFakeTimers({ now: monday.getTime() - 1000 })
    const input = start()
    renderHook(() => useAutomations({ ...input, deviceId: phoneB }))
    renderHook(() => useAutomations(input))
    await act(() => vi.advanceTimersByTimeAsync(17000))
    expect(readAutomations()![0].history).toEqual([expect.objectContaining({ status: 'done', completed: 2 })])
    expect(input.runAutomationTask).toHaveBeenCalledTimes(2)
  })

  it('records the missed slot when the browser sleeps through a scheduled start', async () => {
    vi.useFakeTimers({ now: monday.getTime() - 120000 })
    const input = start()
    renderHook(() => useAutomations(input))
    vi.setSystemTime(monday.getTime() + 3600000)
    await act(() => vi.advanceTimersByTimeAsync(61000))
    expect(readAutomations()![0].history).toEqual([expect.objectContaining({ reason: 'expired', at: monday.getTime() })])
    expect(input.runAutomationTask).not.toHaveBeenCalled()
  })

  it.each(['suspend', 'freeze', 'long request'])('handles %s before dispatching the next step', async mode => {
    vi.useFakeTimers({ now: monday.getTime() + 60000 })
    const input = start()
    const { result } = renderHook(() => useAutomations(input))
    input.runAutomationTask.mockImplementationOnce(async () => {
      if (mode === 'suspend') vi.setSystemTime(monday.getTime() + 3600000)
      if (mode === 'freeze') document.dispatchEvent(new Event('freeze'))
      if (mode === 'long request') await vi.advanceTimersByTimeAsync(200000)
      return 'done'
    })
    await act(() => result.current.launch(plan))
    if (mode !== 'long request') {
      expect(input.runAutomationTask.mock.calls.map(([task]) => [task])).toEqual([['Weather']])
      const paused = readAutomations()![0]
      expect(paused.history[0]).toMatchObject({ status: 'paused', reason: 'suspended', completed: 1 })
      expect(checkpoint(paused, 'other')).toBeUndefined()
      expect(checkpoint({ ...paused, revision: 2 }, 'chat1')).toBeUndefined()
      expect(checkpoint({ ...paused, history: [{ ...paused.history[0], status: 'unfinished' }] }, 'chat1')).toBeUndefined()
      const resume = result.current.resume(paused)!
      await act(() => resume())
      await act(() => resume())
      expect(result.current.error).toBe('changed')
    }
    expect(input.runAutomationTask.mock.calls.map(([task]) => [task])).toEqual([['Weather'], ['Traffic']])
    expect(readAutomations()![0].history[0]).toMatchObject({ status: 'done', completed: 2 })
  })

  it('revokes dispatch after freeze even inside the task, with no automatic retry', async () => {
    const input = start()
    const { result } = renderHook(() => useAutomations(input))
    input.runAutomationTask.mockImplementationOnce(async (_, canContinue) => {
      expect(canContinue()).toBe(true)
      document.dispatchEvent(new Event('freeze'))
      expect(canContinue()).toBe(false)
      return 'paused'
    })
    await act(() => result.current.launch(plan))
    const paused = readAutomations()![0]
    expect(paused.history[0]).toMatchObject({ status: 'paused', reason: 'suspended', completed: 0 })
    expect(result.current.resume(paused)).toBeUndefined()
    expect(input.runAutomationTask).toHaveBeenCalledOnce()
  })

  it('claims once across two tabs and records each completed task', async () => {
    vi.useFakeTimers({ now: monday.getTime() - 1000 })
    const input = start()
    input.runAutomationTask.mockImplementation(async () => {
      expect(readAutomations()?.[0].history[0].status).toBe('unfinished')
      return 'done'
    })
    renderHook(() => useAutomations(input))
    renderHook(() => useAutomations(input))
    await act(() => vi.advanceTimersByTimeAsync(1100))
    expect(input.runAutomationTask.mock.calls.map(([task]) => [task])).toEqual([['Weather'], ['Traffic']])
    const saved = readAutomations()![0]
    expect(saved.history).toEqual([expect.objectContaining({ completed: 2, status: 'done', manual: false })])
    expect(slotFor(saved, monday)).toBeUndefined()
  })

  it('excludes concurrent workflows on the same phone across tabs while allowing a different phone', async () => {
    const other = { ...plan, id: 'other', tasks: ['Other task'] }
    const separate = { ...other, id: 'separate', deviceId: phoneB }
    localStorage.setItem(AUTOMATIONS_KEY, JSON.stringify([plan, other, separate]))
    const input = start()
    const first = renderHook(() => useAutomations(input))
    const another = start()
    const second = renderHook(() => useAutomations(another))
    const independent = renderHook(() => useAutomations({ ...another, deviceId: phoneB }))
    let finish!: (outcome: TaskOutcome) => void
    input.runAutomationTask.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    let running!: Promise<void>
    await act(async () => { running = first.result.current.launch(plan) })
    await act(() => second.result.current.launch(other))
    expect(another.runAutomationTask).not.toHaveBeenCalled()
    expect(second.result.current.error).toBe('busy')
    await act(() => independent.result.current.launch(separate))
    expect(another.runAutomationTask).toHaveBeenCalledTimes(1)
    await act(async () => { finish('done'); await running })
    await act(() => second.result.current.launch(other))
    expect(another.runAutomationTask).toHaveBeenCalledTimes(2)
  })

  it('rejects edits, schedule toggles and deletion from another tab until the run has finished', async () => {
    const other = { ...plan, id: 'other' }
    localStorage.setItem(AUTOMATIONS_KEY, JSON.stringify([plan, other]))
    const input = start()
    const first = renderHook(() => useAutomations(input))
    const second = renderHook(() => useAutomations(start()))
    let finish!: (outcome: TaskOutcome) => void
    input.runAutomationTask.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    let running!: Promise<void>
    await act(async () => { running = first.result.current.launch(plan) })
    expect(first.result.current.running?.step).toBe(1)
    const inFlight = readAutomations()![0]
    const edit = { ...plan, tasks: ['Different task'] }
    for (const change of [
      () => second.result.current.save(edit, plan),
      () => second.result.current.save({ ...plan, enabled: false }, plan),
      () => second.result.current.remove(plan),
    ]) {
      await act(async () => { expect(await change()).toBe(false) })
      expect(second.result.current.error).toBe('locked')
      expect(readAutomations()![0]).toEqual(inFlight)
    }
    await act(async () => { expect(await second.result.current.remove(other)).toBe(true) })
    await act(async () => { finish('done'); await running })
    expect(input.runAutomationTask.mock.calls.map(([task]) => [task])).toEqual([['Weather'], ['Traffic']])
    await act(async () => { expect(await second.result.current.save(edit, plan)).toBe(true) })
    const updated = readAutomations()![0]
    expect(updated).toMatchObject({ tasks: edit.tasks, revision: 2, history: [{ completed: 2, status: 'done' }] })
    await act(async () => { expect(await second.result.current.remove(updated)).toBe(true) })
    expect(readAutomations()).toEqual([])
  })

  it('preserves the editor input and reports a conflict when the workflow starts in another tab', async () => {
    const input = start()
    const first = renderHook(() => useAutomations(input))
    function Panel() { return <AutomationsPanel zh automations={useAutomations(start())} /> }
    render(<Panel />)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByLabelText('工作流名称'), { target: { value: '明早的任务' } })
    let finish!: (outcome: TaskOutcome) => void
    input.runAutomationTask.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    let running!: Promise<void>
    await act(async () => { running = first.result.current.launch(plan) })
    const save = screen.getByRole('button', { name: '保存工作流' })
    fireEvent.click(save)
    expect((await screen.findByRole('alert')).textContent).toContain('工作流正在运行')
    expect(screen.getByDisplayValue('明早的任务')).toBeTruthy()
    expect(readAutomations()![0].title).toBe(plan.title)
    await act(async () => { finish('done'); await running })
    fireEvent.click(save)
    await screen.findByText('明早的任务')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not send the first task if saving its claim took the remaining trigger window', async () => {
    vi.useFakeTimers({ now: monday.getTime() - 1000 })
    const input = start()
    const write = vi.mocked(localStorage.setItem).getMockImplementation()!
    vi.mocked(localStorage.setItem).mockImplementationOnce((key, value) => {
      write(key, value)
      vi.setSystemTime(monday.getTime() + 15000)
    })
    renderHook(() => useAutomations(input))
    await act(() => vi.advanceTimersByTimeAsync(1100))
    expect(input.runAutomationTask).not.toHaveBeenCalled()
    expect(readAutomations()?.[0].history).toEqual([expect.objectContaining({ status: 'busy', completed: 0 })])
  })

  it('does not catch up a just-enabled plan when another tab runs a delayed timer', async () => {
    vi.useFakeTimers({ now: monday.getTime() + 1000 })
    const input = start()
    const paused = { ...plan, enabled: false }
    localStorage.setItem(AUTOMATIONS_KEY, JSON.stringify([paused]))
    const { result } = renderHook(() => useAutomations(input))
    await act(() => result.current.save(plan, paused))
    const saved = readAutomations()![0]
    expect(slotFor(saved, new Date())).toBeUndefined()
    expect(slotFor(saved, new Date(2026, 11, 15, 8))).toBeTruthy()
  })

  it('saves progress before starting the next task and stops if the checkpoint fails', async () => {
    const input = start()
    const { result } = renderHook(() => useAutomations(input))
    input.runAutomationTask.mockImplementationOnce(async () => {
      vi.mocked(localStorage.setItem).mockImplementation(() => { throw Error('quota') })
      return 'done'
    })
    await act(() => result.current.launch(plan))
    expect(input.runAutomationTask).toHaveBeenCalledTimes(1)
    expect(result.current.error).toBe('storage')
    expect(result.current.plans).toEqual(readAutomations())
  })

  it('invalidates a pending deletion when a different tab has edited the workflow', () => {
    const input = start()
    function Panel() { return <AutomationsPanel zh automations={useAutomations(input)} /> }
    render(<Panel />)
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(screen.getByRole('button', { name: '确认删除' })).toBeTruthy()
    localStorage.setItem(AUTOMATIONS_KEY, JSON.stringify([{ ...plan, title: 'Updated', revision: 2 }]))
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: AUTOMATIONS_KEY })) })
    expect(screen.queryByRole('button', { name: '确认删除' })).toBeNull()
    expect(screen.getByText('Updated')).toBeTruthy()
  })

  it('waits for the commit releasing the previous step before dispatching again', async () => {
    const input = start()
    const { result, rerender } = renderHook((p) => useAutomations(p), { initialProps: input })
    let finish!: (outcome: TaskOutcome) => void
    input.runAutomationTask.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    let running!: Promise<void>
    await act(async () => { running = result.current.launch(plan) })
    rerender({ ...input, busy: true, ready: false })
    await act(async () => {
      finish('done')
      await Promise.resolve()
      expect(input.runAutomationTask).toHaveBeenCalledTimes(1)
      rerender(input)
    })
    await act(async () => running)
    expect(input.runAutomationTask.mock.calls.map(([task]) => [task])).toEqual([['Weather'], ['Traffic']])
    expect(readAutomations()?.[0].history[0]).toMatchObject({ status: 'done', completed: 2 })
  })

  it('records a busy skip for other plans due in the same minute', async () => {
    vi.useFakeTimers({ now: monday.getTime() - 1000 })
    const input = start()
    const other = { ...plan, id: 'other', tasks: ['Second plan'] }
    localStorage.setItem(AUTOMATIONS_KEY, JSON.stringify([plan, other]))
    renderHook(() => useAutomations(input))
    await act(() => vi.advanceTimersByTimeAsync(1100))
    expect(input.runAutomationTask.mock.calls.map(([task]) => [task])).toEqual([['Weather'], ['Traffic']])
    const [first, skipped] = readAutomations()!
    expect(first.history[0]).toMatchObject({ status: 'done', completed: 2 })
    expect(skipped.history[0]).toMatchObject({ status: 'busy', completed: 0 })
    expect(slotFor(skipped, monday)).toBeUndefined()
  })

  it('does not catch up when a tab opens late or reconnects in the scheduled minute', async () => {
    vi.useFakeTimers({ now: monday.getTime() - 1000 })
    const input = start()
    const { rerender } = renderHook((p) => useAutomations(p), { initialProps: { ...input, deviceId: 'other' } })
    await act(() => vi.advanceTimersByTimeAsync(1001))
    rerender(input)
    renderHook(() => useAutomations(input))
    await act(() => vi.advanceTimersByTimeAsync(61000))
    expect(input.runAutomationTask).not.toHaveBeenCalled()
  })

  it('does not dispatch any task when the claim cannot be saved', async () => {
    const input = start()
    const { result } = renderHook(() => useAutomations(input))
    vi.mocked(localStorage.setItem).mockImplementation(() => { throw Error('quota') })
    await act(() => result.current.launch(plan))
    expect(result.current.error).toBe('storage')
    expect(input.runAutomationTask).not.toHaveBeenCalled()
  })

  it.each<TaskOutcome>(['busy', 'paused', 'failed'])('terminates the workflow on %s', async status => {
    const input = start()
    input.runAutomationTask.mockResolvedValueOnce(status)
    const { result } = renderHook(() => useAutomations(input))
    await act(() => result.current.launch(plan))
    expect(input.runAutomationTask.mock.calls.map(([task]) => [task])).toEqual([['Weather']])
    expect(result.current.plans[0].history[0]).toMatchObject({ status, completed: 0, manual: true })
  })

  it.each(['deviceId', 'threadId'])('cancels the rest after changing %s, even when returning', async key => {
    const input = start()
    const { result, rerender } = renderHook(p => useAutomations(p), { initialProps: input })
    let finish!: (outcome: TaskOutcome) => void
    input.runAutomationTask.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    let running!: Promise<void>
    await act(async () => { running = result.current.launch(plan) })
    expect(input.runAutomationTask).toHaveBeenCalledTimes(1)
    rerender({ ...input, [key]: 'other' })
    rerender(input)
    await act(async () => { finish('done'); await running })
    expect(input.runAutomationTask).toHaveBeenCalledTimes(1)
    expect(readAutomations()?.[0].history[0]).toMatchObject({ status: 'paused', completed: 1 })
  })

  it('respects an explicit stop even when the current task finishes successfully', async () => {
    const input = start()
    const { result } = renderHook(() => useAutomations(input))
    input.runAutomationTask.mockImplementationOnce(async () => { result.current.stop(); return 'done' })
    await act(() => result.current.launch(plan))
    expect(input.stop).toHaveBeenCalledTimes(1)
    expect(input.runAutomationTask).toHaveBeenCalledTimes(1)
    expect(result.current.running).toBeNull()
  })

  it('refuses stale edits, deleted plans and stale manual dispatch', async () => {
    const input = start()
    const { result } = renderHook(() => useAutomations(input))
    await act(async () => { expect(await result.current.save({ ...plan, enabled: false }, plan)).toBe(true) })
    await act(async () => { expect(await result.current.remove(plan)).toBe(false) })
    await act(() => result.current.launch(plan))
    expect(input.runAutomationTask).not.toHaveBeenCalled()
    expect(result.current.error).toBe('changed')
    expect(readAutomations()?.[0].enabled).toBe(false)
  })

  it('leaves a broken store untouched', async () => {
    localStorage.setItem(AUTOMATIONS_KEY, '{')
    const { result } = renderHook(() => useAutomations(start()))
    await act(async () => { expect(await result.current.save(plan)).toBe(false) })
    expect(localStorage.getItem(AUTOMATIONS_KEY)).toBe('{')
  })

  it('previews the sample workflow as an editable, unscheduled draft without starting it', () => {
    localStorage.setItem(AUTOMATIONS_KEY, '[]')
    const input = start()
    function Panel() { return <AutomationsPanel zh automations={useAutomations(input)} /> }
    render(<Panel />)
    fireEvent.click(screen.getByRole('button', { name: '使用示例' }))
    expect(screen.getByLabelText('工作流名称')).toHaveProperty('value', '早间简报')
    expect(screen.getByLabelText('任务 2')).toHaveProperty('value', '查看今天的日历安排')
    expect(screen.getByRole('combobox')).toHaveProperty('value', 'manual')
    expect(input.runAutomationTask).not.toHaveBeenCalled()
    expect(readAutomations()).toEqual([])
  })

  it('saves, reorders, pauses and removes a weekly plan through the editor', async () => {
    const input = start()
    localStorage.setItem(AUTOMATIONS_KEY, '[]')
    function Panel() { return <AutomationsPanel zh automations={useAutomations(input)} /> }
    render(<Panel />)
    const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
    const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
    click('新建工作流')
    set('工作流名称', '早间简报')
    set('任务 1', '查询交通')
    click('＋ 添加任务')
    set('任务 2', '查询天气')
    click('上移任务 2')
    set('重复', 'weekly')
    set('星期', '4')
    set('本地时间', '11:00')
    click('保存工作流')
    await screen.findByText('早间简报')
    expect(readAutomations()?.[0]).toMatchObject({ tasks: ['查询天气', '查询交通'], time: '11:00', weekday: 4, enabled: true })
    click('暂停定时')
    await waitFor(() => expect(readAutomations()?.[0].enabled).toBe(false))
    click('删除')
    click('确认删除')
    await waitFor(() => expect(readAutomations()).toEqual([]))
    expect(input.runAutomationTask).not.toHaveBeenCalled()
  })
})
