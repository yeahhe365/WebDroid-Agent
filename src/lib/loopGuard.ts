import type { DeviceScreenTree } from '../adapters/uiAutomator'
import type { ActionEffect } from './actionEffect'
import type { AgentAction } from './actionTypes'
import { isPasswordFieldNode } from './screenDiagnosis'
import { isNamedNode } from './treeQuality'

export type LoopCheck = { stop?: string; warning?: string; stalled: boolean }

type Observation = {
  action: AgentAction
  actionEffect?: Pick<ActionEffect, 'kind'>
  screenTree?: DeviceScreenTree
  currentApp: string
  deviceState?: { packageName?: string }
}

// Never include reason, pointer animation, timing or labels supplied by a model.
function bucket(value: number) { return Math.floor(value / 50) }

function target(action: AgentAction): string {
  switch (action.action) {
    case 'tap':
    case 'long_press':
    case 'double_tap':
      return `${action.action} (${bucket(action.x)}, ${bucket(action.y)})`
    case 'tap_ref': return `tap_ref ${action.ref}`
    case 'key': return action.key
    case 'launch': return action.packageName ?? action.app
    case 'swipe': {
      const dx = action.toX - action.fromX
      const dy = action.toY - action.fromY
      return Math.abs(dx) > Math.abs(dy) ? `swipe x${Math.sign(dx)}` : `swipe y${Math.sign(dy)}`
    }
    case 'note': return `note ${action.message}`
    case 'input_text':
    case 'set_clipboard': return `${action.action} ${action.text}`
    case 'open_url': return `open_url ${action.url}`
    case 'custom_tool': return `custom_tool ${action.tool}`
    case 'sequence': return JSON.stringify(action.actions.map(target))
    case 'repeat': return `repeat ${target(action.actionToRepeat)}`
    default: return action.action
  }
}

/** The in-memory guard needs equality, never the raw target or typed contents. */
function fingerprint(value: string) {
  let hash = 0x811c9dc5
  for (let i = 0; i < value.length; i += 1) {
    hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193) >>> 0
  }
  return hash.toString(16)
}

// The signature stays in memory for at most three passes of a three-page cycle.
// Geometry jitters during animations. Compare the content, in order, instead.
function page(step: Observation) {
  const rows = step.screenTree?.nodes.filter((node) =>
    !isPasswordFieldNode(node) && isNamedNode(node) && node.packageName !== 'com.android.systemui',
  )
  if (!rows?.length) return undefined
  return JSON.stringify([step.deviceState?.packageName ?? step.currentApp, ...rows.map((node) => [
    node.text, node.contentDescription, node.resourceId, node.checked, node.selected, node.enabled,
  ])])
}

function rounds(trail: string[], period: number) {
  if (new Set(trail.slice(-period)).size !== period) return 0
  let len = period
  while (len < trail.length && trail.at(-len - 1) === trail.at(-len - 1 + period)) len++
  return Math.floor(len / period)
}

/** Per-run guard. Call once for each proposed step, including the finishing observation. */
export class LoopGuard {
  private trail: string[] = []
  private lastTarget = ''
  private repeats = 0
  private waits = 0
  private noEffect = 0

  check(step: Observation): LoopCheck {
    const signature = page(step)
    const previous = this.trail.at(-1)
    const action = step.action
    const kind = step.actionEffect?.kind
    const changed = kind === 'place_changed' || (!!previous && !!signature && previous !== signature)
    if (!signature) this.trail = []
    else if (signature !== previous) this.trail = [...this.trail.slice(-8), signature]

    const key = fingerprint(target(action))
    this.repeats = !changed && key === this.lastTarget ? this.repeats + 1 : 1
    this.lastTarget = key
    this.waits = action.action === 'wait' ? this.waits + 1 : 0
    this.noEffect = !changed && kind === 'no_effect' ? this.noEffect + 1 : 0
    const cycle = Math.max(rounds(this.trail, 2), rounds(this.trail, 3))
    const stalled = this.noEffect >= 3 || cycle >= 3
    if (['done', 'take_over', 'interact'].includes(action.action)) return { stalled }

    if (this.waits >= 4) {
      return { stalled: true, stop: 'Stopped before executing a fourth consecutive wait action.' }
    }
    if (cycle >= 3) return { stalled, stop: 'Stopped after three cycles through the same screens.' }
    // With an unreadable tree, repeated intent is weaker evidence. Allow one extra attempt.
    const limit = signature ? 4 : 5
    if (this.repeats >= limit || this.noEffect >= 5) {
      const name = action.action === 'tap' ? `tap (${action.x}, ${action.y})` : action.action
      return { stalled: true, stop: `Stopped before repeating "${name}" without progress.` }
    }
    if (cycle >= 2 || this.repeats === limit - 1 || this.noEffect === 2) {
      return {
        stalled,
        warning: 'No new content. Change route or explain what is missing instead of repeating this action.',
      }
    }
    return { stalled }
  }
}
