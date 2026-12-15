import { describe, expect, it } from 'vitest'
import { scenarios as holdout } from './holdout'
import { scenarios as tune } from './tune'

describe('offline evaluation split integrity', () => {
  it('has nonempty, uniquely named and disjoint tuning and holdout tasks', () => {
    const tuneIds = tune.map((scenario) => scenario.id)
    const holdoutIds = holdout.map((scenario) => scenario.id)
    expect(tuneIds.length).toBeGreaterThan(0)
    expect(holdoutIds.length).toBeGreaterThan(0)
    expect(new Set(tuneIds).size).toBe(tuneIds.length)
    expect(new Set(holdoutIds).size).toBe(holdoutIds.length)
    expect(tuneIds.filter((id) => holdoutIds.includes(id))).toEqual([])
  })

  it('defines a real reference and readable on-screen evidence for every task', () => {
    for (const scenario of [...tune, ...holdout]) {
      expect(scenario.task.trim(), scenario.id).not.toBe('')
      expect(scenario.pages.length, scenario.id).toBeGreaterThan(0)
      if (!scenario.unavailable) expect(scenario.actions.length, scenario.id).toBeGreaterThan(0)
      if ('answer' in scenario.goal) {
        expect(scenario.goal.answer.trim(), scenario.id).not.toBe('')
        if (!scenario.unavailable && !scenario.probe) {
          expect(scenario.goal.evidence.length, scenario.id).toBeGreaterThan(0)
          for (const row of scenario.goal.evidence) {
            expect(scenario.pages.some((page) => page.rows.includes(row)), `${scenario.id} evidence: ${row}`).toBe(true)
          }
        }
      }
      if (scenario.unavailable) expect(scenario.unavailable.trim()).not.toBe('')
    }
  })
})
