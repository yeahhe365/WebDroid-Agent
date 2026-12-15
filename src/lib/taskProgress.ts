import type { ActionProgress } from './actionTypes'
import type { EvidenceLedger, EvidenceSource } from './evidenceLedger'
import { containsSensitiveData } from './sensitiveFilter'
import { wrapUntrusted } from './untrusted'

export type TaskProgressItem = {
  id: string
  label: string
  /** Only attached after the reported excerpt was found in a device observation. */
  source?: EvidenceSource
}

export function updateTaskProgress(
  items: Map<string, TaskProgressItem>, proposal: ActionProgress | undefined, ledger: EvidenceLedger,
) {
  if (proposal && !containsSensitiveData(proposal.id) && !containsSensitiveData(proposal.label)) {
    const { id, label, evidence, step } = proposal
    const prior = items.get(id)
    const source = ledger.verifyProgress(evidence, step) ??
      (prior?.label === label && !evidence ? prior.source : undefined)
    items.delete(id)
    items.set(id, { id, label, ...(source ? { source } : {}) })
    if (items.size > 64) items.delete(items.keys().next().value!)
  }
  return [...items.values()]
}

export function formatTaskProgress(items: readonly TaskProgressItem[]) {
  const recent = items.slice(-12).map(({ id, label, source }) => ({
    id, label, observedAtStep: source?.step ?? null,
  }))
  return `<task_progress>\n${wrapUntrusted(JSON.stringify(recent))}\n</task_progress>`
}
