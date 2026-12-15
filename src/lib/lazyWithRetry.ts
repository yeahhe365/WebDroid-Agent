import { lazy, type ComponentType } from 'react'

const RETRY_FLAG = 'webdroid-lazy-chunk-retry'
const LOAD_ERROR = /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css/i

// A stale tab can refer to files removed by a deployment. A successful import
// of a different panel must not clear the guard during the next page load.
function canReload(error: unknown) {
  if (!(error instanceof Error) || !LOAD_ERROR.test(error.message) ||
      typeof window === 'undefined' || navigator.onLine === false) return false
  try {
    const now = Date.now()
    if (Number(sessionStorage.getItem(RETRY_FLAG)) > now) return false
    const expiry = String(now + 60_000)
    sessionStorage.setItem(RETRY_FLAG, expiry)
    return sessionStorage.getItem(RETRY_FLAG) === expiry
  } catch {
    // Without persistent state we cannot limit automatic reloads.
    return false
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function lazyWithRetry(factory: () => Promise<{ default: ComponentType<any> }>) {
  return lazy(async () => {
    try {
      return await factory()
    } catch (error) {
      if (!canReload(error)) throw error
      window.location.reload()
      // Keep Suspense pending while the reload happens.
      return new Promise<never>(() => undefined)
    }
  })
}
