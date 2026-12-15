// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgentThread, recordThreadAssistantMessage } from '../lib/agentThread'
import { changeResult, compareResultLines, readResults, RESULT_LIST_KEY } from '../lib/resultLists'
import { ResultsPanel } from './ResultsPanel'

beforeEach(() => {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  })
})

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })
const text = { title: 'Stock', body: 'A\nB' }

describe('Results panel', () => {
  it('saves a selected reply, compares versions, and places an older revision into a draft only on request', async () => {
    const thread = createAgentThread('Inventory')
    const source = recordThreadAssistantMessage(thread, text.body)
    recordThreadAssistantMessage(thread, 'Another reply')
    const onDraft = vi.fn()
    render(<ResultsPanel zh={false} thread={thread} onDraft={onDraft} />)
    fill('Chat reply', source.id)
    click('New list from reply')
    fill('Title', text.title)
    click('Save list')
    await screen.findByText('Stock', { selector: 'strong' })
    click('Edit')
    fill('List content', 'A\nC')
    click('Save version')
    expect(await screen.findByText('+ C')).toBeTruthy()
    expect(screen.getByText('− B')).toBeTruthy()
    fill('Version history', '1')
    fill('Next step (optional)', 'Check again')
    expect(onDraft).not.toHaveBeenCalled()
    click('Add to draft')
    expect(onDraft).toHaveBeenCalledWith('Stock\nA\nB\n\nCheck again')
    click('Delete list')
    click('Cancel')
    expect(readResults()?.[0].versions).toHaveLength(2)
    click('Delete list')
    click('Confirm deletion')
    await screen.findByText('New list from reply')
    expect(readResults()).toEqual([])
  })

  it('keeps the chosen reply while switching the destination list', async () => {
    await changeResult(undefined, text)
    const target = readResults()![0]
    await changeResult(undefined, { ...text, title: 'Second' })
    const thread = createAgentThread('Inventory')
    const source = recordThreadAssistantMessage(thread, 'Selected reply')
    recordThreadAssistantMessage(thread, 'Latest reply')
    render(<ResultsPanel zh={false} thread={thread} onDraft={vi.fn()} />)
    fill('Chat reply', source.id)
    fill('Saved lists', target.id)
    click('Update selected list')
    expect(screen.getByLabelText('Title')).toHaveProperty('value', text.title)
    expect(screen.getByLabelText('List content')).toHaveProperty('value', source.content)
  })

  it('keeps same-titled lists distinguishable in the saved-list picker', async () => {
    await changeResult(undefined, text)
    await changeResult(undefined, text)
    render(<ResultsPanel zh={false} thread={createAgentThread('')} onDraft={vi.fn()} />)
    const options = screen.getByLabelText('Saved lists').querySelectorAll('option')
    expect([...options].map(option => option.textContent)).toEqual(['1 · Stock', '2 · Stock'])
  })

  it('keeps the visible list and instruction when a different tab changes the ordering', async () => {
    await changeResult(undefined, text)
    const target = readResults()![0]
    const onDraft = vi.fn()
    render(<ResultsPanel zh={false} thread={createAgentThread('')} onDraft={onDraft} />)
    fill('Next step (optional)', 'Check again')
    await changeResult(undefined, { ...text, title: 'Second' })
    fireEvent(window, new StorageEvent('storage', { key: RESULT_LIST_KEY }))
    expect(screen.getByLabelText('Saved lists')).toHaveProperty('value', target.id)
    click('Add to draft')
    expect(onDraft).toHaveBeenCalledWith('Stock\nA\nB\n\nCheck again')
    await changeResult(target)
    fireEvent(window, new StorageEvent('storage', { key: RESULT_LIST_KEY }))
    expect(screen.getByText('Second', { selector: 'strong' })).toBeTruthy()
    expect(screen.getByLabelText('Next step (optional)')).toHaveProperty('value', '')
  })

  it('blocks recognizable sensitive values in both reply and manual entry', async () => {
    const thread = createAgentThread('Test')
    recordThreadAssistantMessage(thread, '验证码 123456')
    render(<ResultsPanel zh thread={thread} onDraft={vi.fn()} />)
    expect(document.body.textContent).not.toContain('123456')
    expect(screen.queryByText('存为新清单')).toBeNull()
    click('新建清单')
    fill('标题', '测试')
    fill('清单内容', '验证码 123456')
    click('保存清单')
    expect((await screen.findByRole('alert')).textContent).toContain('敏感信息')
    expect(readResults()).toEqual([])
  })

  it('preserves edits after a quota failure to allow retry', async () => {
    render(<ResultsPanel zh thread={createAgentThread('')} onDraft={vi.fn()} />)
    click('新建清单')
    fill('标题', '库存')
    fill('清单内容', text.body)
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('Quota') })
    click('保存清单')
    await screen.findByRole('alert')
    expect(screen.getByLabelText('清单内容')).toHaveProperty('value', text.body)
    click('保存清单')
    await screen.findByText('库存', { selector: 'strong' })
    expect(readResults()?.[0].versions[0].body).toBe(text.body)
  })

  it('rejects updates and deletes based on stale revisions, including a deleted base', async () => {
    await changeResult(undefined, text)
    const original = readResults()![0]
    await changeResult(original, { ...text, body: 'changed' })
    expect(await changeResult(original, text)).toBe('stale')
    expect(await changeResult(original)).toBe('stale')
    expect(readResults()![0].versions[0].body).toBe('changed')
    await changeResult(readResults()![0])
    expect(await changeResult(original, text)).toBe('stale')
    expect(readResults()).toEqual([])
  })

  it('keeps 10 versions and a monotonically increasing version number', async () => {
    for (let i = 1; i <= 11; i++) await changeResult(readResults()?.[0], { ...text, body: `${i}` })
    const revisions = readResults()![0].versions
    expect(revisions).toHaveLength(10)
    expect(revisions[0].version).toBe(11)
    expect(revisions.at(-1)?.body).toBe('2')
  })

  it('skips unchanged saves without losing older versions or selecting a different list', async () => {
    for (let i = 1; i <= 10; i++) await changeResult(readResults()?.[0], { ...text, body: `${i}` })
    await changeResult(undefined, text)
    const lists = readResults()!
    const target = lists[1]
    const write = vi.spyOn(localStorage, 'setItem')
    expect(await changeResult(target, { title: ' Stock ', body: '10\n' })).toEqual({ lists, id: target.id })
    expect(write).not.toHaveBeenCalled()
    expect(readResults()).toEqual(lists)
    await changeResult(target, { title: 'Renamed', body: '10' })
    expect(readResults()![0].versions[0].version).toBe(11)
    expect(await changeResult(target, { title: 'Renamed', body: '10' })).toBe('stale')
  })

  it('reports a pure reorder with duplicates and ignores whitespace-only changes', async () => {
    for (const body of ['A\nB\nA', 'B\nA\nA', 'B\n  A\n\nA']) {
      await changeResult(readResults()?.[0], { ...text, body })
    }
    const { rerender } = render(<ResultsPanel zh thread={createAgentThread('')} onDraft={vi.fn()} />)
    expect(screen.queryByText(/行顺序已更改/)).toBeNull()
    expect(screen.queryByText(/\+0 −0/)).toBeNull()
    fill('版本历史', '1')
    expect(screen.getByText(/行顺序已更改/)).toBeTruthy()
    expect(screen.getByText('v1 · Stock A B A')).toBeTruthy()
    expect(screen.queryByText(/\+0 −0/)).toBeNull()
    rerender(<ResultsPanel zh={false} thread={createAgentThread('')} onDraft={vi.fn()} />)
    expect(screen.getByText(/Line order changed/)).toBeTruthy()
  })

  it('does not overwrite unreadable data', async () => {
    localStorage.setItem(RESULT_LIST_KEY, '[{}]')
    expect(await changeResult(undefined, text)).toBe('storage')
    expect(localStorage.getItem(RESULT_LIST_KEY)).toBe('[{}]')
  })

  it('compares non-empty lines including duplicates without treating whitespace as an edit', () => {
    expect(compareResultLines('A\n \nB\r\n  B  \nnew', 'B\nA')).toEqual({
      added: ['B', 'new'], removed: [], reordered: false,
    })
  })
})
