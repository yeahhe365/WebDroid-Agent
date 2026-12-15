import {
  AlertTriangle,
  Check,
  CreditCard,
  Flag,
  Hand,
  LogIn,
  MessageSquare,
  Pause,
  ShieldAlert,
  ShieldX,
  XCircle,
} from 'lucide-react'
import { useEffect, useId, useRef, useState, type FormEvent } from 'react'
import type { TakeOverKind } from '../lib/actionTypes'
import type { ExchangeOutcome, ResolveExchange, UserExchange } from '../lib/chatInteraction'
import type { AgentThreadStatus, ReviewKind } from '../lib/agentThread'
import { APP_COPY, type AppCopy } from '../lib/appCopy'
import type { FailureClass } from '../lib/failureTaxonomy'
import { needsYouKind, type NeedsYouKind } from '../lib/needsYou'
import { useAppCopy } from './AppContext'
import { Button } from './primitives'

type NeedsYouCardProps = {
  exchange?: UserExchange
  failureClass?: FailureClass
  message?: string
  onAnswer?: () => void
  onContinue: (message: string) => void
  onOpenRunLog: () => void
  onResolveExchange?: ResolveExchange
  onResume?: () => void
  status: AgentThreadStatus
  takeoverKind?: TakeOverKind
  reviewKind?: ReviewKind
}

export function NeedsYouCard({
  exchange,
  failureClass,
  message,
  onAnswer,
  onContinue,
  onOpenRunLog,
  onResolveExchange,
  onResume,
  status,
  takeoverKind,
  reviewKind,
}: NeedsYouCardProps) {
  const copy = useAppCopy()
  if (exchange) {
    return (
      <ExchangeCard
        exchange={exchange}
        onResolveExchange={onResolveExchange}
      />
    )
  }
  const kind = needsYouKind(status, failureClass, message, takeoverKind, reviewKind)
  if (!kind) {
    return null
  }

  const unknownWrite = failureClass === 'device_write_unknown'
  const logOnly = unknownWrite || kind === 'blocked'
  const view = unknownWrite ? {
    eyebrow: copy.sessionStatusAwaitingReview,
    title: copy.needsYouUnknownWriteTitle,
    body: copy.needsYouUnknownWriteBody,
    icon: AlertTriangle,
  } : needsYouView(kind, copy, message)
  const Icon = view.icon
  const primaryLabel = logOnly
    ? copy.needsYouBlockedAction
    : status === 'paused' && onResume
      ? copy.needsYouResumeRun
      : needsYouPrimaryLabel(kind, copy)
  // A regular chat submission starts a fresh task and clears the previous evidence.
  const primaryAction = logOnly
    ? onOpenRunLog
    : kind === 'answer'
      ? onAnswer
      : onResume ?? (() => onContinue(needsYouActionMessage(kind, copy)))

  return (
    <article className={`needs-you-card ${kind}`} aria-label={view.title}>
      <div className="needs-you-head">
        <span className="needs-you-icon" aria-hidden="true">
          <Icon size={17} />
        </span>
        <div className="needs-you-heading">
          {view.eyebrow === view.title ? null : (
            <span className="needs-you-eyebrow">{view.eyebrow}</span>
          )}
          <h3>{view.title}</h3>
        </div>
      </div>
      <p className="needs-you-body">{view.body}</p>
      <div className="needs-you-actions">
        <Button variant="primary" size="sm" disabled={!primaryAction} onClick={primaryAction}>
          {primaryLabel}
        </Button>
        {logOnly ? null : (
          <button type="button" className="needs-you-link" onClick={onOpenRunLog}>
            {copy.needsYouViewProcess}
          </button>
        )}
      </div>
    </article>
  )
}

function ExchangeCard({
  exchange,
  onResolveExchange,
}: {
  exchange: UserExchange
  onResolveExchange?: ResolveExchange
}) {
  const copy = useAppCopy()
  const answerId = useId()
  const answerRef = useRef<HTMLTextAreaElement | null>(null)
  const expiredRef = useRef(false)
  const resolvedRef = useRef(false)
  const resolutionAttemptRef = useRef(0)
  const exchangeIdRef = useRef(exchange.id)
  const onResolveExchangeRef = useRef(onResolveExchange)
  const [answer, setAnswer] = useState('')
  const [expired, setExpired] = useState(false)

  useEffect(() => {
    onResolveExchangeRef.current = onResolveExchange
  }, [onResolveExchange])

  useEffect(() => {
    exchangeIdRef.current = exchange.id
    expiredRef.current = false
    resolvedRef.current = false
    resolutionAttemptRef.current += 1
    if (exchange.expiresAt === undefined) return
    const delay = Math.max(0, exchange.expiresAt - Date.now())
    const timeout = window.setTimeout(() => {
      if (expiredRef.current || resolvedRef.current) return
      expiredRef.current = true
      setExpired(true)
      onResolveExchangeRef.current?.(exchange.id, 'timeout')
    }, Math.min(delay, 2_147_483_647))
    return () => window.clearTimeout(timeout)
  }, [exchange.id, exchange.expiresAt])

  const resolve = (outcome: ExchangeOutcome, value?: string) => {
    if (expiredRef.current || resolvedRef.current) return
    resolvedRef.current = true
    const attempt = ++resolutionAttemptRef.current
    const settle = (accepted: boolean) => {
      // A delayed result from the previous exchange must never unlock the new
      // card. This also prevents a rejected B-phone click from consuming the
      // exchange after the user has switched back to phone A.
      if (resolutionAttemptRef.current !== attempt || exchangeIdRef.current !== exchange.id) return
      if (!accepted) resolvedRef.current = false
    }
    try {
      const result = onResolveExchangeRef.current?.(exchange.id, outcome, value)
      if (typeof result === 'object' && result !== null) {
        void Promise.resolve(result).then((resolved) => settle(resolved !== false), () => settle(false))
      } else {
        settle(result !== false)
      }
    } catch {
      settle(false)
    }
  }

  const submitAnswer = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = answer.trim()
    if (!trimmed || expired) return
    resolve('answered', trimmed)
  }

  const title = exchange.kind === 'question' ? copy.needsYouAnswerTitle : copy.exchangeTakeoverTitle
  const body = exchange.message.trim() || (
    exchange.kind === 'question' ? copy.needsYouAnswerBody : copy.exchangeTakeoverBody
  )

  return (
    <article className={`needs-you-card exchange-card exchange-${exchange.kind}`} aria-label={title}>
      <div className="needs-you-head">
        <span className="needs-you-icon" aria-hidden="true">
          {exchange.kind === 'question' ? <MessageSquare size={17} /> : <Hand size={17} />}
        </span>
        <div className="needs-you-heading">
          <span className="needs-you-eyebrow">
            {exchange.kind === 'question' ? copy.sessionStatusAwaitingReview : copy.sessionStatusAwaitingTakeover}
          </span>
          <h3>{title}</h3>
        </div>
      </div>
      <p className="needs-you-body">{body}</p>
      {exchange.kind === 'question' ? (
        <form className="exchange-answer-form" onSubmit={submitAnswer}>
          {exchange.options?.length ? (
            <div className="exchange-options" aria-label={copy.needsYouAnswerTitle}>
              {exchange.options.map((option, index) => (
                <button
                  className="exchange-option"
                  disabled={expired || !onResolveExchange}
                  key={`${index}-${option}`}
                  onClick={() => {
                    setAnswer(option)
                    answerRef.current?.focus()
                  }}
                  type="button"
                >
                  {option}
                </button>
              ))}
            </div>
          ) : null}
          <label className="exchange-answer-label" htmlFor={answerId}>{copy.exchangeAnswerLabel}</label>
          <textarea
            id={answerId}
            ref={answerRef}
            className="exchange-answer-input"
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            placeholder={copy.exchangeAnswerPlaceholder}
            disabled={expired || !onResolveExchange}
            rows={2}
          />
          <div className="needs-you-actions exchange-actions">
            <Button variant="primary" size="sm" type="submit" disabled={!answer.trim() || expired || !onResolveExchange}>
              <Check size={15} />
              {copy.exchangeSubmitAnswer}
            </Button>
            {onResolveExchange ? (
              <button type="button" className="needs-you-link" disabled={expired} onClick={() => resolve('skipped')}>
                {copy.exchangeSkipped}
              </button>
            ) : null}
          </div>
        </form>
      ) : (
        <div className="needs-you-actions exchange-actions">
          <Button variant="primary" size="sm" disabled={expired || !onResolveExchange} onClick={() => resolve('handled')}>
            <Check size={15} />
            {copy.exchangeHandled}
          </Button>
          {onResolveExchange ? (
            <>
              <button type="button" className="needs-you-link" disabled={expired} onClick={() => resolve('skipped')}>
                {copy.exchangeSkipped}
              </button>
              <button type="button" className="needs-you-link" disabled={expired} onClick={() => resolve('cancelled')}>
                {copy.exchangeCancelled}
              </button>
            </>
          ) : null}
        </div>
      )}
      <p className="exchange-timeout-note" role={expired ? 'status' : undefined}>
        {expired ? copy.exchangeTimedOut : exchange.expiresAt ? copy.exchangeWillTimeout : ''}
      </p>
    </article>
  )
}

// The run controller records these as the thread's status message when the user
// pauses or stops. They only repeat the card's title, so they must not shadow the
// card's own guidance. Compared across locales because a restored thread keeps the
// language it was saved in.
const GENERIC_STATUS_MESSAGES: ReadonlySet<string> = new Set(
  Object.values(APP_COPY).flatMap((localeCopy) => [localeCopy.runPaused, localeCopy.runStopped]),
)

function needsYouView(kind: NeedsYouKind, copy: AppCopy, message?: string) {
  const trimmed = message?.trim()
  const fallback = trimmed && !GENERIC_STATUS_MESSAGES.has(trimmed) ? trimmed : undefined
  switch (kind) {
    case 'login':
      return {
        eyebrow: copy.sessionStatusAwaitingTakeover,
        title: copy.needsYouLoginTitle,
        body: fallback || copy.needsYouLoginBody,
        icon: LogIn,
      }
    case 'captcha':
      return {
        eyebrow: copy.sessionStatusAwaitingTakeover,
        title: copy.needsYouCaptchaTitle,
        body: fallback || copy.needsYouCaptchaBody,
        icon: ShieldAlert,
      }
    case 'payment':
      return {
        eyebrow: copy.sessionStatusAwaitingTakeover,
        title: copy.needsYouPaymentTitle,
        body: fallback || copy.needsYouPaymentBody,
        icon: CreditCard,
      }
    case 'takeover':
      return {
        eyebrow: copy.sessionStatusAwaitingTakeover,
        title: copy.needsYouTakeoverTitle,
        body: fallback || copy.needsYouTakeoverBody,
        icon: Hand,
      }
    case 'max_steps':
      return {
        eyebrow: copy.sessionStatusAwaitingReview,
        title: copy.needsYouMaxStepsTitle,
        body: fallback || copy.needsYouMaxStepsBody,
        icon: Flag,
      }
    case 'limit':
      return {
        eyebrow: copy.sessionStatusAwaitingReview,
        title: copy.needsYouLimitTitle,
        body: fallback || copy.needsYouLimitBody,
        icon: AlertTriangle,
      }
    case 'blocked':
      return {
        eyebrow: copy.sessionStatusAwaitingReview,
        title: copy.needsYouBlockedTitle,
        body: fallback || copy.needsYouBlockedBody,
        icon: ShieldX,
      }
    case 'answer':
      return {
        eyebrow: copy.sessionStatusAwaitingReview,
        title: copy.needsYouAnswerTitle,
        body: fallback || copy.needsYouAnswerBody,
        icon: MessageSquare,
      }
    case 'review':
      return {
        eyebrow: copy.sessionStatusAwaitingReview,
        title: copy.needsYouReviewTitle,
        body: fallback || copy.needsYouReviewBody,
        icon: AlertTriangle,
      }
    case 'paused':
      return {
        eyebrow: copy.sessionStatusPaused,
        title: copy.needsYouPausedTitle,
        body: fallback || copy.needsYouPausedBody,
        icon: Pause,
      }
    case 'error':
      return {
        eyebrow: copy.sessionStatusError,
        title: copy.needsYouErrorTitle,
        body: fallback || copy.needsYouErrorBody,
        icon: XCircle,
      }
    case 'stopped':
    default:
      return {
        eyebrow: copy.sessionStatusStopped,
        title: copy.needsYouStoppedTitle,
        body: fallback || copy.needsYouStoppedBody,
        icon: XCircle,
      }
  }
}

function needsYouPrimaryLabel(kind: NeedsYouKind, copy: AppCopy) {
  if (kind === 'answer') return copy.needsYouAnswerAction
  if (kind === 'max_steps') return copy.needsYouMaxStepsAction
  if (kind === 'takeover' || kind === 'login' || kind === 'captcha' || kind === 'payment') {
    return copy.needsYouResume
  }
  if (kind === 'review' || kind === 'paused' || kind === 'limit') {
    return copy.needsYouContinue
  }
  return copy.needsYouRetry
}

function needsYouActionMessage(kind: NeedsYouKind, copy: AppCopy) {
  if (kind === 'takeover' || kind === 'login' || kind === 'captcha' || kind === 'payment') {
    return copy.resumeAfterTakeoverMessage
  }
  if (kind === 'review' || kind === 'max_steps' || kind === 'limit') {
    return copy.resumeAfterReviewMessage
  }
  if (kind === 'paused') {
    return copy.continueAfterStopMessage
  }
  return copy.retryAfterErrorMessage
}
