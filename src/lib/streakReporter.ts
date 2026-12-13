/**
 * Reports a failure once per streak instead of once per attempt.
 *
 * Some operations fail on every step while the underlying problem persists — a full
 * quota, a blocked IndexedDB in private mode. Reporting each attempt filled the
 * 80-entry run log with identical warnings and pushed the real run progress out of it.
 * `succeed()` clears the streak so a later, unrelated failure is still reported.
 */
export type StreakReporter = {
  fail: (detail: string) => void
  succeed: () => void
}

export function createStreakReporter(report: (detail: string) => void): StreakReporter {
  let reported = false

  return {
    fail(detail) {
      if (reported) {
        return
      }
      reported = true
      report(detail)
    },
    succeed() {
      reported = false
    },
  }
}
