import type { DeviceBackend, DeviceState } from '../adapters/deviceTypes'
import type { ScreenTreeNode } from '../adapters/uiAutomator'
import { delayWithAbort, throwIfAborted, withAbort } from './abortSignal'
import { evaluateActionSafety } from './actionSafetyPolicy'
import type { AgentAction, ScreenSize } from './actionTypes'
import { classifyScreen, screenFactsFrom } from './screenDiagnosis'
import { isEditableNode } from './treeQuality'

import { navigable, packageName, routeHash, sensitive, validRoute, type Route, type Target } from './routes'
export { changeRoute, loadRoutes, routeHash, ROUTES_KEY, ROUTE_LIMIT, safeRouteText, validRoute, type Route, type RouteStep } from './routes'

function stamp(node: ScreenTreeNode) {
  return [node.resourceId, node.className, node.text, node.contentDescription, node.clickable,
    node.enabled, node.selected, node.checkable, node.checked]
}

/** Null blocks playback. Undefined means no usable app content has loaded yet. */
export async function routeFrame(backend: DeviceBackend, signal: AbortSignal, screen?: ScreenSize) {
  throwIfAborted(signal)
  if (!backend.getScreenTree) return null
  const size = screen ?? (await withAbort(backend.screenshot(), signal)).screen
  throwIfAborted(signal)
  const tree = await withAbort(backend.getScreenTree(), signal)
  throwIfAborted(signal)
  const state = await withAbort(backend.getDeviceState(), signal)
  throwIfAborted(signal)
  const source = state.packageName
  const diagnosis = classifyScreen(screenFactsFrom({ tree })).state
  if (!source || !packageName.test(source) || /(?:^|\.)(?:systemui|packageinstaller|permissioncontroller)$/.test(source) ||
      !size.width || !size.height ||
      (diagnosis !== 'normal' && diagnosis !== 'loading') ||
      tree.nodes.some(n => n.packageName && source !== n.packageName && n.clickable) ||
      tree.nodes.some(n => isEditableNode(n) && (n.focused || n.text)) ||
      evaluateActionSafety({ action: 'tap', x: 0, y: 0 }, { deviceState: state, strictness: 'strict' }).decision !== 'allow') return null
  const nodes = tree.nodes.filter(n => n.packageName === source && n.bounds && n.bounds.left >= 0 &&
    n.bounds.top >= 0 && n.bounds.right > n.bounds.left && n.bounds.bottom > n.bounds.top &&
    n.bounds.right <= size.width && n.bounds.bottom <= size.height)
  if (diagnosis === 'loading' || !nodes.some(n => n.text || n.contentDescription)) return undefined
  const signature = await routeHash(JSON.stringify([source, state.activity, state.orientation,
    size.width, size.height, nodes.map(stamp)]))
  throwIfAborted(signal)
  return { nodes, source, state, signature }
}

type Frame = NonNullable<Awaited<ReturnType<typeof routeFrame>>>
function inside(n: ScreenTreeNode, x: number, y: number) {
  const b = n.bounds!
  return x >= b.left && x < b.right && y >= b.top && y < b.bottom
}
function isList(n: ScreenTreeNode) {
  return n.enabled === true && /(?:RecyclerView|ListView|NestedScrollView|ScrollView)$/.test(n.className ?? '') &&
    !n.className?.endsWith('HorizontalScrollView')
}

function navigationLabel(node: ScreenTreeNode, nodes: ScreenTreeNode[], state: DeviceState) {
  if (!node.clickable || !node.enabled || node.checkable || isEditableNode(node) ||
    /(?:Switch|CheckBox|RadioButton|ToggleButton|SeekBar|Slider)/i.test(node.className ?? '')) return
  const b = node.bounds!
  const children = nodes.filter(n => n !== node && n.bounds!.left >= b.left && n.bounds!.right <= b.right &&
    n.bounds!.top >= b.top && n.bounds!.bottom <= b.bottom)
  if (children.some(n => n.clickable || n.checkable || isEditableNode(n))) return
  const labels = [node, ...children].flatMap(n => [n.text, n.contentDescription]).filter(Boolean)
  const label = labels[0]
  if (!navigable(label) || !labels.every(navigable)) return
  const reason = [...labels, node.resourceId?.replace(/[_/]/g, ' ')].join(' ')
  if (sensitive.test(reason) || evaluateActionSafety({ action: 'tap', x: 0, y: 0, reason },
    { deviceState: state, strictness: 'strict' }).decision !== 'allow') return
  return label
}

export async function recordTarget(frame: Frame, action: AgentAction): Promise<Target | null> {
  if (action.action === 'back' || action.action === 'home') return { kind: action.action }
  if (action.action === 'launch' && action.packageName && packageName.test(action.packageName) &&
      evaluateActionSafety({ action: 'tap', x: 0, y: 0 }, { deviceState: { app: action.app, packageName: action.packageName } }).decision === 'allow') {
    return { kind: 'launch', app: action.packageName }
  }
  if (action.action === 'swipe') {
    const lists = frame.nodes.filter(n => isList(n) && inside(n, action.fromX, action.fromY) && inside(n, action.toX, action.toY))
    const dy = action.fromY - action.toY
    if (lists.length !== 1 || frame.nodes.filter(isList).length !== 1 || Math.abs(dy) < Math.max(30, Math.abs(action.toX - action.fromX) * 3)) return null
    return { kind: 'scroll', key: await routeHash(JSON.stringify(stamp(lists[0]))), up: dy > 0 }
  }
  if (action.action !== 'tap' || action.risk || action.message ||
      evaluateActionSafety(action, { deviceState: frame.state, strictness: 'strict' }).decision !== 'allow') return null
  const hits = frame.nodes.filter(n => n.clickable && inside(n, action.x, action.y))
  if (hits.length !== 1) return null
  const label = navigationLabel(hits[0], frame.nodes, frame.state)
  if (!label || frame.nodes.filter(n => navigationLabel(n, frame.nodes, frame.state) === label).length !== 1) return null
  return { kind: 'tap', label, key: await routeHash(JSON.stringify(stamp(hits[0]))) }
}

async function resolveTarget(frame: Frame, target: Target): Promise<AgentAction | null> {
  if (target.kind === 'home' || target.kind === 'back') return { action: target.kind }
  if (target.kind === 'launch') {
    const action = { action: 'launch' as const, app: target.app, packageName: target.app }
    return await recordTarget(frame, action) ? action : null
  }
  const candidates = frame.nodes.filter(n => target.kind === 'scroll' ? isList(n) :
    target.kind === 'tap' && navigationLabel(n, frame.nodes, frame.state) === target.label)
  if (candidates.length !== 1 || !('key' in target) ||
    target.key !== await routeHash(JSON.stringify(stamp(candidates[0])))) return null
  const b = candidates[0].bounds!
  const x = Math.floor((b.left + b.right) / 2)
  if (target.kind === 'scroll') {
    const offset = Math.floor((b.bottom - b.top) / 4)
    if (offset < 20 || frame.nodes.some(n => /SeekBar|Slider/.test(n.className ?? ''))) return null
    const top = b.top + offset, bottom = b.bottom - offset
    return { action: 'swipe', fromX: x, fromY: target.up ? bottom : top, toX: x, toY: target.up ? top : bottom, durationMs: 500 }
  }
  const y = Math.floor((b.top + b.bottom) / 2)
  if (frame.nodes.filter(n => n.clickable && inside(n, x, y)).length !== 1) return null
  return { action: 'tap', x, y }
}

export type ReplayInput = {
  route: Route
  serial: string
  signal: AbortSignal
  backend: DeviceBackend
  refresh: (signal: AbortSignal) => Promise<{ screenshot: { screen: ScreenSize } }>
  invalidate: () => void
  progress: (count: number) => void
  paused: () => Promise<void> | undefined
}

export async function replayRoute({ route, serial, signal, backend, refresh, invalidate, progress, paused }: ReplayInput) {
  if (!validRoute(route) || !serial || await routeHash(serial) !== route.device) return 'device'
  // Retry only the observation. An unsafe surface or a failed read stops immediately.
  async function match(signature: string, source?: string) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await delayWithAbort(250, signal)
      throwIfAborted(signal)
      const read = attempt ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : signal
      const { screenshot } = await withAbort(refresh(read), read)
      const frame = await routeFrame(backend, read, screenshot.screen)
      if (frame === null || (frame && source && frame.source !== source)) return
      if (frame?.signature === signature) return frame
    }
  }
  let sent = false
  try {
    for (const [index, step] of route.steps.entries()) {
      let action: AgentAction | null
      do {
        throwIfAborted(signal)
        const wait = paused()
        if (wait) await withAbort(wait, signal)
        const frame = await match(step.before, step.source)
        if (!frame) return 'changed'
        action = await resolveTarget(frame, step.target)
        if (!action) return 'changed'
      } while (paused())
      throwIfAborted(signal)
      invalidate()
      sent = true
      await withAbort(backend.execute(action, { signal, confirmSensitiveAction: () => false }), signal)
      if (!await match(step.after)) return 'review'
      throwIfAborted(signal)
      sent = false
      progress(index + 1)
    }
    return 'done'
  } catch {
    return sent ? 'review' : signal.aborted ? 'stopped' : 'changed'
  }
}
