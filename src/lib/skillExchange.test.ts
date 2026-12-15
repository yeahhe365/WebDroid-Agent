import { describe, expect, it, vi } from 'vitest'
import { exportSkill, previewSkill, SKILL_FILE_LIMIT, SKILL_HISTORY_LIMIT, skillText } from './skillExchange'
import { beginSkillRun, commitSkill, finishSkillRun, loadSkills, MAX_SKILLS, saveSkills, setSkillStatus } from './skillStore'
import type { DraftedSkill } from './skillDraft'

const fixture: DraftedSkill = {
  id: 'first', title: 'Setting', whenToUse: 'Adjust brightness', app: 'Settings', steps: ['Open Settings', 'Tap Display'],
  status: 'enabled', recent: ['success'], lastSuggestion: { at: 4, adopted: true }, createdAt: 10,
  source: { threadId: 'private-chat', runId: 'private-run' },
}
function createStorage() {
  const data = new Map<string, string>()
  return {
    getItem: vi.fn((key: string) => data.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { data.set(key, value) }),
  }
}

describe('portable skills', () => {
  it('imports short text or a plain Markdown list as a paused suggestion', () => {
    const storage = createStorage()
    const parsed = previewSkill('# Weather\r\n\r\n1. Launch Weather\n- Read forecast')!
    expect(parsed).toEqual({ title: 'Weather', whenToUse: 'Weather', steps: ['Launch Weather', 'Read forecast'] })
    expect(commitSkill(parsed, undefined, storage)).toBe('saved')
    const [skill] = loadSkills(storage)
    expect(skill.status).toBe('paused')
    expect(beginSkillRun('Weather', 'check', storage).suggested).toEqual([])
    setSkillStatus(skill.id, 'trial', storage)
    expect(beginSkillRun('Weather', 'trial', storage).suggested).toHaveLength(1)
  })

  it('round-trips recipe text without local metadata, old versions or contact details', () => {
    const file = exportSkill({ ...fixture, steps: ['Contact test@example.com', 'Call 138 0000 1234'] })!
    expect(file.data).toEqual({ title: 'Setting', app: 'Settings', whenToUse: 'Adjust brightness', steps: ['Contact [email]', 'Call [phone]'] })
    expect(previewSkill(JSON.stringify(file))).toEqual(file.data)
    expect(previewSkill(JSON.stringify({ ...file, data: { ...file.data, status: 'enabled' } }))).toBeNull()
    expect(previewSkill(JSON.stringify({ ...file, version: 2 }))).toBeNull()
    expect(exportSkill({ ...fixture, app: 'OTP 123456' })).toBeNull()
  })

  it.each(['# Missing steps', '{bad json\nMore text', 'App\n验证码 1234', 'App\n```js\nx\n```', 'App\n<script>x</script>', 'Use\n' + 'A'.repeat(161), 'A'.repeat(SKILL_FILE_LIMIT + 1)])('refuses malformed, oversize or private recipe %i', (input) => {
    expect(previewSkill(input)).toBeNull()
  })

  it('starts a new paused version on edit and can restore either version later', () => {
    const storage = createStorage()
    saveSkills([fixture], storage)
    expect(commitSkill({ ...fixture, steps: ['Open Bluetooth'] }, fixture, storage)).toBe('saved')
    const [edited] = loadSkills(storage)
    expect(edited).toMatchObject({ version: 2, status: 'paused', source: fixture.source })
    expect(edited.recent).toBeUndefined()
    expect(edited.lastSuggestion).toBeUndefined()
    expect(edited.history?.[0]).toMatchObject(skillText(fixture)!)
    expect(commitSkill(edited.history![0], edited, storage)).toBe('saved')
    const [restored] = loadSkills(storage)
    expect(restored.steps).toEqual(fixture.steps)
    expect(restored.history?.[0].steps).toEqual(edited.steps)
    expect(commitSkill({ ...fixture, title: 'Late edit' }, edited, storage)).toBe('changed')
    expect(loadSkills(storage)[0]).toEqual(restored)
  })

  it('keeps the latest five versions through status changes and new activity', () => {
    const storage = createStorage()
    saveSkills([fixture], storage)
    for (let i = 1; i <= 10; i++) commitSkill({ ...fixture, title: `Setting ${i}` }, loadSkills(storage)[0], storage)
    setSkillStatus('first', 'trial', storage)
    beginSkillRun('Setting', 'check', storage)
    const [updated] = loadSkills(storage)
    expect(updated.history).toHaveLength(SKILL_HISTORY_LIMIT)
    expect(updated.history?.map((item) => item.title)).toEqual(['Setting 9', 'Setting 8', 'Setting 7', 'Setting 6', 'Setting 5'])
  })

  it('does not evict imported skills when capacity is reached, even via automatic learning', () => {
    const storage = createStorage()
    for (let i = 0; i < MAX_SKILLS; i++) commitSkill({ ...fixture, title: `Name ${i}` }, undefined, storage)
    const original = loadSkills(storage)
    expect(commitSkill(fixture, undefined, storage)).toBe('full')
    expect(commitSkill({ ...fixture, title: 'NaMe 3' }, undefined, storage)).toBe('duplicate')
    const run = beginSkillRun('New operation', 'auto', storage)
    const result = finishSkillRun(run, {
      status: 'done', steps: [1, 2, 3].map((x) => ({ currentApp: 'Demo', executionAction: { action: 'tap', x, y: 1 }, executionResult: 'ok' })),
      grounding: { ok: true, checkedValues: 1, violations: [] },
    }, { storage, threadId: 'thread', verified: true })
    expect(result.drafted).toBeNull()
    expect(loadSkills(storage)).toEqual(original)
  })

  it('fails without changing stored content on read/write refusal or incomplete data', () => {
    const storage = createStorage()
    saveSkills([fixture], storage)
    storage.getItem.mockImplementationOnce(() => { throw new Error('read') })
    const change = () => commitSkill({ ...fixture, title: 'Changed' }, fixture, storage)
    expect(change()).toBe('error')
    storage.setItem.mockImplementationOnce(() => { throw new Error('quota') })
    expect(change()).toBe('error')
    expect(loadSkills(storage)[0]).toEqual(fixture)
    storage.getItem.mockReturnValueOnce(JSON.stringify([fixture, null]))
    expect(change()).toBe('error')
    expect(loadSkills(storage)[0]).toEqual(fixture)
    expect(commitSkill({ ...fixture, steps: ['PIN 7744'] }, fixture, storage)).toBe('invalid')
  })
})
