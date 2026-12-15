import { describe, expect, it, vi } from 'vitest'
import type { DeviceBackend } from '../adapters/deviceTypes'
import { createAgentRunner } from './agent'
import { adoptedSkill, executedRoute, observeSkillStep, type SkillRunResult } from './skillLearning'
import { beginSkillRun, commitSkill, finishSkillRun, loadSkills, setSkillStatus } from './skillStore'

const app = 'com.android.settings'
const state = { app: 'Settings', packageName: app }
const node = { index: 0, clickable: true, enabled: true, packageName: app, text: 'Battery', className: 'Button',
  bounds: { left: 40, top: 120, right: 300, bottom: 220 } }
const recipe = { title: 'Battery usage', whenToUse: 'Battery usage', app, id: 'skill', createdAt: 1,
  steps: ['Tap “Battery”', 'Go back'] }
const back = { executionAction: { action: 'back' as const }, currentApp: 'Settings', executionResult: 'back', deviceState: state }
const tap = () => ({ executionAction: { action: 'tap' as const, x: 100, y: 150 }, currentApp: 'Settings',
  executionResult: 'input tap 100 150', deviceState: state })

function result(steps: SkillRunResult['steps']): SkillRunResult {
  return { status: 'done', steps, grounding: { ok: true, checkedValues: 1, violations: [] } }
}

describe('attribution of demonstrated skills', () => {
  it('identifies a resolved label through the real runner after the screen tree is stripped', async () => {
    const device: DeviceBackend = {
      connect: vi.fn(), disconnect: vi.fn(), getCurrentApp: vi.fn(), getDeviceState: async () => state,
      screenshot: async () => ({ dataUrl: 'data:image/png;base64,abc', screen: { width: 720, height: 1600 } }),
      getScreenTree: async () => ({ nodes: [node] }), execute: vi.fn(async action => action.action),
    }
    const outputs = ['{"action":"tap_ref","ref":"e1"}', '{"action":"back"}']
    const runner = createAgentRunner({ device, client: { completeAction: async () => outputs.shift()! } })
    const run = await runner.run({ task: recipe.title, maxSteps: 2, autoExecute: true,
      modelConfig: { baseUrl: 'https://example.invalid', apiKey: '', model: 'test' },
      onExecuted: (step, _, success) => success ? observeSkillStep(step) : undefined })
    expect(device.execute).toHaveBeenCalledTimes(2)
    expect(run.steps[0].screenTree).toBeUndefined()
    expect(run.steps[0].screenRefs).toBeUndefined()
    const actual = executedRoute(run).steps
    expect(JSON.stringify(actual)).not.toMatch(/Battery|e1/)
    expect(adoptedSkill([recipe], actual, true)).toBe(recipe)
    expect(adoptedSkill([{ ...recipe, steps: ['点击「Battery」', '返回'] }], actual, true)?.id).toBe(recipe.id)
    expect(adoptedSkill([{ ...recipe, app: 'org.other.app' }], actual, true)).toBeNull()
    expect(adoptedSkill([recipe, { ...recipe, id: 'other' }], actual, true)).toBeNull()
  })

  it('only promotes a complete verified run, including its source package and vertical list direction', async () => {
    const values = new Map<string, string>()
    const storage = { getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) } }
    const steps = [`打开 ${app}`, '向上滑动', '点击「Battery」', '回到主页']
    const start = 'com.example.launcher'
    commitSkill({ ...recipe, steps, app: start }, undefined, storage)
    setSkillStatus(loadSkills(storage)[0].id, 'trial', storage)
    const launch = { ...back, executionAction: { action: 'launch' as const, app: 'Settings', packageName: app },
      deviceState: { app: 'Launcher', packageName: start }, executionResult: 'launched' }
    const scroll = { ...back, executionAction: { action: 'swipe' as const, fromX: 100, toX: 100, fromY: 210, toY: 140 }, executionResult: 'swiped' }
    const button = tap()
    const home = { ...back, executionAction: { action: 'home' as const }, executionResult: 'home' }
    await observeSkillStep({ ...scroll, screenTree: { nodes: [{ ...node, className: 'RecyclerView' }] } })
    await observeSkillStep({ ...button, screenTree: { nodes: [node] } })
    const attempt = (verified: boolean, last: typeof back | typeof home) => {
      const run = beginSkillRun(recipe.title, 'run', storage)
      finishSkillRun(run, result([launch, scroll, button, last]), { threadId: 'test', verified, storage })
      return loadSkills(storage)[0]
    }
    expect(attempt(true, back)).toMatchObject({ status: 'trial', lastSuggestion: { adopted: false } })
    expect(attempt(false, home)).toMatchObject({ status: 'trial', recent: [] })
    expect(attempt(true, home)).toMatchObject({ status: 'enabled', recent: ['success'], lastSuggestion: { adopted: true } })
    const route = executedRoute(result([launch, scroll, button, home]))
    expect(adoptedSkill([{ ...recipe, app: start, steps: [steps[0], '向下滑动'] }], route.steps, true)).toBeNull()
  })

  it('never uses model explanations, ambiguous controls or repeated identical labels as proof', async () => {
    for (const nodes of [[], [node, { ...node, index: 1, bounds: { ...node.bounds, top: 350, bottom: 450 } }],
      [{ ...node, enabled: false }], [{ ...node, packageName: 'other.app' }], [{ ...node, text: 'Memory' }]]) {
      const button = tap()
      await observeSkillStep({ ...button, screenTree: { nodes } })
      const route = executedRoute(result([{ ...button, executionResult: 'Tapped Battery' }, back]))
      expect(adoptedSkill([recipe], route.steps, true)).toBeNull()
    }
    const button = tap()
    await observeSkillStep({ ...button, screenTree: { nodes: [node] } })
    const repeated = executedRoute(result([button, button]))
    expect(adoptedSkill([{ ...recipe, steps: ['Tap “Battery”', '点击「Battery」'] }], repeated.steps)).toBeNull()
  })
})
