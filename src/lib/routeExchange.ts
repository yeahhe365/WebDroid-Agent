import { evaluateActionSafety } from './actionSafetyPolicy'
import { cleanRoute } from './routeDraft'
import { safeRouteText, type Route } from './routes'

export type RoutePreview = Pick<Route, 'title' | 'steps'>
export const ROUTE_FILE_LIMIT = 64 * 1024

function allowed(app: string, reason?: string) {
  return app.length <= 255 && !/(?:^|\.)(systemui|packageinstaller|permissioncontroller)$/i.test(app) &&
    evaluateActionSafety({ action: 'tap', x: 0, y: 0, reason }, {
      deviceState: { app, packageName: app }, strictness: 'strict',
    }).decision === 'allow'
}

// Never accept local identifiers from a file. Reuse the recorder's validation and
// field allowlist, including the exact before/after chain and target fingerprints.
function portable({ title, steps }: RoutePreview): RoutePreview | undefined {
  if (!safeRouteText(title)) return
  const clean = cleanRoute({ title, steps, id: crypto.randomUUID(), device: '0'.repeat(64) })
  if (!clean || !clean.steps.every(({ source, target }) =>
    allowed(source, target.kind === 'tap' ? target.label : undefined) &&
    (target.kind !== 'launch' || allowed(target.app)))) return
  return { title: title.trim(), steps: clean.steps }
}

export function exportRoute(route: Route) {
  const data = portable(route)
  if (!data) return
  const file = { type: 'webdroid-route', version: 1, data }
  if (new TextEncoder().encode(JSON.stringify(file, null, 2)).length <= ROUTE_FILE_LIMIT) return file
}

export async function previewRoute(file: Pick<File, 'size' | 'text'>) {
  if (!file.size || file.size > ROUTE_FILE_LIMIT) return
  try {
    const { type, version, data } = JSON.parse(await file.text())
    if (type === 'webdroid-route' && version === 1 && data) return portable(data)
  } catch { /* Never surface raw file contents in errors. */ }
}
