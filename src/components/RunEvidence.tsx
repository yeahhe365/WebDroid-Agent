import type { AgentThread, AgentTurn } from '../lib/agentThread'
import type { AnswerReview } from '../lib/answerReview'
import { APP_COPY, type Locale } from '../lib/appCopy'
import { groupChatItems } from '../lib/chatRun'
import type { EvidenceSource } from '../lib/evidenceLedger'
import { buildInteractionStream } from '../lib/interactionStream'
import { useAppLocale } from './AppContext'

type RunEvidenceProps = {
  turns: readonly AgentTurn[]
  thread?: AgentThread | null
  runId?: string
  onOpenRunLog: (runId?: string, sourceStep?: number) => void
}

const text = {
  'zh-CN': {
    title: '目标进度',
    count: (verified: number, pending: number) => `已核对 ${verified} 项${pending ? ` · ${pending} 项待核实` : ''}`,
    review: '回答核对', verified: '已核对', pending: '待核实',
    source: '查看来源步骤', step: (step: number) => `第 ${step} 步`,
    screen: '屏幕', app: '应用',
  },
  'en-US': {
    title: 'Goal progress',
    count: (verified: number, pending: number) => `${verified} verified${pending ? ` · ${pending} pending` : ''}`,
    review: 'Answer check', verified: 'Verified', pending: 'Needs review',
    source: 'Open source step', step: (step: number) => `Step ${step}`,
    screen: 'Screen', app: 'App',
  },
}

// A source can refer to an earlier run of the same task. Never resolve it
// against the thread's current task, which may have changed since this run.
function sourceRunId(thread: AgentThread | null | undefined, runId: string | undefined, turns: readonly AgentTurn[], step: number) {
  if (!thread || !runId || turns.some((turn) => turn.index === step)) return runId
  const last = turns.at(-1)
  const taskId = last?.taskId ?? thread.runs?.find((run) => run.runId === runId)?.taskId
  if (!taskId || (last && step > last.index)) return runId
  const turn = thread.turns.find((item) => item.taskId === taskId && item.index === step)
  if (!turn || turn.runId) return turn?.runId ?? runId
  const group = groupChatItems(buildInteractionStream(thread)).find((item) =>
    item.type === 'run' && item.turns.includes(turn))
  return group?.type === 'run' ? group.runId : runId
}

function progressSnapshot({ turns, thread, runId }: RunEvidenceProps) {
  const snapshot = turns.findLast((turn) => turn.progress)?.progress
  if (snapshot || !thread || !runId) return snapshot ?? []
  // The first observation of a resumed run may still be in flight. Limit
  // carryover to turns before this block, even if later runs already exist.
  const first = turns[0]
  const record = thread.runs?.find((run) => run.runId === runId)
  const taskId = first?.taskId ?? record?.taskId
  if (!taskId) return []
  return thread.turns.findLast((turn) => turn.taskId === taskId && turn.progress &&
    (first ? turn.index < first.index : record && turn.createdAt < record.startedAt))?.progress ?? []
}

export function RunEvidence(props: RunEvidenceProps) {
  const { turns, thread, runId, onOpenRunLog } = props
  const locale = useAppLocale('en-US')
  const copy = text[locale]
  const progress = [...new Map(progressSnapshot(props).map((item) => [item.id, item])).values()]
  const verified = progress.filter((item) => item.source).length
  const review = turns.findLast((turn) => turn.review)?.review

  function renderSource(source: EvidenceSource) {
    const label = [copy.step(source.step), source.app, copy[source.kind]].filter(Boolean).join(' · ')
    return (
      <button
        type="button"
        className="run-progress-source-link"
        key={`${source.step}-${source.app ?? ''}-${source.kind}`}
        aria-label={`${copy.source} · ${label}`}
        onClick={() => onOpenRunLog(sourceRunId(thread, runId, turns, source.step), source.step)}
      >
        {label}
      </button>
    )
  }

  return (
    <>
      {progress.length > 0 ? (
        <section className="run-progress-goals" aria-label={copy.title}>
          <div className="run-progress-goals-header">
            <strong>{copy.title}</strong>
            <span>{copy.count(verified, progress.length - verified)}</span>
          </div>
          <ul className="run-progress-goals-list">
            {progress.map(({ id, label, source }) => (
              <li key={id} className={source ? 'is-verified' : 'is-unverified'}>
                <span className="run-progress-goal-indicator" aria-hidden="true" />
                <span className="run-progress-goal-label">{label}</span>
                {source ? renderSource(source) : <span className="run-progress-goal-pending">{copy.pending}</span>}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {review ? (
        <section className={`run-progress-answer-review ${review.verified ? 'is-verified' : 'is-unverified'}`} aria-label={copy.review}>
          <strong>{copy.review}</strong>
          <span>{review.verified ? copy.verified : copy.pending}</span>
          {review.reason ? <span>{reviewReasonLabel(review.reason, locale)}</span> : null}
          {review.sources.map(renderSource)}
        </section>
      ) : null}
    </>
  )
}

function reviewReasonLabel(reason: NonNullable<AnswerReview['reason']>, locale: Locale) {
  const english: Record<NonNullable<AnswerReview['reason']>, string> = {
    limit: 'A limit was reached.', unmatched: 'Some claims lack matching screen evidence.',
    misaligned: APP_COPY['en-US'].reviewMisaligned,
    no_effect: 'The run did not make progress.', incomplete: 'The answer reports an incomplete result.',
    unchecked: 'No checkable claims were found.',
  }
  const chinese: Record<NonNullable<AnswerReview['reason']>, string> = {
    limit: '运行遇到限制。', unmatched: '部分结论缺少匹配的屏幕依据。',
    misaligned: APP_COPY['zh-CN'].reviewMisaligned,
    no_effect: '本轮没有取得进展。', incomplete: '回答说明任务尚未完成。',
    unchecked: '没有可核对的内容。',
  }
  return (locale === 'zh-CN' ? chinese : english)[reason]
}
