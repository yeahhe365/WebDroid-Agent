import type { EvidenceEntry, EvidenceSource } from './evidenceLedger'
import { checkGrounding, fieldQuantities, priceRow, type GroundingResult } from './grounding'

export type AnswerReview = {
  grounding: GroundingResult
  verified: boolean
  sources: EvidenceSource[]
  reason?: 'limit' | 'unmatched' | 'misaligned' | 'no_effect' | 'incomplete' | 'unchecked'
}

type ReviewedStep = {
  action?: { action: string }
  actionEffect?: { kind: string }
  failureClass?: string
  limitNotice?: string
  screenCheck?: { state: string }
}

const FAILURE_CLAIM = /(?:无法|不能|未能|没能|没有(?:找到|完成|成功|打开|执行|核实)|找不到|未找到|失败|超时|受阻|不可用|不能确认)|(?:\b(?:unable to|could not|couldn't|cannot|can't|failed to|timed out|not available|blocked)\b)/iu
const LIMIT_CLAIM = /(?:次数|机会|额度|限额|上限|太频繁|过于频繁).{0,8}(?:已用完|用完|已达|达到|超过|已满|请.{0,4}(?:重试|明天))|(?:\b(?:daily )?(?:limit|quota).{0,24}(?:reached|exceeded|used up|try again)\b)/iu

const TASK_FIELDS = [
  {
    task: /(?:\b(?:today|current day)\b.{0,32}\bsteps?\b|(?:今日|今天).{0,12}(?:步数|多少步))/iu,
    label: /(?:\btoday\b|\bcurrent day\b|今日|今天)/iu,
    kind: 'steps',
  },
  {
    task: /(?:\byesterday\b.{0,32}\bsteps?\b|(?:昨日|昨天).{0,12}(?:步数|多少步))/iu,
    label: /(?:\byesterday\b|昨日|昨天)/iu,
    kind: 'steps',
  },
  {
    task: /(?:\bandroid\b|安卓|系统)\s*(?:version|release|版本)/iu,
    label: /(?:\bandroid\s*(?:version|release|版本)?|(?:安卓|系统)\s*版本)\s*(?:[:：]|为|是|is)?\s*$/iu,
    kind: 'version',
  },
  {
    task: /\b(?:free|available)\b.{0,24}\b(?:disk|storage|space)\b|\b(?:disk|storage)\b.{0,24}\b(?:free|available)\b|(?:可用|剩余|空余)(?:磁盘|存储|空间)/iu,
    label: /(?:\b(?:free|available)\b|可用|剩余|空余)/iu,
    kind: 'storage',
  },
  {
    task: /\b(?:current|remaining) battery\b|\bbattery\b.{0,24}\b(?:remaining|current|percentage|level)\b|(?:当前|剩余)电量|还剩.{0,8}的电/iu,
    label: /\bbattery\s*(?:remaining|level|percentage)?\s*[:：]?\s*$|\bcurrent battery\b|(?:\bremaining\b|剩余)\s*[:：]?\s*$|(?:当前|剩余)电量|剩余百分比|(?<!低)电量\s*[:：]?\s*$/iu,
    kind: 'battery',
  },
] as const

/** Verify literal values and a small set of explicitly requested numeric fields. */
export function reviewAnswer(input: {
  ledger: { entries: readonly EvidenceEntry[] }
  answer: string
  task?: string
  steps?: readonly ReviewedStep[]
  limitNotice?: string
  stalled?: boolean
}): AnswerReview {
  const entries = input.ledger.entries
  const evidence = entries.filter((entry) => entry.kind === 'screen' || entry.kind === 'app')
  const fields = TASK_FIELDS.filter((field) => input.task && field.task.test(input.task))
  const targets = fields.map((field) => latestField(evidence, field))
  const price = requestedPrice(input.task, input.answer, evidence)
  const matched = new Set<number>()
  const grounding = checkGrounding(input.answer, evidence.map((entry) => entry.text), {
    includeShortNumbers: fields.length > 0 || Boolean(price),
    onMatch: (index, kind, value) => {
      if (kind === 'number' && price?.value === value) return matched.add(price.index)
      const target = kind === 'number' && targets.find((row) => row?.values.some((item) => item.value === value))
      matched.add(target ? target.index : index)
    },
  })
  const byEvidenceIndex = evidence.filter((_entry, index) => matched.has(index))
  const sourceMap = new Map<string, EvidenceSource>()
  for (const entry of byEvidenceIndex) {
    const source: EvidenceSource = {
      step: entry.step,
      kind: entry.kind as 'screen' | 'app',
      ...(entry.app ? { app: entry.app } : {}),
    }
    sourceMap.set(`${source.step}\u0000${source.app ?? ''}\u0000${source.kind}`, source)
  }
  const sources = [...sourceMap.values()].sort((a, b) => a.step - b.step)

  const limited = Boolean(input.limitNotice?.trim() || input.steps?.some((step) => step.limitNotice?.trim()) || LIMIT_CLAIM.test(input.answer))
  let noEffectStreak = 0
  for (let index = (input.steps?.length ?? 0) - 1; index >= 0; index -= 1) {
    if (input.steps?.[index]?.actionEffect?.kind !== 'no_effect') break
    noEffectStreak += 1
  }
  // A tap followed immediately by an unchanged screen does not prove that the
  // requested page opened, even if the previous page already listed the price.
  const missedNavigation = noEffectStreak > 0 && input.steps?.at(-1)?.action?.action === 'done' &&
    ['tap', 'tap_ref', 'double_tap', 'launch', 'open_url'].includes(input.steps.at(-2)?.action?.action ?? '') &&
    /(?:打开|进入|前往|\b(?:open|navigate to|go to)\b)/iu.test(input.task ?? '')
  const stalled = input.stalled === true || noEffectStreak >= 3 || missedNavigation
  // A rejected plan, invalid response or known pre-dispatch failure never touched the device.
  // A later valid observation may still resolve the task normally.
  const incompleteEvidence = ['needs_human', 'capture_unavailable'].includes(
    input.steps?.at(-1)?.screenCheck?.state ?? '',
  )
  const explicitlyIncomplete = FAILURE_CLAIM.test(input.answer)

  if (limited) return { grounding, verified: false, sources, reason: 'limit' }
  if (stalled) return { grounding, verified: false, sources, reason: 'no_effect' }
  if (incompleteEvidence || explicitlyIncomplete) {
    return { grounding, verified: false, sources, reason: 'incomplete' }
  }
  if (!grounding.ok) return { grounding, verified: false, sources, reason: 'unmatched' }
  if (price?.mismatch || (fields.length && grounding.checkedValues && fieldMismatch(input.answer, fields, targets))) {
    return { grounding, verified: false, sources, reason: 'misaligned' }
  }
  if (grounding.checkedValues === 0) return { grounding, verified: false, sources, reason: 'unchecked' }
  return { grounding, verified: true, sources }
}

/** A single requested price may be scoped to a named row, or to the cheapest/most expensive row. */
function requestedPrice(task: string | undefined, answer: string, evidence: EvidenceEntry[]) {
  if (!task || !/价格|报价|售价|票价|最低价|最高价|最便宜|最贵|多少钱|\b(?:price|fare|cheapest|most expensive)\b/iu.test(task)) return
  const claim = priceRow(answer)
  const values = fieldQuantities(answer)
  if (!claim && values.length !== 1) return
  const value = claim?.value ?? values[0].value
  const rows = evidence.flatMap((entry, index) => entry.kind === 'screen' ? clauses(entry.text).flatMap((line, position, lines) => {
    const row = priceRow(line)
    if (!row) return []
    const prior = lines[position - 1]?.trim()
    const label = !row.label && prior && !priceRow(prior) ? prior.toLowerCase() : row.label
    return [{ ...row, label, index, app: entry.app }]
  }) : [])
  if (!rows.length) return
  const named = rows.filter((row) => row.label.length >= 2 && task.toLowerCase().includes(row.label))
  const low = /最便宜|最低(?:报|售|票)?价|\b(?:cheapest|lowest (?:price|fare))\b/iu.test(task)
  const high = /最贵|最高(?:报|售|票)?价|\b(?:most expensive|highest (?:price|fare))\b/iu.test(task)
  if (low && high) return
  const candidates = named.length ? named : rows
  if (new Set(candidates.map((row) => row.app)).size > 1 || new Set(candidates.map((row) => row.currency)).size > 1) return
  if (!low && !high && new Set(named.map((row) => row.label)).size !== 1) return
  const best = low || high ? candidates.reduce((a, b) =>
    (low ? Number(a.value) < Number(b.value) : Number(a.value) > Number(b.value)) ? a : b) : candidates.at(-1)!
  // In a tie, use the source for the row named by the answer.
  const normalized = answer.normalize('NFKC').toLowerCase()
  const identified = rows.filter(({ label }) => label && (label === claim?.label ||
    (label.length > 1 && normalized.includes(label))))
  const namedWinner = identified.findLast((row) => candidates.includes(row) && row.value === best.value)
  const target = namedWinner ?? best
  const mismatch = value !== target.value || Boolean(claim && claim.currency !== target.currency) ||
    Boolean(identified.length && !namedWinner)
  return { value: target.value, index: target.index, mismatch }
}

// Keep thousands separators intact when a screen reader joins adjacent fields.
function clauses(text: string) {
  return text.split(/[\n;；，。|]|,(?!\d{3}(?!\d))/u)
}

type TaskField = typeof TASK_FIELDS[number]
type Quantity = ReturnType<typeof fieldQuantities>[number]

function labeledQuantity(field: TaskField, { before, after, unit }: Quantity) {
  switch (field.kind) {
    case 'version': return !unit && field.label.test(before)
    case 'battery': return field.label.test(before) && (unit === '%' || !unit && /电量|\bbattery\b/iu.test(before))
    case 'storage':
      return (field.label.test(before) && (unit ? /^[kmgt]i?b$/u.test(unit) : /存储|空间|\b(?:disk|storage|space)\b/iu.test(before))) ||
        /^\s*[kmgt]i?b\s+(?:free|available)\b/iu.test(after)
    case 'steps':
      return field.label.test(before) && (unit ? /^(?:steps?|步)$/u.test(unit) : /步数|\bsteps?\b/iu.test(before))
  }
}

/** A label and its value may occupy separate nodes in a single Android dump. */
function latestField(evidence: readonly EvidenceEntry[], field: TaskField) {
  for (let index = evidence.length - 1; index >= 0; index--) {
    const entry = evidence[index]
    if (entry.kind !== 'screen') continue
    const rows = clauses(entry.text)
    const values: Pick<Quantity, 'value' | 'unit'>[] = []
    for (const [position, row] of rows.entries()) {
      let numbers = fieldQuantities(row)
      const next = rows[position + 1]?.trim()
      if (!numbers.length && next && /^\d[\d,.]*(?:\s*(?:%|[kmgt]i?b|步|steps?))?$/iu.test(next)) {
        numbers = fieldQuantities(`${row} ${next}`)
      }
      for (const number of numbers) {
        if (labeledQuantity(field, number)) values.push({ value: number.value, unit: number.unit })
      }
    }
    if (values.length) return { index, values }
  }
}

function fieldMismatch(answer: string, fields: TaskField[], targets: ReturnType<typeof latestField>[]) {
  const seen = new Set<TaskField>()
  for (const part of clauses(answer)) {
    for (const quantity of fieldQuantities(part)) {
      const labels = fields.filter((field) => labeledQuantity(field, quantity))
      const candidates = fields.filter((field, index) =>
        (!labels.length || labels.includes(field)) &&
        targets[index]?.values.some(({ value, unit }) => value === quantity.value &&
          (!quantity.unit || quantity.unit === unit || field.kind === 'steps' && /^(?:steps?|步)$/u.test(quantity.unit))))
      if (!candidates.length) return true
      for (const field of candidates) seen.add(field)
    }
  }
  return seen.size < fields.length
}
