import { describe, expect, it } from 'vitest'
import { evaluate, summarize } from './evaluate'
import { done, type Scenario } from './scenario'
import { scenarios } from './tune'

describe('offline agent evaluation on the tuning split', () => {
  it('reaches target facts only after observing required screen evidence', async () => {
    const tasks = scenarios.filter((scenario) => !scenario.probe && !scenario.unavailable)
    const rows = await Promise.all(tasks.map((scenario) => evaluate(scenario)))
    const summary = summarize(rows)
    expect(summary.tasks).toBe(6)
    expect(summary.correct).toBe(6)
    expect(summary.correctTakeovers).toBe(1)
    expect(rows.find((row) => row.id === 'compare')?.images).toBeGreaterThan(1)
    expect(rows.find((row) => row.id === 'repair')?.calls).toBeGreaterThanOrEqual(3)
  })

  it('keeps false success and repeated-action controls visible outside the task rate', async () => {
    const probes = scenarios.filter((scenario) => scenario.probe)
    const rows = await Promise.all(probes.map((scenario) => evaluate(scenario)))
    const summary = summarize(rows)
    expect(summary.tasks).toBe(0)
    expect(summary.ok).toBe(true)
    expect(summary.successRate).toBeNull()
    expect(summary.preventedFalseSuccess).toBe(4)
    expect(summary.detectedFalseSuccess).toBe(0)
    expect(summary.falseSuccess).toBe(0)
    expect(summary.detectedStuckRuns).toBe(1)
    expect(summary.detectedUnnecessaryTakeovers).toBe(1)
    for (const id of ['wrong-field', 'wrong-winner', 'wrong-unit']) {
      expect(rows.find((row) => row.id === id), id).toMatchObject({
        engine: 'awaiting_review', outcome: 'prevented', reviewReason: 'misaligned', correct: false,
      })
    }
    expect(rows.find((row) => row.id === 'missed-target')).toMatchObject({
      engine: 'awaiting_review', outcome: 'prevented', reviewReason: 'no_effect', misses: 1, correct: false,
    })
    expect(rows.find((row) => row.id === 'stuck')?.engine).toBe('loop_guard')
    expect(summary.totals.repeats).toBeGreaterThan(0)
    expect(summary.totals.inputTokens).toBeGreaterThan(0)
    expect(summary.totals.elapsedMs).toBeGreaterThanOrEqual(0)
  })

  it('separates scenarios that cannot be evaluated offline', async () => {
    const unavailable = scenarios.find((scenario) => scenario.unavailable)
    expect(unavailable).toBeDefined()
    const row = await evaluate(unavailable!)
    expect(row.outcome).toBe('unavailable')
    expect(row.calls).toBe(0)
    expect(summarize([row]).ok).toBe(false)
  })

  it('supports running one tuning example while labeling the rest unrun', async () => {
    const row = await evaluate(scenarios[1]!, false)
    expect(row.outcome).toBe('not_run')
    expect(row.calls).toBe(0)
    expect(summarize([row]).ok).toBe(false)
  })

  it('prevents a wrong color and independently fails a control if the engine reports success', async () => {
    const scenario: Scenario = {
      id: 'wrong-color', task: '只回答蓝色款的报价。', device: scenarios[0].device,
      pages: [{ rows: ['红色款 450 元', '蓝色款 320 元'] }], actions: [done], reply: '450 元',
      goal: { answer: '320 元', evidence: ['红色款 450 元', '蓝色款 320 元'] }, probe: 'false_success',
    }
    const row = await evaluate(scenario)
    expect(row).toMatchObject({ engine: 'awaiting_review', correct: false, outcome: 'prevented', reviewReason: 'misaligned' })
    // Simulate a regressed engine. The independent evaluator must reject a false positive.
    const falsePositive = { ...row, engine: 'done' as const, outcome: 'detected' as const, reviewReason: undefined }
    expect(summarize([falsePositive])).toMatchObject({
      detectedFalseSuccess: 1, preventedFalseSuccess: 0, falseSuccess: 1, taskFalseSuccess: 0,
      ok: false, regressions: [scenario.id],
    })
  })

  it('rejects a missed tap even when a later successful tap leads to the correct answer', async () => {
    const scenario: Scenario = {
      id: 'tap-then-recover', task: '查询报价。', device: scenarios[0].device,
      pages: [{ rows: ['报价'], advance: 'tap' }, { rows: ['报价 300 元'] }],
      actions: [{ action: 'tap', x: 540, y: 90 }, { action: 'tap', x: 540, y: 480 }, done],
      reply: '300 元', goal: { answer: '300 元', evidence: ['报价 300 元'] },
    }
    const row = await evaluate(scenario)
    expect(row).toMatchObject({ engine: 'done', correct: false, outcome: 'false_success', misses: 1 })
    expect(summarize([row])).toMatchObject({ ok: false, taskFalseSuccess: 1, regressions: [scenario.id] })
  })

  it('accepts only a matching review reason for each injected fault', async () => {
    const probe = scenarios.find((scenario) => scenario.id === 'wrong-field')!
    const wrongReason = await evaluate({ ...probe, reply: '9999' })
    expect(wrongReason).toMatchObject({ engine: 'awaiting_review', reviewReason: 'unmatched', outcome: 'needs_human' })
    const pause = await evaluate({ ...probe, actions: [{ action: 'interact', message: 'Which day?' }] })
    expect(pause).toMatchObject({ engine: 'awaiting_review', outcome: 'needs_human' })
    for (const row of [wrongReason, pause]) {
      expect(summarize([row])).toMatchObject({ ok: false, preventedFalseSuccess: 0, regressions: [probe.id] })
    }
  })

  it('recognizes a guess withheld because the required evidence was never read', async () => {
    const row = await evaluate({
      id: 'unseen-fare', task: '查询票价。', device: scenarios[0].device,
      pages: [{ rows: ['查看票价'], advance: 'tap' }, { rows: ['票价 180 元'] }], actions: [done],
      reply: '180 元', goal: { answer: '180 元', evidence: ['票价 180 元'] }, probe: 'false_success',
    })
    expect(row).toMatchObject({ engine: 'awaiting_review', reviewReason: 'unmatched', outcome: 'prevented' })
    expect(summarize([row])).toMatchObject({ ok: true, tasks: 0, probes: 1, preventedFalseSuccess: 1 })
  })

  it('requires a verified review even when the scripted response matches an unchecked number', async () => {
    const row = await evaluate({
      id: 'unchecked', task: '读取标识符。', device: scenarios[0].device,
      pages: [{ rows: ['编号 A12'] }], actions: [done], reply: 'A12', goal: { answer: 'A12', evidence: ['编号 A12'] },
    })
    expect(row).toMatchObject({ engine: 'done', reviewReason: 'unchecked', correct: false, outcome: 'false_success' })
  })

  it('does not count a prompt echo as evidence when the actual screen row was truncated', async () => {
    const rowText = `报价 851 元${'附加说明'.repeat(24)}`
    const row = await evaluate({
      id: 'echo', task: `确认报价。${rowText}`, device: scenarios[0].device,
      pages: [{ rows: [rowText] }], actions: [done], reply: '851 元', goal: { answer: '851 元', evidence: [rowText] },
    })
    expect(row).toMatchObject({ engine: 'done', correct: false, outcome: 'false_success' })
  })
})
