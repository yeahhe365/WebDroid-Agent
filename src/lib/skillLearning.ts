import type { AgentRunResult, AgentStep } from './agent'
import type { ActionEffect } from './actionEffect'
import type { DraftedSkill, SkillDraftStep, SkillOutcome } from './skillDraft'
import type { RouteStep } from './routes'

type Target = RouteStep['target']

export function describeRouteStep({ target }: Pick<RouteStep, 'target'>, zh: boolean) {
  switch (target.kind) {
    case 'tap': return zh ? `点击「${target.label}」` : `Tap “${target.label}”`
    case 'launch': return zh ? `打开 ${target.app}` : `Open ${target.app}`
    case 'home': return zh ? '回到主页' : 'Go home'
    case 'back': return zh ? '返回' : 'Go back'
    case 'scroll': return target.up ? zh ? '向上滑动' : 'Swipe up' : zh ? '向下滑动' : 'Swipe down'
  }
}

// Run results retain the action object, but deliberately drop the screen tree.
// Keep only navigation evidence in memory, outside serialized steps and drafts.
const observations = new WeakMap<AgentStep['executionAction'], Target>()
const demonstrated = new WeakMap<SkillDraftStep, { source: string; target: Target }>()

export async function observeSkillStep(step: Pick<AgentStep, 'executionAction' | 'deviceState' | 'screenTree' | 'screenRefs'>) {
  const { executionAction: action, deviceState: state, screenTree, screenRefs } = step
  const source = state.packageName
  if (!source || !screenTree || !['tap', 'tap_ref', 'swipe'].includes(action.action)) return
  if (screenTree.nodes.some(node => node.clickable && node.packageName !== source)) return
  const nodes = screenTree.nodes.filter(node => node.packageName === source && node.bounds)
  let resolved = action
  if (action.action === 'tap_ref') {
    const b = nodes.find(node => screenRefs?.get(node.index) === action.ref)?.bounds
    if (!b) return
    resolved = { ...action, action: 'tap', x: Math.floor((b.left + b.right) / 2), y: Math.floor((b.top + b.bottom) / 2) }
  }
  try {
    const { recordTarget } = await import('./routeReplay')
    const target = await recordTarget({ nodes, source, state, signature: '' }, resolved)
    if (target) observations.set(action, target)
  } catch { /* Optional attribution must never interrupt an executed task. */ }
}

// Keep transient UI data, model replies, and unexecuted previews out of learning.
type ObservedStep = Pick<AgentStep,
  'executionAction' | 'executionResult' | 'currentApp' | 'runId' | 'failureClass' |
  'reviewKind' | 'safetyDecision' | 'limitNotice' | 'deviceCommands'
> & { actionEffect?: Pick<ActionEffect, 'kind'>; deviceState?: AgentStep['deviceState'] }

export type SkillRunResult = Pick<AgentRunResult, 'status' | 'reviewKind' | 'grounding'> & {
  steps: readonly ObservedStep[]
  review?: Pick<NonNullable<AgentRunResult['review']>, 'verified' | 'reason'>
}

// Use targets from commands that actually ran. Never persist typed text, clipboard
// contents, URLs, compound commands or a transient element reference in a recipe.
function describeTarget(step: ObservedStep): SkillDraftStep | null {
  const action = step.executionAction
  const app = step.currentApp
  switch (action.action) {
    case 'launch':
      return { action: 'launch', summary: action.packageName ?? action.app, app: action.app }
    case 'tap_ref': {
      const tap = step.deviceCommands?.find(([tool, command]) => tool === 'input' && command === 'tap')
      const target = tap && /^\d+$/.test(tap[2]) && /^\d+$/.test(tap[3])
        ? `(${tap[2]}, ${tap[3]})`
        : step.executionResult?.match(/resolved(?: against the current screen)? to (\(\d+, \d+\))/)?.[1]
      return target ? { action: 'tap', summary: target, app } : null
    }
    case 'tap':
    case 'double_tap':
    case 'long_press':
      return { action: action.action, summary: `(${action.x}, ${action.y})`, app }
    case 'swipe':
      return {
        action: 'swipe',
        summary: `(${action.fromX}, ${action.fromY}) → (${action.toX}, ${action.toY})`,
        app,
      }
    case 'key':
      return { action: 'key', summary: action.key, app }
    case 'home':
    case 'back':
      return { action: action.action, app }
    default:
      return null
  }
}

export function executedRoute(result: SkillRunResult) {
  const steps: SkillDraftStep[] = []
  let complete = true
  for (const step of result.steps) {
    if (['done', 'note', 'view_screenshot', 'wait'].includes(step.executionAction.action)) continue
    if (!step.executionResult?.trim() || step.failureClass || step.reviewKind ||
      step.safetyDecision === 'block' || step.safetyDecision === 'take_over') {
      complete = false
      break
    }
    const target = describeTarget(step)
    // Keep the executed prefix for interrupted routes. Skipping an unknown
    // action would splice unrelated targets into a false match.
    if (!target) {
      complete = false
      break
    }
    const action = step.executionAction
    const source = step.deviceState?.packageName
    const evidence: Target | undefined = action.action === 'launch' && action.packageName
      ? { kind: 'launch', app: action.packageName }
      : action.action === 'back' || action.action === 'home' ? { kind: action.action } : observations.get(action)
    if (source && evidence) demonstrated.set(target, { source, target: evidence })
    steps.push(target)
  }
  return { steps, complete }
}

function targetKey(value: string) {
  return value.toLowerCase().trim().replace(/\s+/g, '')
}

/** A suggestion earns credit only for an unambiguous sequence of executed targets.
 * Common prefixes shared by multiple suggestions cannot identify which was used.
 */
export function adoptedSkill(skills: readonly DraftedSkill[], route: readonly SkillDraftStep[], requireFullRoute = false) {
  const targets = route.map((step) => {
    const evidence = demonstrated.get(step)
    return {
      key: canonicalTarget(step.action, step.summary), source: evidence?.source,
      zh: evidence && describeRouteStep(evidence, true), en: evidence && describeRouteStep(evidence, false),
    }
  })
  let best: DraftedSkill | null = null
  let bestLength = 0
  for (const skill of skills) {
    if (skill.status === 'paused') continue
    const recipe = skill.steps.map((step) => {
      const delimiter = step.indexOf(':')
      return delimiter < 0
        ? targetKey(step)
        : canonicalTarget(step.slice(0, delimiter).trim(), step.slice(delimiter + 1).trim())
    })
    let evidence: string[] = []
    for (let start = 0; start < targets.length; start++) {
      const app = route[start].app
      const first = targets[start]
      const demo = first.zh === skill.steps[0] || first.en === skill.steps[0]
      if (demo ? !skill.app || first.source !== skill.app : app && skill.app && targetKey(app) !== targetKey(skill.app)) continue
      const matched: string[] = []
      for (let i = 0; i < recipe.length && start + i < targets.length; i++) {
        const target = targets[start + i]
        if (demo) {
          if (skill.steps[i] !== target.zh && skill.steps[i] !== target.en) break
          matched.push(`${route[start + i].action}:${target.en}`)
        } else if (target.key === recipe[i]) matched.push(target.key)
        else break
      }
      if (matched.length > evidence.length) evidence = matched
    }
    const length = evidence.length
    if (length === bestLength) best = null
    if (length > bestLength) {
      bestLength = length
      best = length >= 2 && length >= recipe.length / 2 && new Set(evidence).size >= 2 &&
        evidence.some((item) => /^(tap|long_press|double_tap|swipe|launch):./.test(item)) ? skill : null
    }
  }
  return requireFullRoute && bestLength !== best?.steps.length ? null : best
}

function canonicalTarget(action: string, summary?: string) {
  const name = targetKey(action)
  const detail = targetKey(summary ?? '')
  if (name === 'launch') {
    const packageName = summary?.match(/\b[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+/i)?.[0]
    return `launch:${packageName?.toLowerCase() ?? detail}`
  }
  if (['tap', 'double_tap', 'long_press'].includes(name)) {
    const point = summary?.match(/\(?\s*(-?\d+)\s*,\s*(-?\d+)\s*\)?/) ??
      summary?.match(/(?:input\s+)?tap\s+(-?\d+)\s+(-?\d+)/i)
    return point ? `${name}:${point[1]},${point[2]}` : name
  }
  if (name === 'swipe') {
    const points = summary?.match(/(-?\d+)\s*,\s*(-?\d+).*?(?:→|->).*?(-?\d+)\s*,\s*(-?\d+)/)
    return points ? `swipe:${points[1]},${points[2]}:${points[3]},${points[4]}` : 'swipe'
  }
  if (name === 'key') return `${name}:${detail}`
  return name
}

/** Inconclusive results do not consume a slot in the three-run window. */
export function judgeSkillOutcome(result: SkillRunResult, verified: boolean): SkillOutcome | null {
  if (result.status === 'stopped' || result.status === 'paused' || result.status === 'awaiting_takeover' ||
    result.reviewKind === 'limit' || result.review?.reason === 'limit' ||
    result.steps.some((step) => step.limitNotice || (step.failureClass && step.failureClass !== 'loop_guard'))) {
    return null
  }
  if (result.review?.reason === 'unmatched' || result.review?.reason === 'misaligned' || result.review?.reason === 'incomplete') {
    return 'failure'
  }
  if (result.status === 'loop_guard' || result.review?.reason === 'no_effect') return 'failure'
  if (result.status === 'max_steps' || result.status === 'awaiting_review') {
    return result.steps.filter((step) => step.actionEffect?.kind === 'no_effect').length >= 2 ? 'failure' : null
  }
  if (result.status === 'done' && verified && result.review?.verified !== false && !result.review?.reason &&
    result.grounding?.ok && result.grounding.checkedValues > 0 &&
    !result.steps.some((step) => step.actionEffect?.kind === 'no_effect')) {
    return 'success'
  }
  return null
}
