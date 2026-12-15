// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ChatQueue, QueueItem } from '../hooks/agentRunInteraction'
import { QueuePanel } from './QueuePanel'

afterEach(cleanup)

function setup(item: QueueItem, zh: boolean) {
  const queue: ChatQueue = { items: [item], hold: vi.fn(() => true), edit: vi.fn(() => true), withdraw: vi.fn(() => true) }
  const { rerender } = render(<QueuePanel zh={zh} queue={queue} />)
  return { queue, update: (items: QueueItem[]) => rerender(<QueuePanel zh={zh} queue={{ ...queue, items }} />) }
}

it('holds a task during editing and saves only the latest revision', () => {
  const task: QueueItem = { id: '1', message: '原任务', kind: 'task' }
  const { queue, update } = setup(task, true)
  fireEvent.click(screen.getByRole('button', { name: '编辑' }))
  expect(queue.hold).toHaveBeenCalledWith(task)
  const held = { ...task, held: true }
  update([held])
  const editor = screen.getByRole('textbox', { name: '编辑消息' })
  fireEvent.change(editor, { target: { value: '  ' } })
  expect(screen.getByRole('button', { name: '保存修改' })).toHaveProperty('disabled', true)
  fireEvent.change(editor, { target: { value: '新任务' } })
  fireEvent.click(screen.getByRole('button', { name: '保存修改' }))
  expect(queue.edit).toHaveBeenCalledWith(held, '新任务')
})

it('retains unsaved text and prevents editing a supplement after dispatch', () => {
  const { queue, update } = setup({ id: '2', message: 'Original', kind: 'supplement' }, false)
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'My unsent text' } })
  update([])
  expect(screen.getByRole('textbox')).toHaveProperty('value', 'My unsent text')
  expect(screen.getByRole('alert').textContent).toContain('No changes applied')
  expect(screen.queryByRole('button', { name: 'Save changes' })).toBeNull()
  expect(queue.edit).not.toHaveBeenCalled()
  expect(queue.hold).not.toHaveBeenCalled()
})


it('releases a held task with a distinct resume confirmation', () => {
  const held: QueueItem = { id: '3', message: 'Original', kind: 'task', held: true }
  const { queue } = setup(held, false)
  fireEvent.click(screen.getByRole('button', { name: 'Resume original' }))
  expect(queue.edit).toHaveBeenCalledWith(held, 'Original')
  expect(screen.getByRole('status').textContent).toBe('Original message resumed.')
  expect(screen.queryByText('Message updated.')).toBeNull()
})

it('locks other queue actions during editing and retains the draft when its row disappears', () => {
  const first: QueueItem = { id: '4', message: 'First', kind: 'supplement' }
  const second: QueueItem = { id: '5', message: 'Second', kind: 'supplement' }
  const { queue, update } = setup(first, false)
  update([first, second])
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit' })[0])
  const editor = screen.getByRole('textbox', { name: 'Edit message' })
  fireEvent.change(editor, { target: { value: 'Keep this draft' } })
  expect(screen.getAllByRole('button', { name: 'Edit' })[0]).toHaveProperty('disabled', true)
  expect(screen.getAllByRole('button', { name: 'Withdraw' })[1]).toHaveProperty('disabled', true)

  update([second])
  expect(screen.getByRole('textbox', { name: 'Edit message' })).toHaveProperty('value', 'Keep this draft')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
  expect(screen.getByRole('textbox', { name: 'Edit message' })).toHaveProperty('value', 'Second')
  expect(queue.edit).not.toHaveBeenCalled()
  expect(queue.withdraw).not.toHaveBeenCalled()
})
