import {
  AlertTriangle,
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
import type { TakeOverKind } from '../lib/actionTypes'
import type { AgentThreadStatus, ReviewKind } from '../lib/agentThread'
import { APP_COPY, type AppCopy } from '../lib/appCopy'
import type { FailureClass } from '../lib/failureTaxonomy'
import { needsYouKind, type NeedsYouKind } from '../lib/needsYou'
import { useAppCopy } from './AppContext'
import { Button } from './primitives'

type NeedsYouCardProps = {
  failureClass?: FailureClass
  message?: string
  onAnswer?: () => void
  onContinue: (message: string) => void
  onOpenRunLog: () => void
  onResume?: () => void
  status: AgentThreadStatus
  takeoverKind?: TakeOverKind
  reviewKind?: ReviewKind
}

export function NeedsYouCard({
  failureClass,
  message,
  onAnswer,
  onContinue,
  onOpenRunLog,
  onResume,
  status,
  takeoverKind,
  reviewKind,
}: NeedsYouCardProps) {
  const copy = useAppCopy()
  const kind = needsYouKind(status, failureClass, message, takeoverKind, reviewKind)
  if (!kind) {
    return null
  }

  const view = needsYouView(kind, copy, message)
  const Icon = view.icon
  const actionMessage = needsYouActionMessage(kind, copy)
  const canResume = kind === 'paused' && status === 'paused' && onResume !== undefined
  const primaryLabel = canResume
    ? copy.needsYouResumeRun
    : kind === 'answer'
      ? copy.needsYouAnswerAction
      : kind === 'blocked'
        ? copy.needsYouBlockedAction
        : kind === 'max_steps'
          ? copy.needsYouMaxStepsAction
          : needsYouPrimaryLabel(kind, copy)
  const primaryAction = canResume
    ? onResume
    : kind === 'answer' && onAnswer
      ? onAnswer
      : kind === 'blocked'
        ? onOpenRunLog
        : () => onContinue(actionMessage)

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
        <Button variant="primary" size="sm" onClick={primaryAction}>
          {primaryLabel}
        </Button>
        {kind === 'blocked' ? null : (
          <button type="button" className="needs-you-link" onClick={onOpenRunLog}>
            {copy.needsYouViewProcess}
          </button>
        )}
      </div>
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
  if (kind === 'takeover' || kind === 'login' || kind === 'captcha' || kind === 'payment') {
    return copy.needsYouResume
  }
  if (
    kind === 'review' ||
    kind === 'answer' ||
    kind === 'paused' ||
    kind === 'max_steps' ||
    kind === 'limit'
  ) {
    return copy.needsYouContinue
  }
  return copy.needsYouRetry
}

function needsYouActionMessage(kind: NeedsYouKind, copy: AppCopy) {
  if (kind === 'takeover' || kind === 'login' || kind === 'captcha' || kind === 'payment') {
    return copy.resumeAfterTakeoverMessage
  }
  if (kind === 'review' || kind === 'answer' || kind === 'max_steps' || kind === 'limit') {
    return copy.resumeAfterReviewMessage
  }
  if (kind === 'paused') {
    return copy.continueAfterStopMessage
  }
  return copy.retryAfterErrorMessage
}
