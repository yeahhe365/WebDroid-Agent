// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DraftedSkill } from '../lib/skillDraft'
import { commitSkill, loadSkillPreferences, loadSkills, saveSkillPreferences, saveSkills } from '../lib/skillStore'
import { SkillManager } from './SkillManager'

const values = new Map<string, string>()
const storage = {
  getItem: vi.fn((key: string) => values.get(key) ?? null),
  setItem: vi.fn((key: string, value: string) => { values.set(key, value) }),
  clear: vi.fn(() => values.clear()),
}
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })

const fixture: DraftedSkill = {
  id: 's1',
  title: '打开无线网络设置',
  app: 'Settings',
  whenToUse: '打开无线网络设置',
  steps: ['launch: 设置', 'tap: 网络', 'tap: Wi-Fi'],
  createdAt: 1_700_000_000_000,
  source: { threadId: 'chat-1', runId: 'first-run' },
  lastSuggestion: { at: 1_710_000_000_000, adopted: true, runId: 'latest-run' },
  recent: ['failure', 'success', 'failure'],
  status: 'paused',
  autoPaused: true,
}

beforeEach(() => {
  values.clear()
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('SkillManager', () => {
  it('exposes skill rules on demand and opens the file picker without changing preferences', () => {
    render(<SkillManager locale="zh-CN" />)
    const summary = screen.getByText('技能如何启用和暂停？')
    const rules = summary.closest('details')!
    expect(rules.open).toBe(false)
    fireEvent.click(summary)
    expect(rules.open).toBe(true)
    expect(rules.textContent).toContain('最近三次')
    fireEvent.click(screen.getByRole('button', { name: '导入技能' }))
    const picker = vi.spyOn(screen.getByLabelText('选择文件'), 'click')
    fireEvent.click(screen.getByRole('button', { name: '选择文件' }))
    expect(picker).toHaveBeenCalledOnce()
    expect(loadSkills()).toEqual([])
    expect(storage.setItem).not.toHaveBeenCalled()
  })

  it('keeps learning and suggestions independent, including while no skills exist', () => {
    render(<SkillManager locale="en-US" />)
    const learning = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Automatic learning' })
    const suggestions = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Skill suggestions' })
    expect(learning.checked).toBe(true)
    expect(suggestions.checked).toBe(true)
    fireEvent.click(learning)
    expect(loadSkillPreferences()).toEqual({ learning: false, suggestions: true })
    expect(learning.checked).toBe(false)
    expect(screen.getByText(/Turn on automatic learning/)).toBeTruthy()
    fireEvent.click(suggestions)
    expect(loadSkillPreferences()).toEqual({ learning: false, suggestions: false })
    act(() => { saveSkillPreferences({ learning: true, suggestions: false }) })
    expect(learning.checked).toBe(true)
    expect(suggestions.checked).toBe(false)
  })

  it('shows the original run, most recent adoption and ordered outcomes', () => {
    saveSkills([fixture])
    render(<SkillManager locale="zh-CN" />)
    expect(screen.getByText('自动暂停')).toBeTruthy()
    fireEvent.click(screen.getByText(fixture.title))
    expect(screen.getByText(/会话 chat-1 · 运行 first-run/)).toBeTruthy()
    expect(screen.getByText(/已采用.*latest-run/)).toBeTruthy()
    const results = screen.getByText('近期效果（从新到旧）').nextElementSibling!
    expect(Array.from(results.children).map((node) => node.textContent)).toEqual(['失败', '成功', '失败'])
    expect(screen.getAllByRole('listitem').map((node) => node.textContent)).toEqual(fixture.steps)
    act(() => {
      saveSkills([{ ...fixture, lastSuggestion: { at: 1_720_000_000_000, adopted: false } }])
    })
    expect(screen.getByText(/未采用 ·/)).toBeTruthy()
  })

  it('resumes a paused skill as a trial and supports manual activation and pause', () => {
    saveSkills([fixture])
    render(<SkillManager locale="zh-CN" />)
    fireEvent.click(screen.getByText(fixture.title))
    fireEvent.click(screen.getByRole('button', { name: '恢复试用' }))
    expect(screen.getByText('试用中')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '启用' }))
    expect(screen.getByText('已启用')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '暂停' }))
    expect(screen.getByText('已暂停')).toBeTruthy()
    expect(loadSkills()[0].status).toBe('paused')
  })

  it('requires confirmation to delete a skill and leaves other skills in place', () => {
    saveSkills([fixture, { ...fixture, id: 's2', title: 'Other' }])
    render(<SkillManager locale="en-US" />)
    const row = screen.getByText(fixture.title)
    fireEvent.click(row)
    const remove = within(row.closest('details')!).getByRole('button', { name: 'Delete' })
    fireEvent.click(remove)
    expect(screen.getByRole('dialog', { name: 'Delete skill?' }).textContent).toContain(fixture.title)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(loadSkills()).toHaveLength(2)
    fireEvent.click(remove)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
    expect(loadSkills().map((skill) => skill.id)).toEqual(['s2'])
    expect(screen.queryByText(fixture.title)).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('refuses stale deletion after another tab saves new steps under the same name', () => {
    saveSkills([fixture])
    render(<SkillManager locale="en-US" />)
    fireEvent.click(screen.getByText(fixture.title))
    const remove = screen.getByRole('button', { name: 'Delete' })
    const confirm = () => fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }))
    fireEvent.click(remove)
    act(() => { commitSkill({ ...fixture, steps: ['Read network'] }, fixture) })
    confirm()
    expect(screen.getByRole('alert').textContent).toContain('changed')
    expect(loadSkills()[0]).toMatchObject({ version: 2, history: [{ steps: fixture.steps }] })
    fireEvent.click(remove)
    confirm()
    expect(loadSkills()).toEqual([])
  })

  it('previews imported text and requires explicit acceptance before adding a paused skill', () => {
    render(<SkillManager locale="zh-CN" />)
    fireEvent.click(screen.getByRole('button', { name: '导入技能' }))
    const paste = screen.getByLabelText('粘贴技能')
    fireEvent.change(paste, { target: { value: '查看快递\n验证码 1234' } })
    fireEvent.click(screen.getByRole('button', { name: '预览技能' }))
    expect(screen.getByRole('alert')).toBeTruthy()
    fireEvent.change(paste, { target: { value: '查看快递\n打开快递应用\n搜索包裹' } })
    fireEvent.click(screen.getByRole('button', { name: '预览技能' }))
    expect(screen.getByLabelText('技能名称')).toHaveProperty('value', '查看快递')
    expect(loadSkills()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: '收下技能' }))
    expect(loadSkills()[0]).toMatchObject({ title: '查看快递', status: 'paused' })
  })

  it('edits, restores and copies only the current recipe', async () => {
    saveSkills([fixture])
    render(<SkillManager locale="en-US" />)
    fireEvent.click(screen.getByText(fixture.title))
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Skill name'), { target: { value: 'Changed' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    expect(loadSkills()[0].title).toBe('Changed')
    fireEvent.click(screen.getByRole('button', { name: 'Version history' }))
    fireEvent.click(screen.getByText(/^v1 ·/))
    fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }))
    expect(loadSkills()[0].title).toBe(fixture.title)
    fireEvent.click(screen.getByRole('button', { name: 'Share' }))
    const writeText = vi.fn()
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Copy skill' }))
      expect(await screen.findByRole('status')).toHaveProperty('textContent', 'Copied')
      expect(writeText).toHaveBeenCalledOnce()
      const json = writeText.mock.calls[0][0]
      expect(json).not.toMatch(/Changed|chat-1|latest-run|lastSuggestion|history/)
      expect(JSON.parse(json).data.title).toBe(fixture.title)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('does not report an unsaved change as successful', () => {
    saveSkills([fixture])
    render(<SkillManager locale="en-US" />)
    fireEvent.click(screen.getByText(fixture.title))
    const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Resume trial' }))
    expect(screen.getByRole('alert').textContent).toContain('could not be saved')
    expect(screen.getByText('Auto-paused')).toBeTruthy()
    blocked.mockRestore()
    fireEvent.click(screen.getByRole('button', { name: 'Resume trial' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('Trial')).toBeTruthy()
  })
})
