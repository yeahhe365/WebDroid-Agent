// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import type { useAutomations } from '../hooks/useAutomations'
import type { Automation, AutomationDraft } from '../lib/automations'
import { AutomationsPanel } from './AutomationsPanel'

afterEach(cleanup)

const phone = 'sha256:' + 'a'.repeat(64)
const draft: AutomationDraft = {
  title: 'Morning briefing', tasks: ['Check weather'], repeat: 'manual', time: '08:00',
  weekday: 1, deviceId: phone, deviceName: 'Pixel', enabled: false,
}
function harness(initial: AutomationDraft = draft, save: ReturnType<typeof vi.fn> = vi.fn(async () => true)) {
  const actions = {
    plans: [], error: null, running: null, stop: vi.fn(), launch: vi.fn(), canRun: vi.fn(() => true), save,
    remove: vi.fn(async () => true), deviceId: phone, deviceName: 'Pixel', saving: false,
  }
  function Host() {
    const [editing, setEditing] = useState<{ draft: AutomationDraft; original?: Automation }>({ draft: initial })
    const [saving, setSaving] = useState(false)
    return <AutomationsPanel zh automations={{ ...actions, editing, setEditing, saving, setSaving,
      resume: vi.fn() } as unknown as ReturnType<typeof useAutomations>} />
  }
  return { ...render(<Host />), actions }
}

it('reflects the enabled schedule when changing a bound manual workflow to weekly', async () => {
  const save = vi.fn(async () => true)
  const { actions } = harness(draft, save)
  fireEvent.change(screen.getByLabelText('重复'), { target: { value: 'weekly' } })
  expect(screen.getByLabelText('按时自动执行')).toHaveProperty('checked', true)
  fireEvent.change(screen.getByLabelText('星期'), { target: { value: '0' } })
  expect(screen.getByLabelText('按时自动执行')).toHaveProperty('checked', true)
  await act(async () => { fireEvent.submit(screen.getByRole('button', { name: '保存工作流' }).closest('form')!) })
  expect(save).toHaveBeenCalledWith({ ...draft, repeat: 'weekly', weekday: 0, enabled: true }, undefined)
  expect(actions.launch).not.toHaveBeenCalled()
})

it('disables every workflow control while an asynchronous save is pending', async () => {
  let finish!: (ok: boolean) => void
  const save = vi.fn(() => new Promise<boolean>(resolve => { finish = resolve }))
  harness({ ...draft, tasks: ['One', 'Two'] }, save)
  fireEvent.change(screen.getByLabelText('重复'), { target: { value: 'weekly' } })
  fireEvent.click(screen.getByLabelText('按时自动执行'))
  await act(async () => { fireEvent.submit(screen.getByRole('button', { name: '保存工作流' }).closest('form')!) })
  expect(save).toHaveBeenCalledOnce()
  const form = screen.getByRole('button', { name: '保存工作流' }).closest('form')!
  expect(form.getAttribute('aria-busy')).toBe('true')
  for (const control of Array.from(form.querySelectorAll('input, textarea, select, button'))) {
    expect(control.matches(':disabled')).toBe(true)
  }
  await act(async () => { finish(true) })
  expect(screen.queryByRole('button', { name: '保存工作流' })).toBeNull()
})
