import type { AgentSession } from '../lib/agent'
import type { ChatSupplement, UserExchange } from '../lib/chatInteraction'

const EXCHANGE_TIMEOUT_MS = 15 * 60 * 1000

/** Derive the request from persisted identities. Re-rendering or reloading must
 * neither create a new question nor extend the original deadline. */
export function currentExchange(session: AgentSession): UserExchange | undefined {
  const takeover = session.status === 'awaiting_takeover'
  if (!takeover && session.status !== 'awaiting_review') return
  const turn = session.turns.at(-1)
  if (!turn || turn.exchangeOutcome || turn.taskId !== session.taskId || turn.runId !== session.currentRunId) return
  const event = session.events.findLast((candidate) => candidate.type === 'status_change')
  if (event?.type !== 'status_change' || event.status !== session.status ||
      event.runId !== session.currentRunId || event.taskId !== session.taskId) return
  const action = turn.action
  if (takeover && action.action !== 'take_over') return
  if (!takeover && (action.action !== 'interact' || event.reviewKind !== 'answer')) return
  const options = action.action === 'interact' && Array.isArray(action.options)
    ? action.options.filter((option) => typeof option === 'string' && option.trim())
    : undefined
  return {
    id: `${session.id}:${session.currentRunId ?? session.taskId}:${turn.id}`,
    kind: takeover ? 'takeover' : 'question',
    message: event.message || (action.action === 'interact' || action.action === 'take_over' ? action.message : turn.preview),
    ...(options?.length ? { options } : {}),
    expiresAt: event.createdAt + EXCHANGE_TIMEOUT_MS,
  }
}

export function taskSupplements(session: AgentSession): ChatSupplement[] {
  const items: ChatSupplement[] = []
  for (const message of session.messages) {
    if (message.taskId === session.taskId && message.role === 'user' && message.supplement) {
      items.push({ id: message.id, message: message.content, ...message.supplement })
    }
  }
  return items
}

/** A message is applied only once the runner actually consumes it. Keep unused
 * messages visible in the transcript but out of future prompts and resumes. */
export function settleSupplements(session: AgentSession, runId: string, applied?: { ids: readonly string[]; step: number }) {
  const settled = new Set<string>()
  for (const message of session.messages) {
    if (message.runId !== runId || message.supplement?.status !== 'received') continue
    if (applied && !applied.ids.includes(message.id)) continue
    message.supplement = applied ? { status: 'applied', step: applied.step } : { status: 'unapplied' }
    settled.add(message.id)
  }
  if (settled.size) {
    session.pendingUserMessages = session.pendingUserMessages.filter(({ id }) => !settled.has(id))
  }
  return settled.size
}

export type QueueItem = {
  id: string
  kind: 'task' | 'supplement'
  message: string
  held?: boolean
  review?: boolean
}

export type ChatQueue = {
  verifyQueue?: boolean
  setVerifyQueue?: (enabled: boolean) => void
  items: QueueItem[]
  hold(item: QueueItem): boolean
  edit(item: QueueItem, message: string): boolean
  withdraw(item: QueueItem): boolean
}

/** Update all three representations together. A model request owns its input
 * as soon as it starts, before the runner publishes a successful plan. */
export function updatePendingSupplement(
  session: AgentSession,
  item: QueueItem,
  dispatched: ReadonlySet<string>,
  replacement?: string,
) {
  if (dispatched.has(item.id) || session.status !== 'running') return false
  const entry = session.messages.find((message) => message.id === item.id)
  const pending = session.pendingUserMessages.find((message) => message.id === item.id)
  if (!entry || !pending || entry.taskId !== session.taskId || entry.runId !== session.currentRunId ||
      entry.supplement?.status !== 'received' || entry.content !== item.message || pending.message !== item.message) return false
  if (replacement === undefined) {
    session.pendingUserMessages = session.pendingUserMessages.filter(({ id }) => id !== item.id)
    session.messages = session.messages.filter(({ id }) => id !== item.id)
    session.events = session.events.filter((event) => event.type !== 'user_message' || event.messageId !== item.id)
  } else {
    entry.content = replacement
    pending.message = replacement
    for (const event of session.events) {
      if (event.type === 'user_message' && event.messageId === item.id) event.message = replacement
    }
  }
  session.updatedAt = Date.now()
  return true
}
