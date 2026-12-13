import { describe, expect, it, vi } from 'vitest'
import { createStreakReporter } from './streakReporter'

describe('createStreakReporter', () => {
  it('reports the first failure of a streak only once', () => {
    // A blocked IndexedDB fails on every agent step; reporting each one filled the
    // 80-entry run log with identical warnings and hid the actual progress.
    const report = vi.fn()
    const reporter = createStreakReporter(report)

    reporter.fail('IDB blocked')
    reporter.fail('IDB blocked')
    reporter.fail('IDB blocked')

    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith('IDB blocked')
  })

  it('reports again after the operation recovers and then fails once more', () => {
    const report = vi.fn()
    const reporter = createStreakReporter(report)

    reporter.fail('first outage')
    reporter.succeed()
    reporter.fail('second outage')

    expect(report).toHaveBeenCalledTimes(2)
    expect(report).toHaveBeenLastCalledWith('second outage')
  })

  it('stays quiet across repeated successes', () => {
    const report = vi.fn()
    const reporter = createStreakReporter(report)

    reporter.succeed()
    reporter.succeed()

    expect(report).not.toHaveBeenCalled()
  })
})
