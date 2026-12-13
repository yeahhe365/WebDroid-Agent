// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  describeCspBlock,
  installCspViolationTracking,
  resetCspViolationTrackingForTests,
  wasBlockedByCsp,
} from './cspBlocked'

function reportViolation(blockedURI: string, violatedDirective = 'connect-src') {
  const event = new Event('securitypolicyviolation') as Event & {
    blockedURI: string
    violatedDirective: string
  }
  event.blockedURI = blockedURI
  event.violatedDirective = violatedDirective
  document.dispatchEvent(event)
}

beforeEach(() => {
  resetCspViolationTrackingForTests()
  installCspViolationTracking()
})

afterEach(() => {
  resetCspViolationTrackingForTests()
})

describe('cspBlocked', () => {
  it('reports a block for the origin that was refused', () => {
    reportViolation('https://api.moonshot.cn/v1/chat/completions')

    expect(wasBlockedByCsp('https://api.moonshot.cn/v1/chat/completions')).toBe(true)
    // Same origin, different path: still blocked.
    expect(wasBlockedByCsp('https://api.moonshot.cn/v1/responses')).toBe(true)
    // A different host is not implied by this violation.
    expect(wasBlockedByCsp('https://api.openai.com/v1/chat/completions')).toBe(false)
  })

  it('ignores violations outside connect-src', () => {
    reportViolation('https://api.moonshot.cn/v1/chat/completions', 'img-src')

    expect(wasBlockedByCsp('https://api.moonshot.cn/v1/chat/completions')).toBe(false)
  })

  it('expires old violations instead of blaming a later, unrelated failure', () => {
    vi.useFakeTimers()
    try {
      reportViolation('https://api.moonshot.cn/v1/chat/completions')
      expect(wasBlockedByCsp('https://api.moonshot.cn/v1/chat/completions')).toBe(true)

      vi.advanceTimersByTime(6_000)
      expect(wasBlockedByCsp('https://api.moonshot.cn/v1/chat/completions')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('names the origin and the two ways to fix it', () => {
    const message = describeCspBlock('https://api.moonshot.cn/v1/chat/completions')

    expect(message).toContain('https://api.moonshot.cn')
    expect(message).toContain('connect-src')
    expect(message).toContain('CSP_CONNECT_SRC')
    // It must not read like an outage, and it must not claim the endpoint is up: a
    // CSP block means the request was never sent, so reachability is unknown.
    expect(message.toLowerCase()).not.toContain('network is down')
    expect(message.toLowerCase()).not.toContain('is reachable')
    expect(message).toContain('never sent')
    // Docker routes through its own proxy and never reaches this message, so naming it
    // here would send those users down a path that does not apply to them.
    expect(message).not.toContain('docker')
  })

  it('is idempotent, so repeated requests do not stack listeners', () => {
    installCspViolationTracking()
    installCspViolationTracking()
    reportViolation('https://api.moonshot.cn/v1/x')

    expect(wasBlockedByCsp('https://api.moonshot.cn/v1/x')).toBe(true)
  })
})
