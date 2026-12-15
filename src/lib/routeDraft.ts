import { safeRouteText, validRoute, type Route } from './routes'

const key = 'webdroid.routeDraft.v1'
// Keep only verified navigation metadata, including when restoring a damaged
// record. Never copy a device serial, screenshot, arbitrary text or coordinates.
export function cleanRoute(draft: Route): Route | undefined {
  if (typeof draft?.id !== 'string' || !/^[a-f0-9-]{36}$/.test(draft.id) ||
    !validRoute(draft.title === '' ? { ...draft, title: 'Draft' } : draft)) return
  const { id, title, device, steps } = draft
  return { id, title, device, steps: steps.map(({ source, before, after, target }) => {
    const { kind } = target
    return { source, before, after, target:
      kind === 'tap' ? { kind, label: target.label, key: target.key } :
      kind === 'scroll' ? { kind, up: target.up, key: target.key } :
      kind === 'launch' ? { kind, app: target.app } : { kind } }
  }) }
}

export function readRouteDraft(): Route | undefined {
  try {
    const value = sessionStorage.getItem(key)
    if (!value) return
    return cleanRoute(JSON.parse(value))
  } catch { /* A damaged or inaccessible draft must not affect startup. */ }
}

export function saveRouteDraft(draft?: Route) {
  try {
    if (!draft) sessionStorage.removeItem(key)
    else {
      const next = cleanRoute({ ...draft, title: safeRouteText(draft.title) ? draft.title : '' })
      if (!next) return false
      sessionStorage.setItem(key, JSON.stringify(next))
    }
    return true
  } catch { return false }
}
