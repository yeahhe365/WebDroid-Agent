import { sensitiveCategory } from './sensitiveFilter'

export const AUTOMATIONS_KEY = 'webdroid.automations.v1'
export type TaskOutcome = 'done' | 'paused' | 'failed' | 'busy'
export type AutomationResult = {
  at: number
  manual: boolean
  total: number
  completed: number
  status: TaskOutcome | 'unfinished'
  reason?: 'expired' | 'unselected' | 'suspended'
  checkpoint?: { revision: number; threadId: string }
}
export type AutomationDraft = {
  title: string
  tasks: string[]
  repeat: 'manual' | 'daily' | 'weekly'
  time: string
  weekday: number
  deviceId: string
  deviceName: string
  enabled: boolean
}
export type Automation = AutomationDraft & {
  id: string
  revision: number
  armedAt?: number
  lastSlot?: string
  history: AutomationResult[]
}
export type AutomationError = 'storage' | 'changed' | 'invalid' | 'sensitive' | 'busy' | 'unsupported'

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function validateAutomation(plan: AutomationDraft): AutomationError | null {
  if (!isText(plan.title) || !Array.isArray(plan.tasks) || !plan.tasks.length ||
      !plan.tasks.every(isText) || !['manual', 'daily', 'weekly'].includes(plan.repeat) ||
      typeof plan.time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(plan.time) ||
      !Number.isInteger(plan.weekday) || plan.weekday < 0 || plan.weekday > 6 ||
      typeof plan.enabled !== 'boolean' || typeof plan.deviceId !== 'string' ||
      typeof plan.deviceName !== 'string' || (plan.enabled && (!isText(plan.deviceId) || plan.repeat === 'manual'))) {
    return 'invalid'
  }
  return [plan.title, ...plan.tasks].some(sensitiveCategory) ? 'sensitive' : null
}

function validRecord(plan: Automation) {
  return plan && isText(plan.id) && Number.isSafeInteger(plan.revision) && plan.revision > 0 &&
    (plan.armedAt === undefined || Number.isFinite(plan.armedAt)) &&
    (!('lastSlot' in plan) || isText(plan.lastSlot)) && !validateAutomation(plan) && Array.isArray(plan.history) &&
    plan.history.every((entry) => entry && Number.isFinite(entry.at) && typeof entry.manual === 'boolean' &&
      Number.isSafeInteger(entry.total) && Number.isSafeInteger(entry.completed) &&
      (!entry.reason || ['expired', 'unselected', 'suspended'].includes(entry.reason)) &&
      ['done', 'paused', 'failed', 'busy', 'unfinished'].includes(entry.status))
}

export function readAutomations(): Automation[] | null {
  try {
    const raw = localStorage.getItem(AUTOMATIONS_KEY)
    const list = raw === null ? [] : JSON.parse(raw)
    if (Array.isArray(list) && list.every(validRecord) && new Set(list.map(p => p.id)).size === list.length) return list
  } catch { /* Unavailable or unreadable storage must never be treated as an empty list. */ }
  return null
}

// Web Locks serialize read/modify/write across all tabs of this origin. Never
// dispatch a command until the occurrence has a durable, unique claim.
export async function updateAutomations(edit: (list: Automation[]) => AutomationError | void) {
  if (!navigator.locks?.request) return { error: 'unsupported' as const }
  return navigator.locks.request(AUTOMATIONS_KEY, () => {
    const list = readAutomations()
    if (!list) return { error: 'storage' as const }
    const error = edit(list)
    if (error) return { list, error }
    localStorage.setItem(AUTOMATIONS_KEY, JSON.stringify(list))
    return { list }
  }).catch(() => ({ error: 'storage' as const }))
}

export const boundPhone = (key: string) => /^sha256:[a-f0-9]{64}$/.test(key)

export function slotFor(plan: Automation, date: Date) {
  if (!plan.enabled || plan.repeat === 'manual' || !boundPhone(plan.deviceId) ||
    (plan.repeat === 'weekly' && date.getDay() !== plan.weekday)) return
  const time = `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
  if (time !== plan.time) return
  // Use local calendar time to avoid running twice when the clock goes back.
  const slot = `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}T${time}`
  if (slot !== plan.lastSlot) return slot
}

// Work in local calendar days so a DST change cannot move the scheduled hour.
export function nextOccurrence(plan: Automation, after = Date.now()) {
  if (!plan.enabled || !boundPhone(plan.deviceId)) return
  const [hours, minutes] = plan.time.split(':').map(Number)
  for (let day = 0; day <= 14; day++) {
    const date = new Date(after)
    date.setDate(date.getDate() + day)
    date.setHours(hours, minutes, 0, 0)
    if (date.getTime() > after && slotFor(plan, date)) return date
  }
}

export function checkpoint(plan: Automation, threadId: string) {
  const entry = plan.history[0]
  if (boundPhone(plan.deviceId) && entry?.status === 'paused' && entry.reason === 'suspended' &&
      entry.checkpoint?.revision === plan.revision && entry.checkpoint.threadId === threadId &&
      entry.total === plan.tasks.length && entry.completed > 0 && entry.completed < entry.total) return entry
}

export type AutomationInput = {
  deviceId?: string
  deviceName?: string
  threadId: string
  busy: boolean
  ready: boolean
  runAutomationTask: (message: string, canContinue: () => boolean) => Promise<TaskOutcome>
  stop: () => void
  onStart?: (manual: boolean) => void
}

export function canRun(plan: Automation, input: AutomationInput) {
  return Boolean(input.ready && !input.busy && input.deviceId && boundPhone(input.deviceId) && (!plan.deviceId || input.deviceId === plan.deviceId))
}
