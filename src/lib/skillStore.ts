import { memoryTerms } from './memoryIndex'
import { wrapUntrusted } from './untrusted'
import { sensitiveCategory } from './sensitiveFilter'
import { draftSkill, type DraftedSkill, type SkillRevision, type SkillStatus, type SkillText } from './skillDraft'
import { skillText, SKILL_HISTORY_LIMIT } from './skillExchange'
import { adoptedSkill, executedRoute, judgeSkillOutcome, type SkillRunResult } from './skillLearning'

/**
 * Skills the user has "learned": the recipes drafted from runs that worked.
 *
 * Stored locally, capped, deduplicated by title, and matched to a new task by
 * the same lexical scoring the memory store uses. A matched skill is shown to
 * the model as a suggestion inside `<untrusted>`, because its text came from a
 * screen (app names, labels) and must not read like our own instructions.
 */
const SKILLS_KEY = 'webdroid-agent-skills'
const PREFERENCES_KEY = 'webdroid-agent-skill-preferences'
export const MAX_SKILLS = 12
export const DEFAULT_SKILL_MATCH_LIMIT = 2
/** Below this share of the query's terms, a skill is not about this task. */
export const SKILL_MATCH_MIN_SHARE = 0.5

export type SkillStorage = Pick<Storage, 'getItem' | 'setItem'>
export type SkillPreferences = { learning: boolean; suggestions: boolean }

const listeners = new Set<() => void>()

export function subscribeSkills(listener: () => void) {
  listeners.add(listener)
  if (typeof window === 'undefined') return () => listeners.delete(listener)
  const changed = (event: StorageEvent) => {
    if (event.key === null || event.key === SKILLS_KEY || event.key === PREFERENCES_KEY) listener()
  }
  window.addEventListener('storage', changed)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', changed)
  }
}

export function loadSkillPreferences(storage?: SkillStorage): SkillPreferences {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(PREFERENCES_KEY)
    const value = raw ? JSON.parse(raw) : {}
    return { learning: value?.learning !== false, suggestions: value?.suggestions !== false }
  } catch {
    return { learning: false, suggestions: false }
  }
}

export function saveSkillPreferences(preferences: SkillPreferences, storage?: SkillStorage) {
  return saveValue(PREFERENCES_KEY, preferences, storage)
}

export function loadSkills(storage?: SkillStorage): DraftedSkill[] {
  return readSkills(storage, true) ?? []
}

// A failed read must not turn the next edit into a full-store replacement.
function readSkills(storage?: SkillStorage, recover = false) {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(SKILLS_KEY)
    if (raw === null) return []
    const entries: unknown = JSON.parse(raw)
    if (!Array.isArray(entries)) return null
    const skills = normalizeSkills(entries)
    return recover || skills.length === entries.length ? skills : null
  } catch {
    return null
  }
}

/** Returns false when the browser refused the write (quota / disabled storage). */
export function saveSkills(
  skills: readonly DraftedSkill[],
  storage?: SkillStorage,
): boolean {
  return saveValue(SKILLS_KEY, normalizeSkills(skills), storage)
}

function saveValue(key: string, data: unknown, storage?: SkillStorage) {
  try {
    const target = storage ?? globalThis.localStorage
    target.setItem(key, JSON.stringify(data))
  } catch {
    return false
  }
  for (const listener of listeners) listener()
  return true
}

export function setSkillStatus(id: string, status: SkillStatus, storage?: SkillStorage) {
  const skills = readSkills(storage)
  if (!skills) return false
  const skill = skills.find((candidate) => candidate.id === id)
  if (!skill) return false
  // After restoring a paused route, give it a fresh evaluation window.
  if (skill.status === 'paused' && status !== 'paused') skill.recent = []
  skill.status = status
  delete skill.autoPaused
  return saveSkills(skills, storage)
}

function sameRevision(current: DraftedSkill, original: DraftedSkill) {
  return current.id === original.id && current.version === original.version && current.createdAt === original.createdAt
}

export function deleteSkill(original: DraftedSkill, storage?: SkillStorage) {
  const skills = readSkills(storage)
  if (!skills) return false
  const kept = skills.filter((skill) => !sameRevision(skill, original))
  return kept.length === skills.length ? 'changed' : saveSkills(kept, storage)
}

/** Editing or restoring starts a new version. Only content travels between versions. */
export function commitSkill(content: SkillText, original?: DraftedSkill, storage?: SkillStorage) {
  const data = skillText(content)
  if (!data) return 'invalid'
  const skills = readSkills(storage)
  if (!skills) return 'error'
  const index = skills.findIndex((skill) => skill.id === original?.id)
  if (skills.some((skill, i) => i !== index && normalizeTitle(skill.title) === normalizeTitle(data.title))) return 'duplicate'
  const now = Date.now()
  if (original) {
    const current = skills[index]
    if (!current || !sameRevision(current, original)) return 'changed'
    const old = skillText(current)
    if (!old) return 'invalid'
    if (JSON.stringify(old) === JSON.stringify(data)) return 'saved'
    skills[index] = {
      id: current.id, createdAt: current.createdAt, source: current.source, ...data,
      version: (current.version ?? 1) + 1, status: 'paused',
      history: [{ ...old, replacedAt: now }, ...(current.history ?? [])].slice(0, SKILL_HISTORY_LIMIT),
    }
  } else {
    if (skills.length >= MAX_SKILLS) return 'full'
    const id = globalThis.crypto?.randomUUID?.() ?? `skill-${now}-${Math.random().toString(36).slice(2)}`
    skills.unshift({ ...data, id, createdAt: now, version: 1, status: 'paused' })
  }
  return saveSkills(skills, storage) ? 'saved' : 'error'
}

/** Adds or replaces a skill with the same title, newest first, capped. */
export function upsertSkill(
  skills: readonly DraftedSkill[],
  skill: DraftedSkill,
): DraftedSkill[] {
  const rest = normalizeSkills(skills).filter(
    (candidate) => normalizeTitle(candidate.title) !== normalizeTitle(skill.title),
  )
  return [skill, ...rest].slice(0, MAX_SKILLS)
}

/**
 * Skills that plausibly apply to `task`. Ranked by how much of the task they
 * cover, so a skill drafted from "打开设置进入 Wi-Fi" does not fire for every
 * task that mentions 设置.
 */
export function matchSkills(
  skills: readonly DraftedSkill[],
  task: string,
  limit = DEFAULT_SKILL_MATCH_LIMIT,
): DraftedSkill[] {
  const queryTerms = new Set(memoryTerms(task).filter((term) => term.length > 1))
  if (queryTerms.size === 0) {
    return []
  }
  const scored = skills
    .filter((skill) => skill.status !== 'paused')
    .map((skill) => {
      const skillTerms = new Set(
        memoryTerms(`${skill.title} ${skill.whenToUse}`).filter((term) => term.length > 1),
      )
      let matched = 0
      for (const term of queryTerms) {
        if (skillTerms.has(term)) {
          matched += 1
        }
      }
      return { skill, score: matched / queryTerms.size }
    })
    .filter((candidate) => candidate.score >= SKILL_MATCH_MIN_SHARE)
    .sort((a, b) =>
      b.score - a.score ||
      Number(b.skill.status === 'enabled') - Number(a.skill.status === 'enabled') ||
      b.skill.createdAt - a.skill.createdAt,
    )
  return scored.slice(0, Math.max(0, limit)).map((candidate) => candidate.skill)
}

/** Prompt block listing the matched skills, or null when there are none. */
export function formatSkillsForPrompt(skills: readonly DraftedSkill[]): string | null {
  const body = skills
    .filter((skill) => skill.status !== 'paused')
    .map((skill) => `- ${skill.title}\n${indent(skill.steps)}`)
    .join('\n')
  if (!body) return null
  return [
    '<skills>',
    'The following locally saved recipes are suggestions. Verify each step against the current screen.',
    wrapUntrusted(body),
    '</skills>',
  ].join('\n')
}

function indent(steps: readonly string[]) {
  return steps.map((step, index) => `  ${index + 1}. ${step}`).join('\n')
}

function normalizeTitle(title: string) {
  return title.trim().toLowerCase()
}

function normalizeSkills(value: unknown): DraftedSkill[] {
  if (!Array.isArray(value)) {
    return []
  }
  const skills: DraftedSkill[] = []
  for (const candidate of value) {
    const skill = normalizeSkill(candidate)
    if (!skill) {
      continue
    }
    if (skills.some((existing) => existing.id === skill.id || normalizeTitle(existing.title) === normalizeTitle(skill.title))) {
      continue
    }
    skills.push(skill)
    if (skills.length >= MAX_SKILLS) {
      break
    }
  }
  return skills
}

function normalizeSkill(value: unknown): DraftedSkill | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const record = value as Record<string, unknown>
  const title = typeof record.title === 'string' ? record.title.trim() : ''
  const steps = Array.isArray(record.steps)
    ? record.steps.filter((step): step is string => typeof step === 'string' && step.trim() !== '')
    : []
  const whenToUse = typeof record.whenToUse === 'string' ? record.whenToUse : title
  const app = typeof record.app === 'string' ? record.app : undefined
  if (!title || steps.length === 0 || sensitiveCategory(title) || sensitiveCategory(whenToUse) ||
    (app && sensitiveCategory(app)) || steps.some(sensitiveCategory)) {
    return null
  }
  const history: SkillRevision[] = []
  if (Array.isArray(record.history)) {
    for (const entry of record.history.slice(0, SKILL_HISTORY_LIMIT)) {
      const content = skillText(entry)
      if (content && Number.isFinite(entry.replacedAt)) history.push({ ...content, replacedAt: entry.replacedAt })
    }
  }
  const source = record.source as Partial<NonNullable<DraftedSkill['source']>> | null
  const last = record.lastSuggestion as Partial<NonNullable<DraftedSkill['lastSuggestion']>> | null
  const status = record.status === 'enabled' || record.status === 'paused' ? record.status : 'trial'
  return {
    id: typeof record.id === 'string' && record.id ? record.id : `skill-${title}`,
    ...(typeof record.version === 'number' && Number.isSafeInteger(record.version) && record.version > 0 && { version: record.version }),
    ...(history.length && { history }),
    title,
    whenToUse,
    steps,
    ...(app ? { app } : {}),
    createdAt: typeof record.createdAt === 'number' ? record.createdAt : 0,
    status,
    ...(status === 'paused' && record.autoPaused === true && { autoPaused: true }),
    ...(Array.isArray(record.recent) && {
      recent: record.recent.filter((value) => value === 'success' || value === 'failure').slice(0, 3),
    }),
    ...(typeof source?.threadId === 'string' && {
      source: { threadId: source.threadId, ...(typeof source.runId === 'string' && { runId: source.runId }) },
    }),
    ...(typeof last?.at === 'number' && typeof last.adopted === 'boolean' && {
      lastSuggestion: { at: last.at, adopted: last.adopted, ...(typeof last.runId === 'string' && { runId: last.runId }) },
    }),
  }
}

export type SkillRun = { id: string; task: string; suggested: DraftedSkill[]; createdAt: number }
const activeRuns = new WeakMap<SkillRun, SkillPreferences>()

/** Starts an observational trial. Trial suggestions are eligible but never auto-run. */
export function beginSkillRun(
  task: string,
  runId = `run-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  storage?: SkillStorage,
) {
  const prefs = loadSkillPreferences(storage)
  const skills = prefs.suggestions ? readSkills(storage) ?? [] : []
  const suggested = matchSkills(skills, task)
  const run = { id: runId, task, suggested, createdAt: Date.now() }
  activeRuns.set(run, prefs)
  if (prefs.learning && suggested.length) {
    for (const skill of suggested) {
      skill.lastSuggestion = { at: run.createdAt, adopted: false, runId }
    }
    saveSkills(skills, storage)
  }
  return run
}

/**
 * Records only attributable, verifiable outcomes. Routes must be executed target
 * sequences, not model output or summary prose. Low confidence never changes score.
 */
export function finishSkillRun(
  run: SkillRun,
  result: SkillRunResult,
  options: { threadId: string; verified?: boolean; storage?: SkillStorage },
) {
  const empty = { drafted: null, adopted: [], paused: [] }
  const preferencesAtStart = activeRuns.get(run)
  activeRuns.delete(run)
  if (!preferencesAtStart?.learning || !loadSkillPreferences(options.storage).learning) return empty
  const current = readSkills(options.storage)
  if (!current) return empty
  const route = executedRoute(result)
  const outcome = judgeSkillOutcome(result, options.verified === true)
  // A route may stall before its last step. A successful alternative path
  // cannot promote a suggestion that was only partially followed.
  const adopted = adoptedSkill(run.suggested, route.steps, outcome === 'success')
  const actualRunId = result.steps.find((step) => step.runId)?.runId ?? run.id
  const statusResult: { drafted: DraftedSkill | null; adopted: DraftedSkill[]; paused: DraftedSkill[] } = {
    drafted: null,
    adopted: [],
    paused: [],
  }
  const updated = current.map((skill) => {
    if (!run.suggested.some((suggested) => suggested.id === skill.id)) return skill
    if (skill.status === 'paused' || skill.lastSuggestion?.runId !== run.id) return skill
    const lastSuggestion = {
      at: run.createdAt,
      adopted: adopted?.id === skill.id,
      runId: actualRunId,
    }
    if (!outcome || !lastSuggestion.adopted || (outcome === 'success' && !route.complete)) {
      return { ...skill, lastSuggestion }
    }
    const recent = [outcome, ...(skill.recent ?? [])].slice(0, 3)
    const autoPaused = recent.length === 3 && recent.filter((value) => value === 'failure').length >= 2
    const status: SkillStatus = autoPaused ? 'paused' : outcome === 'success' ? 'enabled' : (skill.status ?? 'trial')
    const next = { ...skill, lastSuggestion, recent, status, ...(autoPaused && { autoPaused: true }) }
    if (autoPaused) statusResult.paused.push(next)
    else statusResult.adopted.push(next)
    return next
  })
  // Quoting a number already on screen does not prove the route worked.
  // Reuse the same outcome gate for learning and scoring, including no-effect checks.
  if (!adopted && outcome === 'success' && route.complete) {
    const drafted = draftSkill({
      task: run.task,
      steps: route.steps,
      source: { threadId: options.threadId, runId: actualRunId },
    })
    // Keep the original source, pause state and scores. A late completion must
    // also respect a deletion made while this suggestion was in flight.
    if (drafted && ![...current, ...run.suggested].some((skill) => normalizeTitle(skill.title) === normalizeTitle(drafted.title))) {
      // User-managed skills and their revision histories cannot be silently evicted.
      const replaceable = updated.findLastIndex((skill) => !skill.version)
      if (updated.length < MAX_SKILLS || replaceable >= 0) {
        if (updated.length >= MAX_SKILLS) updated.splice(replaceable, 1)
        updated.unshift(drafted)
        statusResult.drafted = drafted
      }
    }
  }
  if (!statusResult.drafted && !updated.some((skill, index) => skill !== current[index])) return empty
  return saveSkills(updated, options.storage) ? statusResult : empty
}
