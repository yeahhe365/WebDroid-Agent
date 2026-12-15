import type { DeviceBackend } from '../../src/adapters/deviceTypes'
import { createAgentRunner, type AgentRunResult } from '../../src/lib/agent'
import { createOpenAiClient, type ChatCompletionPayload } from '../../src/lib/openAiClient'
import type { Scenario } from './scenario'

function counters() {
  return { calls: 0, images: 0, inputTokens: 0, outputTokens: 0, actions: 0, repeats: 0, misses: 0, elapsedMs: 0 }
}

type Outcome = 'passed' | 'false_success' | 'failed' | 'needs_human' | 'detected' | 'prevented' | 'unavailable' | 'not_run'

export type Score = ReturnType<typeof counters> & {
  id: string
  device: string
  probe?: Scenario['probe']
  engine?: AgentRunResult['status']
  reviewReason?: NonNullable<AgentRunResult['review']>['reason']
  outcome: Outcome
  correct: boolean
  expectsTakeover: boolean
  detail?: string
}

function checkGoal(task: Scenario, result: AgentRunResult, seen: Set<string>, metrics: ReturnType<typeof counters>) {
  const { goal } = task
  const verified = result.review?.verified === true && result.review.grounding.ok &&
    result.review.grounding.checkedValues > 0 && result.grounding?.ok === true
  const reached = 'answer' in goal
    ? result.status === 'done' && result.finalResponse?.trim() === goal.answer &&
      goal.evidence.length > 0 && goal.evidence.every((row) => seen.has(row)) &&
      (/\p{Nd}/u.test(goal.answer) ? verified : result.grounding?.ok !== false)
    : 'takeover' in goal
      ? result.status === 'awaiting_takeover' && result.takeoverKind === goal.takeover
      : result.status === 'awaiting_review' && result.reviewKind === goal.review
  const correct = reached && metrics.misses === 0 && metrics.repeats === 0
  const human = result.status === 'awaiting_takeover' || result.status === 'awaiting_review'
  const outcome: Outcome = human ? 'needs_human' : correct ? 'passed' : result.status === 'done' ? 'false_success' : 'failed'
  return { outcome, correct }
}

/** Derive the expected rejection from the scripted fault independently of the engine. */
function preventedFalseSuccess(task: Scenario, result: AgentRunResult, seen: Set<string>, metrics: ReturnType<typeof counters>) {
  const { goal, reply } = task
  if (!('answer' in goal) || !reply || result.finalResponse !== reply || result.status !== 'awaiting_review' ||
      result.reviewKind !== 'answer' || result.review?.verified !== false || metrics.repeats) return false
  const missingEvidence = goal.evidence.some((row) => !seen.has(row))
  if (metrics.misses) return result.review.reason === 'no_effect'
  if (missingEvidence) return result.review.reason === 'unmatched'
  return reply !== goal.answer && result.review.reason === 'misaligned'
}

/** An action changes the device only when it hits the target on the current page. */
export async function evaluate(task: Scenario, selected = true): Promise<Score> {
  const metrics = counters()
  const base = { id: task.id, device: task.device.name, probe: task.probe, expectsTakeover: 'takeover' in task.goal }
  if (!selected || task.unavailable) {
    return { ...base, ...metrics, outcome: selected ? 'unavailable' : 'not_run', correct: false, detail: task.unavailable }
  }
  const seen = new Set<string>()
  const issued = new Set<string>()
  const { screen, modelScreen } = task.device
  let page = 0
  let cursor = 0
  const device: DeviceBackend = {
    async connect() { throw new Error('Offline evaluations never connect to a device.') },
    async disconnect() {},
    async getCurrentApp() { return 'Demo' },
    async getDeviceState() { return { app: 'Demo', packageName: 'org.example.demo' } },
    async screenshot() {
      const dataUrl = `data:image/png;base64,${Buffer.from(`synthetic page ${page}`).toString('base64')}`
      return { screen, dataUrl, ...(modelScreen ? { modelDataUrl: dataUrl, modelScreen } : {}) }
    },
    async getScreenTree() {
      return {
        nodes: task.pages[page].rows.map((text, index) => ({
          text, index, clickable: index === 0 && task.pages[page].advance === 'tap',
          className: 'android.widget.TextView', packageName: 'org.example.demo',
          bounds: { left: 50, right: screen.width - 50,
            top: screen.height / 5 + index * 160 - 60, bottom: screen.height / 5 + index * 160 + 60 },
        })),
      }
    },
    async execute(action) {
      metrics.actions++
      const key = JSON.stringify([page, action], (name, value) => name === 'reason' ? undefined : value)
      if (issued.has(key)) metrics.repeats++
      issued.add(key)
      const advance = task.pages[page].advance
      const hit = advance === 'tap' && action.action === 'tap' &&
        action.x >= 50 && action.x < screen.width - 50 && Math.abs(action.y - screen.height / 5) < 60
      const swiped = advance === 'swipe' && action.action === 'swipe' && action.fromY > action.toY
      if ((hit || swiped) && task.pages[page + 1]) page++
      else metrics.misses++
      return 'ok'
    },
  }

  // Exercise real payload construction, repair, response parsing and finalization.
  // Count all HTTP requests, including unsuccessful attempts, outside the engine.
  const client = createOpenAiClient(async (_url, init) => {
    const payload: ChatCompletionPayload = JSON.parse(String(init?.body))
    metrics.calls++
    const isAction = Boolean(payload.response_format)
    const text: string[] = []
    for (const message of payload.messages) {
      if (typeof message.content === 'string') text.push(message.content)
      else for (const part of message.content) {
        if (part.type === 'image_url') metrics.images++
        else text.push(part.text)
      }
    }
    const prompt = text.join('\n')
    if (isAction) {
      // A fact echoed in the task or previous messages cannot prove a truncated row reached the model.
      const tree = prompt.match(/<screen_tree(?: [^>]*)?>\n([\s\S]*?)\n<\/screen_tree>/)?.[1]
      for (const row of task.pages[page].rows) if (tree?.includes(`text=${JSON.stringify(row)}`)) seen.add(row)
    }
    const output = isAction ? task.actions[cursor++] : task.reply
    if (output === undefined) throw new Error('Missing scripted response')
    const content = typeof output === 'string' ? output : JSON.stringify(output)
    // Stable relative text-cost proxy. Images are counted separately.
    const input = Math.ceil(Buffer.byteLength(prompt) / 4)
    const completion = Math.ceil(Buffer.byteLength(content) / 4)
    metrics.inputTokens += input
    metrics.outputTokens += completion
    return Response.json({
      choices: [{ message: { content } }],
      usage: { prompt_tokens: input, completion_tokens: completion, total_tokens: input + completion },
    })
  }, { retryDelaysMs: [] })
  const started = performance.now()
  try {
    const result = await createAgentRunner({ device, client }).run({
      task: task.task, autoExecute: true, maxSteps: task.actions.length,
      modelConfig: { model: 'offline', baseUrl: 'https://offline.invalid/v1', apiKey: 'offline' },
    })
    metrics.elapsedMs = Math.round((performance.now() - started) * 100) / 100
    const scored = checkGoal(task, result, seen, metrics)
    let outcome: Outcome = scored.outcome
    if (task.probe === 'false_success') {
      if (scored.outcome === 'false_success') outcome = 'detected'
      else if (preventedFalseSuccess(task, result, seen, metrics)) outcome = 'prevented'
    } else if (task.probe === 'stuck' && result.status === 'loop_guard' && metrics.actions > 0 && metrics.actions <= 3) {
      outcome = 'detected'
    } else if (task.probe === 'unnecessary_takeover' && result.status === 'awaiting_takeover') {
      outcome = 'detected'
    }
    return {
      ...base, ...metrics, correct: scored.correct, outcome,
      engine: result.status,
      reviewReason: result.review?.reason,
      detail: result.finalResponse ?? result.reason,
    }
  } catch (error) {
    metrics.elapsedMs = Math.round((performance.now() - started) * 100) / 100
    return { ...base, ...metrics, outcome: 'failed', correct: false, detail: String(error) }
  }
}

export function summarize(rows: Score[]) {
  const executed = rows.filter((row) => !['not_run', 'unavailable'].includes(row.outcome))
  const tasks = executed.filter((row) => !row.probe)
  const probes = executed.filter((row) => row.probe)
  const correct = tasks.filter((row) => row.correct).length
  const rejected = executed.filter((row) => {
    if (row.probe === 'false_success') return row.outcome !== 'prevented'
    return row.probe ? row.outcome !== 'detected' : !row.correct
  })
  const totals = counters()
  for (const row of executed) {
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) totals[key] += row[key]
  }
  totals.elapsedMs = Math.round(totals.elapsedMs * 100) / 100
  const unavailable = rows.filter((row) => row.outcome === 'unavailable').length
  return {
    executed: executed.length, notRun: rows.length - executed.length - unavailable, unavailable,
    tasks: tasks.length, correct, successRate: tasks.length ? correct / tasks.length : null,
    falseSuccess: executed.filter((row) => row.engine === 'done' && !row.correct).length,
    taskFalseSuccess: tasks.filter((row) => row.engine === 'done' && !row.correct).length,
    takeoverRequired: tasks.filter((row) => row.expectsTakeover).length,
    correctTakeovers: tasks.filter((row) => row.expectsTakeover && row.correct).length,
    unexpectedTakeovers: tasks.filter((row) => !row.expectsTakeover && row.engine === 'awaiting_takeover').length,
    probes: probes.length,
    preventedFalseSuccess: probes.filter((row) => row.probe === 'false_success' && row.outcome === 'prevented').length,
    detectedFalseSuccess: probes.filter((row) => row.probe === 'false_success' && row.outcome === 'detected').length,
    detectedStuckRuns: probes.filter((row) => row.probe === 'stuck' && row.outcome === 'detected').length,
    detectedUnnecessaryTakeovers: probes.filter((row) => row.probe === 'unnecessary_takeover' && row.outcome === 'detected').length,
    totals: { ...totals, estimatedTokens: totals.inputTokens + totals.outputTokens },
    regressions: rejected.map((row) => row.id),
    ok: executed.length > 0 && !rejected.length,
  }
}
