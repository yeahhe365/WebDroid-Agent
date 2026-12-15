import type { AgentThread, AgentTurn } from './agentThread'
import type { AgentConversationMessage } from './openAiTypes'

export type InteractionStreamItem =
  | {
      type: 'message'
      id: string
      message: AgentConversationMessage
    }
  | {
      type: 'step'
      id: string
      turn: AgentTurn
    }

export function buildInteractionStream(thread: AgentThread): InteractionStreamItem[] {
  if (thread.events.length === 0 && thread.turns.length === 0) {
    return thread.messages.map(messageToItem)
  }

  const items: InteractionStreamItem[] = []
  const messagesById = new Map(thread.messages.map((message) => [message.id, message]))
  const turnsById = new Map(thread.turns.map((turn) => [turn.id, turn]))
  const mirroredObservationResults = new Set(
    thread.turns
      .map((turn) => turn.executionResult?.trim())
      .filter((result): result is string => Boolean(result)),
  )
  const seenMessageIds = new Set<string>()
  const seenTurnIds = new Set<string>()

  const pushMessage = (message: AgentConversationMessage) => {
    if (seenMessageIds.has(message.id)) {
      return
    }
    items.push(messageToItem(message))
    seenMessageIds.add(message.id)
  }

  const pushStep = (turn: AgentTurn) => {
    if (seenTurnIds.has(turn.id)) {
      return
    }
    items.push(stepToItem(turn))
    seenTurnIds.add(turn.id)
  }

  for (const event of thread.events) {
    if (event.type === 'user_message') {
      pushMessage(
        messagesById.get(event.messageId) ?? {
          id: event.messageId,
          role: 'user',
          content: event.message,
        },
      )
      continue
    }

    if (event.type === 'assistant_action') {
      const turn = turnsById.get(event.turnId)
      if (turn) {
        pushStep(turn)
      }
      continue
    }

    if (event.type === 'assistant_message') {
      pushMessage(
        messagesById.get(event.messageId) ?? {
          id: event.messageId,
          role: 'assistant',
          content: event.message,
        },
      )
    }
  }

  // The store retains a shorter tail of events than messages and turns. Only
  // the tail has a precise cross-stream order. Rebuild the older prefix in
  // message order, using each turn's recorded request to attach its steps.
  const earlierTurns = thread.turns.filter((turn) => !seenTurnIds.has(turn.id))
  const prefix: InteractionStreamItem[] = []
  let inEventTail = false
  let index = 0
  for (const message of thread.messages) {
    if (seenMessageIds.has(message.id)) {
      inEventTail = true
      continue
    }
    if (message.role === 'observation' && mirroredObservationResults.has(message.content.trim())) {
      continue
    }
    // Legacy observations can also be appended without a matching event.
    if (inEventTail) {
      pushMessage(message)
      continue
    }
    prefix.push(messageToItem(message))
    if (message.role !== 'user') {
      continue
    }
    while (index < earlierTurns.length) {
      const turn = earlierTurns[index]
      if (turn.latestUserMessage && turn.latestUserMessage !== message.content.trim()) {
        break
      }
      prefix.push(stepToItem(turn))
      index += 1
      if (turn.action.action === 'done') {
        break
      }
    }
  }
  if (prefix.length === 0 && earlierTurns.length === 0) {
    return items
  }
  return [...prefix, ...earlierTurns.slice(index).map(stepToItem), ...items]
}

function stepToItem(turn: AgentTurn): InteractionStreamItem {
  return { type: 'step', id: `step-${turn.id}`, turn }
}

function messageToItem(message: AgentConversationMessage): InteractionStreamItem {
  return {
    type: 'message',
    id: `message-${message.id}`,
    message,
  }
}
