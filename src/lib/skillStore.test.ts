import { describe, expect, it } from 'vitest'
import {
  formatSkillsForPrompt,
  loadSkills,
  matchSkills,
  MAX_SKILLS,
  saveSkills,
  upsertSkill,
  beginSkillRun,
  deleteSkill,
  finishSkillRun,
  loadSkillPreferences,
  saveSkillPreferences,
  setSkillStatus,
} from './skillStore'
import type { DraftedSkill } from './skillDraft'
import { adoptedSkill, executedRoute, judgeSkillOutcome, type SkillRunResult } from './skillLearning'

function memoryStorage(initial?: string) {
  const store = new Map<string, string>()
  if (initial !== undefined) {
    store.set('webdroid-agent-skills', initial)
  }
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value)
    },
    raw: (key: string) => store.get(key),
  }
}

function skill(title: string, createdAt = 1): DraftedSkill {
  return {
    id: `skill-${title}`,
    title,
    whenToUse: title,
    steps: ['launch: 设置', 'tap: Wi-Fi'],
    createdAt,
  }
}

describe('skill store', () => {
  it('round-trips skills through storage', () => {
    const storage = memoryStorage()

    expect(saveSkills([skill('打开设置并进入 Wi-Fi')], storage)).toBe(true)
    expect(loadSkills(storage)).toHaveLength(1)
  })

  it('treats a broken or missing payload as empty', () => {
    expect(loadSkills(memoryStorage())).toEqual([])
    expect(loadSkills(memoryStorage('{not json'))).toEqual([])
    expect(loadSkills(memoryStorage('{"a":1}'))).toEqual([])
  })

  it('survives storage that refuses to read or write', () => {
    const hostile = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('quota')
      },
    }

    expect(loadSkills(hostile)).toEqual([])
    expect(saveSkills([skill('x')], hostile)).toBe(false)
  })

  it('replaces a skill with the same title instead of duplicating it', () => {
    const first = skill('打开设置并进入 Wi-Fi')
    const updated = { ...first, createdAt: 2, steps: ['launch: 设置'] }
    const result = upsertSkill([first], updated)

    expect(result).toHaveLength(1)
    expect(result[0].steps).toEqual(['launch: 设置'])
  })

  it('keeps the newest skills and drops the oldest beyond the cap', () => {
    let skills: DraftedSkill[] = []
    for (let index = 0; index < MAX_SKILLS + 5; index += 1) {
      skills = upsertSkill(skills, skill(`任务 ${index}`, index))
    }

    expect(skills).toHaveLength(MAX_SKILLS)
    expect(skills[0].title).toBe(`任务 ${MAX_SKILLS + 4}`)
  })

  it('matches a skill to a task that covers the same terms', () => {
    const skills = [skill('打开设置并进入 Wi-Fi'), skill('在小红书发一条笔记')]

    expect(matchSkills(skills, '打开设置进入 Wi-Fi 看看')).toEqual([skills[0]])
    expect(matchSkills(skills, '帮我订一张去上海的机票')).toEqual([])
  })

  it('returns nothing for an empty query', () => {
    expect(matchSkills([skill('打开设置')], '   ')).toEqual([])
  })

  it('ranks by coverage and respects the limit', () => {
    const exact = skill('打开设置并进入 Wi-Fi', 1)
    const partial = skill('打开设置', 2)

    const matched = matchSkills([partial, exact], '打开设置并进入 Wi-Fi', 1)

    expect(matched).toEqual([exact])
  })

  it('formats matched skills inside the untrusted wrapper', () => {
    const block = formatSkillsForPrompt([skill('打开设置并进入 Wi-Fi')])

    expect(block).toContain('<skills>')
    expect(block).toContain('<untrusted>')
    expect(block).toContain('1. launch: 设置')
    expect(formatSkillsForPrompt([])).toBeNull()
  })

  it('preserves trial status in the untrusted suggestions and filters paused routes', () => {
    const trial = { ...skill('打开设置并进入 Wi-Fi'), status: 'trial' as const }
    const paused = { ...skill('设置蓝牙连接'), status: 'paused' as const }
    expect(formatSkillsForPrompt([trial, paused])).toContain(trial.title)
    expect(formatSkillsForPrompt([trial, paused])).not.toContain(paused.title)
    expect(matchSkills([trial, paused], '打开设置并进入 Wi-Fi')).toEqual([trial])
    expect(matchSkills([paused], '设置蓝牙连接')).toEqual([])
  })

  it('loads new flags with independent defaults and preserves disabled preference', () => {
    const storage = memoryStorage()
    expect(loadSkillPreferences(storage)).toEqual({ learning: true, suggestions: true })
    expect(saveSkillPreferences({ learning: false, suggestions: true }, storage)).toBe(true)
    expect(loadSkillPreferences(storage)).toEqual({ learning: false, suggestions: true })
  })

  it('rejects a sensitive application name in existing storage and when saving', () => {
    const unsafe = { ...skill('Open Settings'), app: 'PIN code 123456' }
    const storage = memoryStorage(JSON.stringify([unsafe]))
    expect(loadSkills(storage)).toEqual([])
    saveSkills([unsafe], storage)
    expect(storage.raw('webdroid-agent-skills')).toBe('[]')
  })

  it('requires a distinct matching executed route to identify adoption', () => {
    const route = executedRoute(runResult(settingsSteps()))
    expect(route.complete).toBe(true)
    expect(adoptedSkill([settingsSkill], route.steps)).toEqual(settingsSkill)
    expect(adoptedSkill([settingsSkill], route.steps.slice(1))).toBeNull()
    expect(adoptedSkill([{ ...settingsSkill, app: 'Photos' }], route.steps)).toBeNull()
    const sharedPrefix = { ...settingsSkill, id: 'other', steps: [...settingsSkill.steps, 'home', 'back'] }
    expect(adoptedSkill([settingsSkill, sharedPrefix], route.steps.slice(0, 2))).toBeNull()
    expect(adoptedSkill([settingsSkill, { ...settingsSkill, id: 'other' }], route.steps)).toBeNull()
  })

  it('retains only the resolved tap when an element reference was executed', () => {
    const ref = observed({ action: 'tap_ref', ref: 'e9' }, 'tap_ref e9 resolved against the current screen to (30, 40).')
    const route = executedRoute(runResult([
      ...settingsSteps().slice(0, 1),
      { ...ref, deviceCommands: [['input', 'tap', '10', '20']] },
      ref,
    ]))
    expect(route.complete).toBe(true)
    expect(adoptedSkill([settingsSkill], route.steps)).toEqual(settingsSkill)
    expect(JSON.stringify(route)).not.toContain('e9')
  })

  it('does not splice an unexecuted proposal or typed text into a route', () => {
    const [launch, first, second] = settingsSteps()
    for (const gap of [
      { ...first, executionResult: undefined },
      observed({ action: 'input_text', text: 'private note' }, 'input text private note'),
    ]) {
      const route = executedRoute(runResult([launch, gap, first, second]))
      expect(route.complete).toBe(false)
      expect(adoptedSkill([settingsSkill], route.steps)).toBeNull()
      expect(JSON.stringify(route)).not.toContain('private note')
    }
  })

  it('ignores inconclusive outcomes and counts failures with evidence', () => {
    expect(judgeSkillOutcome(runResult([]), false)).toBeNull()
    expect(judgeSkillOutcome(runResult([], 'stopped'), false)).toBeNull()
    expect(judgeSkillOutcome(runResult([], 'awaiting_takeover'), false)).toBeNull()
    expect(judgeSkillOutcome(runResult([], 'done', { verified: false, reason: 'limit' }), false)).toBeNull()
    expect(judgeSkillOutcome(runResult([], 'done', { verified: false }), true)).toBeNull()
    expect(judgeSkillOutcome(runResult([], 'done', { verified: false, reason: 'unmatched' }), true)).toBe('failure')
    expect(judgeSkillOutcome(runResult([], 'awaiting_review', { verified: false, reason: 'misaligned' }), false)).toBe('failure')
    expect(judgeSkillOutcome(runResult([], 'loop_guard'), false)).toBe('failure')
    expect(judgeSkillOutcome(runResult([], 'awaiting_review', { verified: false, reason: 'no_effect' }), false)).toBe('failure')
    expect(judgeSkillOutcome(runResult(settingsSteps()), true)).toBe('success')
  })

  it('creates a trial and promotes it once after a later verified use without replacing the source', () => {
    const storage = memoryStorage()
    const options = { threadId: 'thread-1', verified: true, storage }
    const run = beginSkillRun(settingsSkill.title, 'tracking-run', storage)
    const result = runResult(settingsSteps('device-run-9'))
    const completion = finishSkillRun(run, result, options)
    expect(completion.drafted?.status).toBe('trial')
    expect(completion.drafted?.source).toEqual({ threadId: 'thread-1', runId: 'device-run-9' })
    expect(loadSkills(storage)).toEqual([completion.drafted])

    const second = beginSkillRun(settingsSkill.title, 'second', storage)
    expect(finishSkillRun(second, runResult(settingsSteps()), options).drafted).toBeNull()
    finishSkillRun(second, runResult(settingsSteps()), options)
    expect(loadSkills(storage)).toMatchObject([{
      status: 'enabled', recent: ['success'], source: completion.drafted?.source,
      lastSuggestion: { adopted: true, runId: 'second' },
    }])
  })

  it('keeps a trial when the successful run diverged from the proposed steps', () => {
    const storage = memoryStorage()
    saveSkills([settingsSkill], storage)
    const run = beginSkillRun(settingsSkill.title, 'alternative', storage)
    const result = runResult([...settingsSteps().slice(0, 2), observed({ action: 'back' }, 'back')])
    finishSkillRun(run, result, { threadId: 'thread', verified: true, storage })
    const [original] = loadSkills(storage)
    expect(original).toMatchObject({ status: 'trial', steps: settingsSkill.steps, lastSuggestion: { adopted: false } })
    expect(original.recent).toBeUndefined()
  })

  it('keeps suggestions available without writing while learning is disabled', () => {
    const storage = memoryStorage()
    saveSkills([settingsSkill], storage)
    saveSkillPreferences({ learning: false, suggestions: true }, storage)
    const before = loadSkills(storage)
    const run = beginSkillRun(settingsSkill.title, 'disabled', storage)
    expect(run.suggested).toHaveLength(1)
    saveSkillPreferences({ learning: true, suggestions: true }, storage)
    const result = runResult(settingsSteps())
    finishSkillRun(run, result, { threadId: 'thread', verified: true, storage })
    expect(loadSkills(storage)).toEqual(before)

    const next = beginSkillRun(settingsSkill.title, 'now-disabled', storage)
    saveSkillPreferences({ learning: false, suggestions: true }, storage)
    finishSkillRun(next, result, { threadId: 'thread', verified: true, storage })
    expect(loadSkills(storage)[0].recent).toBeUndefined()
  })

  it('avoids scoring or drafting if the answer or route cannot be verified', () => {
    const storage = memoryStorage()
    const noEffect = runResult([
      ...settingsSteps(),
      { ...observed({ action: 'done' }), actionEffect: { kind: 'no_effect' } },
    ], 'done', { verified: true })
    const result = runResult(settingsSteps())
    for (const attempt of [
      noEffect,
      { ...result, grounding: { ok: true, violations: [], checkedValues: 0 } },
      { ...result, grounding: { ok: false, violations: [], checkedValues: 1 } },
      { ...result, review: { verified: false } },
    ]) {
      const run = beginSkillRun(settingsSkill.title, 'unverified', storage)
      const completion = finishSkillRun(run, attempt, { threadId: 'thread', verified: true, storage })
      expect(completion.drafted).toBeNull()
      expect(loadSkills(storage)).toEqual([])
    }
  })

  it('leaves scores unchanged for an unused suggestion and a device failure after adoption', () => {
    const storage = memoryStorage()
    saveSkills([{ ...settingsSkill, status: 'enabled', recent: ['success', 'failure'] }], storage)
    const options = { threadId: 'thread', storage }
    const unused = beginSkillRun(settingsSkill.title, 'unused', storage)
    finishSkillRun(unused, runResult(settingsSteps().slice(1), 'loop_guard'), options)
    expect(loadSkills(storage)[0].lastSuggestion?.adopted).toBe(false)
    const disconnected = beginSkillRun(settingsSkill.title, 'offline', storage)
    const interrupted = runResult([
      ...settingsSteps(),
      { ...observed({ action: 'back' }, 'disconnected'), failureClass: 'device_io' },
    ], 'awaiting_review', { verified: false, reason: 'incomplete' })
    finishSkillRun(disconnected, interrupted, options)
    expect(loadSkills(storage)[0]).toMatchObject({
      status: 'enabled', recent: ['success', 'failure'], lastSuggestion: { adopted: true, runId: 'offline' },
    })
  })

  it('auto-pauses after two failures in three scored attempts and allows a clean trial reset', () => {
    const storage = memoryStorage()
    saveSkills([settingsSkill], storage)
    const failure = runResult([
      ...settingsSteps().slice(0, 2),
      observed({ action: 'tap', x: 30, y: 40 }), // blocked by the loop guard before execution
    ], 'loop_guard')
    const success = runResult(settingsSteps())
    for (let i = 0; i < 3; i++) {
      const run = beginSkillRun(settingsSkill.title, `score-${i}`, storage)
      finishSkillRun(run, i === 1 ? success : failure, { threadId: 'thread', verified: i === 1, storage })
    }
    const paused = loadSkills(storage)[0]
    expect(paused).toMatchObject({ status: 'paused', autoPaused: true, recent: ['failure', 'success', 'failure'] })
    const later = beginSkillRun(settingsSkill.title, 'after-pause', storage)
    expect(formatSkillsForPrompt(later.suggested)).toBeNull()
    finishSkillRun(later, success, { threadId: 'thread', verified: true, storage })
    expect(loadSkills(storage)).toEqual([paused])
    expect(setSkillStatus(paused.id, 'trial', storage)).toBe(true)
    expect(loadSkills(storage)[0]).toMatchObject({ status: 'trial', recent: [] })
    expect(setSkillStatus(paused.id, 'enabled', storage)).toBe(true)
    expect(deleteSkill(paused, storage)).toBe(true)
    expect(loadSkills(storage)).toEqual([])
  })

  it('respects deletion while a suggestion is in flight', () => {
    const storage = memoryStorage()
    saveSkills([settingsSkill], storage)
    const run = beginSkillRun(settingsSkill.title, 'deleted', storage)
    deleteSkill(settingsSkill, storage)
    finishSkillRun(run, runResult(settingsSteps()), { threadId: 'thread', verified: true, storage })
    expect(loadSkills(storage)).toEqual([])
  })

  it('reports no draft when storage refuses the write', () => {
    const storage = { ...memoryStorage(), setItem: () => { throw new Error('quota') } }
    const run = beginSkillRun(settingsSkill.title, 'quota', storage)
    expect(finishSkillRun(run, runResult(settingsSteps()), { threadId: 'thread', verified: true, storage }).drafted).toBeNull()
  })
})

const settingsSkill: DraftedSkill = {
  ...skill('Open Settings and read WiFi'),
  steps: ['launch: com.android.settings', 'tap: (10, 20)', 'tap: (30, 40)'],
  app: 'Settings',
  status: 'trial',
}

function settingsSteps(runId?: string) {
  return [
    observed({ action: 'launch', app: 'Settings', packageName: 'com.android.settings' }, 'shell monkey -p com.android.settings', runId),
    observed({ action: 'tap', x: 10, y: 20 }, 'input tap 10 20', runId),
    observed({ action: 'tap', x: 30, y: 40 }, 'input tap 30 40', runId),
  ]
}

type ObservedStep = SkillRunResult['steps'][number]

function observed(executionAction: ObservedStep['executionAction'], executionResult?: string, runId?: string): ObservedStep {
  return {
    executionAction,
    executionResult,
    currentApp: 'Settings',
    runId,
  }
}

function runResult(
  steps: SkillRunResult['steps'],
  status: SkillRunResult['status'] = 'done',
  review?: SkillRunResult['review'],
): SkillRunResult {
  return {
    status,
    steps,
    grounding: { ok: true, violations: [], checkedValues: 1 },
    ...(review ? { review } : {}),
  }
}
