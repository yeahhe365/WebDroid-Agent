/**
 * Tells "the browser refused this request because of our Content-Security-Policy"
 * apart from "the network is down".
 *
 * A statically hosted build sends a fixed `connect-src` allowlist, so an
 * OpenAI-compatible endpoint that is not on it is blocked before any packet
 * leaves the tab. `fetch` only reports `TypeError: Failed to fetch`, which reads
 * exactly like a dead connection and sends people looking in the wrong place.
 * Browsers do emit `securitypolicyviolation` for the block, so the signal exists
 * as long as we listen for it.
 */

type CspViolation = {
  directive: string
  origin: string
  at: number
}

const RECENT_VIOLATION_WINDOW_MS = 5_000
const MAX_TRACKED_VIOLATIONS = 20

const violations: CspViolation[] = []
let installed = false

function originOf(url: string): string | null {
  try {
    return new URL(url, globalThis.location?.href).origin
  } catch {
    return null
  }
}

/** Idempotent; safe to call before every request. */
export function installCspViolationTracking(): void {
  if (installed || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return
  }
  installed = true
  document.addEventListener('securitypolicyviolation', (event) => {
    if (!event.violatedDirective.startsWith('connect-src')) {
      return
    }
    const origin = originOf(event.blockedURI)
    if (!origin) {
      return
    }
    violations.push({ directive: event.violatedDirective, origin, at: Date.now() })
    if (violations.length > MAX_TRACKED_VIOLATIONS) {
      violations.shift()
    }
  })
}

/** True when a connect-src violation for this URL's origin was just reported. */
export function wasBlockedByCsp(url: string): boolean {
  const origin = originOf(url)
  if (!origin) {
    return false
  }
  const now = Date.now()
  return violations.some(
    (violation) => violation.origin === origin && now - violation.at < RECENT_VIOLATION_WINDOW_MS,
  )
}

/**
 * Like wasBlockedByCsp, but safe to call straight from a `catch` around fetch.
 *
 * Browsers reject the fetch promise BEFORE they dispatch `securitypolicyviolation`
 * (measured: both land in the same millisecond, rejection first). Checking
 * synchronously in the catch therefore always misses the event. Yielding one
 * macrotask lets the queued violation event run first.
 */
export async function wasBlockedByCspAfterFailure(url: string): Promise<boolean> {
  if (wasBlockedByCsp(url)) {
    return true
  }
  await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))
  return wasBlockedByCsp(url)
}

export function describeCspBlock(url: string): string {
  const origin = originOf(url) ?? url
  return (
    `The browser blocked the request to ${origin} because of this page's ` +
    `Content-Security-Policy (connect-src): the origin is not on the allowlist, so the ` +
    `request was never sent. Running \`npm start\`? Set CSP_CONNECT_SRC=${origin} and ` +
    `restart. On static hosting, add the origin to the connect-src list in ` +
    `public/_headers and redeploy.`
  )
}

/** Test helper: forget tracked violations. */
export function resetCspViolationTrackingForTests(): void {
  violations.length = 0
  installed = false
}
