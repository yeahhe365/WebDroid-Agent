import { Download, Logs, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { AgentThread } from '../lib/agentThread'
import { APP_COPY, type Locale } from '../lib/appCopy'
import { buildActionPreview } from '../lib/actionPreview'
import { toLogScreenshot, type LogEntry } from '../lib/runLogEntries'
import { getThreadRun, type ThreadRunDetail } from '../lib/taskRuns'
import { useAppLocale } from './AppContext'
import { RunEvidence } from './RunEvidence'
import { ScreenshotLightbox } from './ScreenshotLightbox'
import '../styles/run-log.css'

export type { LogEntry } from '../lib/runLogEntries'

export type RunLogLabels = {
  clear: string
  closeScreenshotPreview: string
  empty: string
  emptyHint: string
  executionResult: string
  expandedScreenshotFor: (title: string) => string
  failureClass: string
  modelOutput: string
  openScreenshotFor: (title: string) => string
  parsedAction: string
  resetScreenshotZoom: string
  screenshotDialogFor: (title: string) => string
  screenshotFor: (title: string) => string
  screenshotZoomControls: string
  step: (step: number) => string
  title: string
  zoomInScreenshot: string
  zoomOutScreenshot: string
}

export type RunLogProps = {
  logs: LogEntry[]
  onClear: () => void
  thread?: AgentThread | null
  runId?: string | null
  sourceStep?: number | null
  onExportRun?: (runId: string) => void
  onOpenRunLog?: (runId?: string, sourceStep?: number) => void
  labels?: RunLogLabels
}

type StepTimelineProps = {
  labels: RunLogLabels
  timeline: NonNullable<LogEntry['timeline']>
}

type TimelineFieldProps = {
  label: string
  value: string
}

export function RunLog({
  logs,
  onClear,
  thread,
  runId,
  sourceStep,
  onExportRun,
  onOpenRunLog,
  labels = {
    clear: 'Clear',
    closeScreenshotPreview: 'Close screenshot preview',
    empty: 'No events yet',
    emptyHint: 'Run the Agent to see steps, model output, and screenshots here.',
    executionResult: 'Execution result',
    expandedScreenshotFor: (title: string) => `Expanded screenshot for ${title}`,
    failureClass: 'Failure class',
    modelOutput: 'Model output',
    openScreenshotFor: (title: string) => `Open screenshot for ${title}`,
    parsedAction: 'Parsed action',
    resetScreenshotZoom: 'Reset screenshot zoom',
    screenshotDialogFor: (title: string) => `Screenshot for ${title}`,
    screenshotFor: (title: string) => `Screenshot for ${title}`,
    screenshotZoomControls: 'Screenshot zoom controls',
    step: (step: number) => `Step ${step}`,
    title: 'Run Log',
    zoomInScreenshot: 'Zoom in screenshot',
    zoomOutScreenshot: 'Zoom out screenshot',
  },
}: RunLogProps) {
  if (runId) {
    return (
      <PersistedRunLog
        key={JSON.stringify([thread?.id, runId, sourceStep])}
        labels={labels}
        thread={thread}
        runId={runId}
        sourceStep={sourceStep}
        onExportRun={onExportRun}
        onOpenRunLog={onOpenRunLog}
      />
    )
  }
  return (
    <section className="log-section">
      <div className="panel-title log-title">
        <span>
          <Logs size={18} />
          <h2>{labels.title}</h2>
        </span>
        <button type="button" className="log-clear" onClick={onClear} disabled={logs.length === 0}>
          <Trash2 size={16} />
          {labels.clear}
        </button>
      </div>
      <div className="log-list">
        {logs.length === 0 ? (
          <div className="log-empty-state">
            <Logs size={22} strokeWidth={2} aria-hidden="true" />
            <p>{labels.empty}</p>
            <small>{labels.emptyHint}</small>
          </div>
        ) : null}
        {logs.map((entry) => (
          <LogEntryView entry={entry} key={entry.id} labels={labels} />
        ))}
      </div>
    </section>
  )
}

function LogEntryView({
  entry,
  labels,
  missingImage,
  source,
}: {
  entry: LogEntry
  labels: RunLogLabels
  missingImage?: string
  source?: boolean
}) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (source) ref.current?.scrollIntoView?.({ block: 'center' })
  }, [source])
  return (
    <article
      className={`log-entry ${entry.tone}${entry.screenshot ? ' with-screenshot' : ''}${source ? ' is-source-step' : ''}`}
      ref={ref}
      data-step={entry.timeline?.step}
      aria-current={source ? 'location' : undefined}
    >
      <div className="log-entry-content">
        <time>{entry.time}</time>
        <strong>{entry.title}</strong>
      </div>
      {entry.detail || entry.timeline || entry.screenshot ? (
        <div className="log-entry-body">
          <div className="log-entry-text">
            {entry.timeline ? <StepTimeline labels={labels} timeline={entry.timeline} /> : null}
            {entry.detail ? <pre>{entry.detail}</pre> : null}
            {missingImage ? <small className="log-missing-image">{missingImage}</small> : null}
          </div>
          {entry.screenshot ? (
            <div className="log-entry-media">
              <ScreenshotLightbox
                screenshot={entry.screenshot}
                title={entry.title}
                thumbnailAlt={labels.screenshotFor(entry.title)}
                expandedAlt={labels.expandedScreenshotFor(entry.title)}
                openButtonLabel={labels.openScreenshotFor(entry.title)}
                dialogLabel={labels.screenshotDialogFor(entry.title)}
                closeLabel={labels.closeScreenshotPreview}
                resetZoomLabel={labels.resetScreenshotZoom}
                thumbnailClassName="log-screenshot-button"
                zoomControlsLabel={labels.screenshotZoomControls}
                zoomInLabel={labels.zoomInScreenshot}
                zoomOutLabel={labels.zoomOutScreenshot}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  )
}

const runLogText = {
  'zh-CN': {
    exportRun: '导出本轮轨迹', goal: '目标', status: '状态', unknown: '未记录',
    details: '本轮信息', started: '开始时间', ended: '结束时间',
    noRunSteps: '本轮没有保存步骤。',
    noScreenshots: '本轮截图未保存或已过期。', missingImage: '此步截图未保存或已过期。',
    runUnavailable: '此轮记录当前不可用。', missingSource: '此来源步骤已无法查看。',
    legacy: '旧记录信息不完整，部分数据可能未保存。',
  },
  'en-US': {
    exportRun: 'Export this run', goal: 'Goal', status: 'Status', unknown: 'Not recorded',
    details: 'Run details', started: 'Started', ended: 'Ended',
    noRunSteps: 'No saved steps in this run.',
    noScreenshots: 'No screenshots are available. They expired or were not saved.',
    missingImage: 'This screenshot expired or was not saved.',
    runUnavailable: 'This run record is unavailable.', missingSource: 'This source step is unavailable.',
    legacy: 'This older run record may have missing details.',
  },
}

type SavedLogProps = Pick<RunLogProps, 'thread' | 'sourceStep' | 'onExportRun' | 'onOpenRunLog'> & {
  labels: RunLogLabels
  runId: string
}

function PersistedRunLog({ thread, runId, labels, sourceStep, onExportRun, onOpenRunLog }: SavedLogProps) {
  const locale = useAppLocale('en-US')
  const copy = APP_COPY[locale]
  const text = runLogText[locale]
  // The drawer usually delegates navigation to App. Standalone logs also support
  // source links. A new thread or external selection remounts this view.
  const [selection, setSelection] = useState({ runId, sourceStep })
  const openSource = (target = selection.runId, step?: number) => {
    if (onOpenRunLog) onOpenRunLog(target, step)
    else setSelection({ runId: target, sourceStep: step })
  }
  // The runner mutates the same thread while live. Always read its current values.
  const run = thread && getThreadRun(thread, selection.runId)
  const entries = run ? toPersistedEntries(run, locale) : []
  const hasImages = entries.some((entry) => entry.screenshot)
  const sourceMissing = selection.sourceStep != null && !entries.some((entry) => entry.timeline?.step === selection.sourceStep)
  const timestamp = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' })
  return (
    <section className="log-section">
      <div className="panel-title log-title">
        <span><Logs size={18} /><h2>{labels.title}</h2></span>
        {onExportRun && run ? (
          <button type="button" onClick={() => onExportRun(run.runId)}>
            <Download size={16} aria-hidden="true" />
            {text.exportRun}
          </button>
        ) : null}
      </div>
      {run ? (
        <div className="log-list log-run-view" key={run.runId}>
          <section className="log-run-meta" aria-label={text.details}>
            <dl>
              <div><dt>{text.goal}</dt><dd>{run.task || text.unknown}</dd></div>
              <div><dt>{copy.model}</dt><dd>{[run.model?.model, run.model?.provider].filter(Boolean).join(' · ') || text.unknown}</dd></div>
              <div><dt>{text.status}</dt><dd>{run.status && statusLabel(run.status, locale) || text.unknown}</dd></div>
              <div><dt>{text.started}</dt><dd>{timestamp.format(run.startedAt)}</dd></div>
              {run.endedAt != null ? (
                <div><dt>{text.ended}</dt><dd>{timestamp.format(run.endedAt)}</dd></div>
              ) : null}
            </dl>
            {run.legacy ? <p className="log-run-image-note">{text.legacy}</p> : null}
          </section>
          <RunEvidence thread={thread} turns={run.turns} runId={run.runId} onOpenRunLog={openSource} />
          {sourceMissing ? <p className="log-run-image-note" role="status">{text.missingSource}</p> : null}
          {entries.length === 0 ? (
            <div className="log-empty-state"><p>{text.noRunSteps}</p></div>
          ) : !hasImages ? (
            <p className="log-run-image-note">{text.noScreenshots}</p>
          ) : null}
          {entries.map((entry) => (
            <LogEntryView
              key={entry.id}
              entry={entry}
              labels={labels}
              missingImage={hasImages && !entry.screenshot ? text.missingImage : undefined}
              source={entry.timeline?.step === selection.sourceStep}
            />
          ))}
        </div>
      ) : (
        <div className="log-list log-empty-state" role="status"><p>{text.runUnavailable}</p></div>
      )}
    </section>
  )
}

function toPersistedEntries(run: ThreadRunDetail, locale: Locale): LogEntry[] {
  const timestamps = new Intl.DateTimeFormat(locale, { timeStyle: 'medium' })
  const screenshots = new Map(run.screenshotReferences.map((ref) => [ref.step, ref.screenshot]))
  return run.turns.map((turn) => {
    const screenshot = toLogScreenshot(screenshots.get(turn.index) ?? turn.deviceSnapshot.screenshot)
    const tone = turn.status === 'failed' ? 'error'
      : turn.status === 'awaiting_review' || turn.status === 'awaiting_takeover' ? 'warn'
        : turn.status === 'done' || turn.status === 'executed' ? 'ok' : 'info'
    return {
      id: turn.index,
      time: Number.isFinite(turn.createdAt) ? timestamps.format(turn.createdAt) : '',
      tone,
      title: APP_COPY[locale].stepPreview(turn.index, turn.preview),
      timeline: {
        step: turn.index,
        currentApp: turn.deviceSnapshot.currentApp,
        packageName: turn.deviceSnapshot.deviceState.packageName,
        toolName: turn.toolName,
        failureClass: turn.failureClass,
        modelOutput: turn.modelOutput,
        actionPreview: turn.preview,
        executionActionPreview: turn.action.action === turn.executionAction.action
          ? undefined : buildActionPreview(turn.executionAction),
        executionResult: turn.executionResult,
      },
      screenshot: screenshot?.dataUrl ? screenshot : undefined,
    }
  })
}

function statusLabel(status: AgentThread['status'], locale: Locale) {
  const copy = APP_COPY[locale]
  return {
    idle: copy.sessionStatusIdle, running: copy.sessionStatusRunning, paused: copy.sessionStatusPaused,
    awaiting_review: copy.sessionStatusAwaitingReview, awaiting_takeover: copy.sessionStatusAwaitingTakeover,
    done: copy.sessionStatusDone, stopped: copy.sessionStatusStopped, error: copy.sessionStatusError,
  }[status]
}

function StepTimeline({ labels, timeline }: StepTimelineProps) {
  return (
    <div className="step-timeline">
      <div className="step-timeline-header">
        {timeline.step ? <span>{labels.step(timeline.step)}</span> : null}
        {timeline.currentApp ? <strong>{timeline.currentApp}</strong> : null}
        {timeline.packageName ? <code>{timeline.packageName}</code> : null}
      </div>
      {timeline.modelOutput ? (
        <TimelineField label={labels.modelOutput} value={timeline.modelOutput} />
      ) : null}
      {timeline.failureClass ? (
        <TimelineField label={labels.failureClass} value={timeline.failureClass} />
      ) : null}
      {timeline.actionPreview || timeline.executionActionPreview ? (
        <TimelineField
          label={labels.parsedAction}
          value={[
            timeline.actionPreview,
            timeline.executionActionPreview &&
            timeline.executionActionPreview !== timeline.actionPreview
              ? timeline.executionActionPreview
              : null,
          ]
            .filter(Boolean)
            .join('\n')}
        />
      ) : null}
      {timeline.executionResult ? (
        <TimelineField label={labels.executionResult} value={timeline.executionResult} />
      ) : null}
    </div>
  )
}

function TimelineField({ label, value }: TimelineFieldProps) {
  return (
    <div className="step-timeline-field">
      <span>{label}</span>
      <pre>{value}</pre>
    </div>
  )
}
