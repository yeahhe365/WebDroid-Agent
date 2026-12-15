import type { AgentThread } from './agentThread'

/** Messages and records that belong to the task currently being run. */
export function taskMessages(thread: AgentThread) {
  return thread.messages.filter((message) =>
    message.taskId === thread.taskId && message.supplement?.status !== 'unapplied')
}

export function taskTurns(thread: AgentThread) {
  return thread.turns.filter((turn) => turn.taskId === thread.taskId)
}

export function taskScreenshotReferences(thread: AgentThread) {
  return (thread.screenshotReferences ?? []).filter((reference) => reference.taskId === thread.taskId)
}
