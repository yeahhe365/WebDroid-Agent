/** Explicit delivery intent for a message sent during a run. */
export type ChatSubmissionMode = 'supplement' | 'queue'

export type ChatSupplement = {
  id: string
  message: string
  status: 'received' | 'applied' | 'unapplied'
  step?: number
}

/** A single outstanding user request. Each new request gets a fresh id. */
export type UserExchange = {
  id: string
  kind: 'question' | 'takeover'
  message: string
  options?: readonly string[]
  expiresAt?: number
}

export type ExchangeOutcome = 'answered' | 'handled' | 'skipped' | 'cancelled' | 'timeout'

/** False leaves the exchange pending and lets the user retry the same answer. */
export type ResolveExchange = (id: string, result: ExchangeOutcome, answer?: string) =>
  void | boolean | Promise<void | boolean>
