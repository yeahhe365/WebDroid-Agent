import {
  Activity,
  ArrowDown,
  ArrowUp,
  Boxes,
  BookmarkPlus,
  ChevronDown,
  House,
  Layers3,
  LoaderCircle,
  Mic,
  MessageSquare,
  Pause,
  ScanLine,
  Usb,
  Wifi,
} from 'lucide-react'
import { IconNewChat, IconSidebarToggle, IconStop, ModelProviderIcon } from './icons'
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  Suspense,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type MouseEvent,
  type UIEvent,
} from 'react'
import type { AppCopy } from '../lib/appCopy'
import type { AgentStep } from '../lib/agent'
import type { BusyTask } from '../lib/busyTask'
import type { AgentThread } from '../lib/agentThread'
import type { AgentSessionSummary } from '../hooks/useAgentSessionHistory'
import type { ChatSubmissionMode, ChatSupplement, ResolveExchange, UserExchange } from '../lib/chatInteraction'
import { groupChatItems, type ChatDisplayItem } from '../lib/chatRun'
import type { InteractionStreamItem } from '../lib/interactionStream'
import type { AgentConversationMessage } from '../lib/openAiTypes'
import type { AgentThreadSummary } from '../lib/threadStore'
import type { LoadHistoryMessages } from '../hooks/useHistorySearch'
import { useAppCopy, useChatDraft } from './AppContext'
import { Button, IconButton } from './primitives'
import { LazyMarkdownContent } from './LazyMarkdownContent'
import { ReadAloud } from './ReadAloud'
import { lazyWithRetry } from '../lib/lazyWithRetry'
import { PendingActionCard } from './PendingActionCard'
import { PanelLoading } from './PanelLoading'
import type { RunProgressOutcome } from './RunProgressBlock'

type ChatPanelProps = {
  onVoice?: () => void
  onQueue?: () => void
  activeThreadId: string
  busyTask: BusyTask | null
  conversation: AgentConversationMessage[]
  deviceConnected?: boolean
  webUsbSupported?: boolean
  hasModelConfig?: boolean
  modelLabel?: string | null
  interactionItems?: InteractionStreamItem[]
  runId?: string
  thread?: AgentThread
  supplements?: readonly ChatSupplement[]
  exchange?: UserExchange
  historySidebarOpen: boolean
  pendingStep: AgentStep | null
  queuedChatMessageCount: number
  sessionSummary?: AgentSessionSummary
  threadSummaries: AgentThreadSummary[]
  onCloseHistorySidebar: () => void
  onConfigureModel?: () => void
  onConnectDevice?: () => void
  onDeleteThread: (threadId: string) => void
  onExecutePendingStep: () => void
  onOpenRunLog: (runId?: string, sourceStep?: number) => void
  onPauseRun: () => void
  onResumeRun: () => void
  loadHistoryMessages?: LoadHistoryMessages
  refreshThreadSummaries?: () => void
  onSelectThread: (threadId: string) => void | Promise<boolean>
  onStartNewChat: () => void
  onStopRun: () => void
  onSubmitChatMessage: (message: string, mode?: ChatSubmissionMode, runId?: string) => void
  onResolveExchange?: ResolveExchange
  onToggleHistorySidebar: () => void
  /** A pause has been requested but the in-flight step has not finished yet. */
  runPausing?: boolean
  runStopping?: boolean
}

const TaskTemplateDialog = lazyWithRetry(() =>
  import('./TaskTemplateDialog').then((module) => ({ default: module.TaskTemplateDialog })),
)
const ChatHistorySidebar = lazyWithRetry(() =>
  import('./ChatHistorySidebar').then((module) => ({ default: module.ChatHistorySidebar })),
)
const NeedsYouCard = lazyWithRetry(() =>
  import('./NeedsYouCard').then((module) => ({ default: module.NeedsYouCard })),
)
const RunProgressBlock = lazyWithRetry(() =>
  import('./RunProgressBlock').then((module) => ({ default: module.RunProgressBlock })),
)
const RunProgressPlaceholder = lazyWithRetry(() =>
  import('./RunProgressBlock').then((module) => ({ default: module.RunProgressPlaceholder })),
)

const MAX_RENDERED_CHAT_ITEMS = 160
const EXAMPLE_ICONS = [Wifi, ScanLine, House]

export function ChatPanel({
  onVoice, onQueue,
  activeThreadId,
  busyTask,
  conversation,
  deviceConnected = false,
  webUsbSupported = true,
  hasModelConfig = false,
  modelLabel,
  interactionItems,
  runId,
  thread,
  supplements,
  exchange,
  historySidebarOpen,
  pendingStep,
  threadSummaries,
  onCloseHistorySidebar,
  onConfigureModel,
  onConnectDevice,
  onDeleteThread,
  onExecutePendingStep,
  onOpenRunLog,
  onPauseRun,
  onResumeRun,
  loadHistoryMessages,
  refreshThreadSummaries,
  onSelectThread,
  onStartNewChat,
  onStopRun,
  onSubmitChatMessage,
  onResolveExchange,
  onToggleHistorySidebar,
  sessionSummary,
  queuedChatMessageCount,
  runPausing = false,
  runStopping = false,
}: ChatPanelProps) {
  const copy = useAppCopy()
  const chatInputId = useId()
  const chatInputRef = useRef<HTMLTextAreaElement | null>(null)
  const chatStreamRef = useRef<HTMLDivElement | null>(null)
  const shouldFollowOutputRef = useRef(true)
  const [chatInput, updateChatDraft] = useChatDraft(activeThreadId)
  const [showScrollToBottomByThread, setShowScrollToBottomByThread] = useState<Record<string, boolean>>({})
  const showScrollToBottom = showScrollToBottomByThread[activeThreadId] ?? false
  const [expanded, setExpanded] = useState<{ threadId: string; messageId?: string }>()
  const showAllHistory = expanded?.threadId === activeThreadId
  const [submissionModes, setSubmissionModes] = useState<Record<string, ChatSubmissionMode>>({})
  const [templateRequest, setTemplateRequest] = useState<{ source: string; create: boolean } | null>(null)
  const [composerThreadId, setComposerThreadId] = useState(activeThreadId)
  // Keep the search query and paging position after the first visit.
  const [historyVisited, setHistoryVisited] = useState(historySidebarOpen)
  if (historySidebarOpen && !historyVisited) setHistoryVisited(true)
  if (composerThreadId !== activeThreadId) {
    setComposerThreadId(activeThreadId)
    setTemplateRequest(null)
  }
  const restoreScrollHeightRef = useRef<number | null>(null)
  const currentRunId = runId ?? thread?.currentRunId ?? thread?.runs?.at(-1)?.runId ?? latestTurnRunId(interactionItems)
  const submissionModeKey = `${activeThreadId}:${currentRunId ?? 'new'}`
  const submissionMode = submissionModes[submissionModeKey] ?? 'queue'
  const chatIsEmpty = chatInput.trim().length === 0
  const isBusy = Boolean(busyTask)
  const ready = deviceConnected && hasModelConfig
  const modelName = hasModelConfig
    ? modelLabel?.trim() || copy.setupStepModelDone
    : copy.chatEmptyConfigureModel
  const modelAction = hasModelConfig ? `${copy.chatEmptyConfigureModel} · ${modelName}` : modelName
  const canStopRun = busyTask?.id === 'run-agent'
  const isRunningStep = canStopRun || busyTask?.id === 'execute-action'
  const staleSupplementSelected =
    !exchange && !isRunningStep && submissionMode === 'supplement' && Boolean(currentRunId)
  const offlineQueue = !ready && Boolean(exchange || queuedChatMessageCount)
  const submissionBlocked = offlineQueue || runStopping || (isBusy && !isRunningStep) || staleSupplementSelected
  const chooseSubmissionMode = (mode: ChatSubmissionMode) => {
    setSubmissionModes((modes) => ({ ...modes, [submissionModeKey]: mode }))
  }
  const items = includeEmptyRuns(groupChatItems(
    interactionItems ?? conversation.map<InteractionStreamItem>((message) => messageToItem(message)),
  ), thread)
  const hiddenItemCount = Math.max(0, items.length - MAX_RENDERED_CHAT_ITEMS)
  const visibleItems = useMemo(
    () => (showAllHistory ? items : items.slice(hiddenItemCount)),
    [hiddenItemCount, items, showAllHistory],
  )
  const latestRunItem = useMemo(
    () => [...visibleItems].reverse().find((item): item is ChatDisplayItem & { type: 'run' } => item.type === 'run'),
    [visibleItems],
  )
  const showExamples = visibleItems.length === 0 && !pendingStep && !isRunningStep && !exchange && !supplements?.length
  const hasActiveRunTurns = !sessionSummary || sessionSummary.runStepCount > 0
  const currentRunItem = latestRunItem && (!currentRunId || latestRunItem.runId === currentRunId) &&
    (hasActiveRunTurns || !latestRunItem.turns.length) ? latestRunItem : undefined
  const displayStatus = sessionSummary?.status === 'done' && currentRunItem?.turns.at(-1)?.review?.verified === false
    ? 'awaiting_review' : sessionSummary?.status
  const chatInputRows = Math.min(6, Math.max(1, chatInput.split('\n').length))
  const focusComposerAfterNewChatRef = useRef(false)
  const visibleQueuedMessageCount =
    queuedChatMessageCount + (sessionSummary?.pendingUserMessageCount ?? 0)
  const sessionStripVisible =
    Boolean(busyTask) ||
    visibleQueuedMessageCount > 0 ||
    Boolean(sessionSummary && shouldShowSessionSummary(sessionSummary))
  const lastVisibleItem = visibleItems[visibleItems.length - 1]
  const lastItemSignature = lastVisibleItem
    ? lastVisibleItem.type === 'run'
      ? `${lastVisibleItem.id}:${lastVisibleItem.turns.length}:${
          lastVisibleItem.turns[lastVisibleItem.turns.length - 1]?.completedAt ?? 0
        }:${lastVisibleItem.turns[lastVisibleItem.turns.length - 1]?.usage?.totalTokens ?? 0}`
      : `${lastVisibleItem.id}:${lastVisibleItem.message.content.length}`
    : ''

  const submitChatIfNotEmpty = () => {
    if (chatIsEmpty || submissionBlocked) {
      return
    }
    const message = chatInput
    updateChatDraft('')
    if (chatInputRef.current) {
      chatInputRef.current.style.height = 'auto'
    }
    if (exchange) {
      onSubmitChatMessage(message, 'queue', currentRunId)
    } else if (isRunningStep) {
      onSubmitChatMessage(message, submissionMode, currentRunId)
    } else {
      onSubmitChatMessage(message)
    }
  }
  const handleComposerKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat) {
      return
    }

    event.preventDefault()
    submitChatIfNotEmpty()
  }
  const handleChatInputChange = (event: ChangeEvent<HTMLTextAreaElement>) => {
    updateChatDraft(event.target.value)
    resizeComposer(event.currentTarget)
  }
  const handleExample = (prompt: string) => {
    if (ready) {
      onSubmitChatMessage(prompt)
      return
    }
    // Picking a different example may replace a suggestion, never an edited draft.
    updateChatDraft((draft) =>
      draft.trim() && !copy.quickStartPrompts.some((example) => draft === example)
        ? `${draft}\n${prompt}`
        : prompt,
    )
    chatInputRef.current?.focus()
  }
  const handleStartNewChat = () => {
    focusComposerAfterNewChatRef.current = true
    onStartNewChat()
    if (!historySidebarOpen) {
      chatInputRef.current?.focus()
      focusComposerAfterNewChatRef.current = false
    }
  }
  const handleHistoryNewChat = () => {
    handleStartNewChat()
    onCloseHistorySidebar()
  }

  useEffect(() => {
    if (!focusComposerAfterNewChatRef.current || historySidebarOpen) return
    const focusTimer = window.setTimeout(() => {
      chatInputRef.current?.focus()
      focusComposerAfterNewChatRef.current = false
    }, 0)
    return () => window.clearTimeout(focusTimer)
  }, [activeThreadId, historySidebarOpen])
  const openTemplateLibrary = () => {
    const latestUserMessage = [...conversation].reverse().find((message) => message.role === 'user')?.content
    setTemplateRequest({ create: false, source: chatInput.trim() ? chatInput : latestUserMessage ?? '' })
  }
  const saveHistoryTemplate = useCallback((source: string) => setTemplateRequest({ create: true, source }), [])
  const applyTemplate = (prompt: string) => {
    updateChatDraft((draft) => draft.trim() && draft !== prompt ? `${draft}\n${prompt}` : prompt)
    setTemplateRequest(null)
    requestAnimationFrame(() => chatInputRef.current?.focus())
  }
  const focusComposerShell = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target
    if (target instanceof Element && target.closest('button, textarea, input, label')) {
      return
    }

    chatInputRef.current?.focus()
  }
  const handleStreamScroll = (event: UIEvent<HTMLDivElement>) => {
    if (showExamples) return
    const target = event.currentTarget
    const distanceFromBottom = target.scrollHeight - target.scrollTop - target.clientHeight
    const isNearBottom = distanceFromBottom < 96
    shouldFollowOutputRef.current = isNearBottom
    setShowScrollToBottomByThread((values) => ({ ...values, [activeThreadId]: !isNearBottom }))
  }
  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const stream = chatStreamRef.current
    if (!stream) {
      return
    }

    if (typeof stream.scrollTo === 'function') {
      stream.scrollTo({ top: stream.scrollHeight, behavior })
    } else {
      stream.scrollTop = stream.scrollHeight
    }
    shouldFollowOutputRef.current = true
    setShowScrollToBottomByThread((values) => ({ ...values, [activeThreadId]: false }))
  }, [activeThreadId])

  useLayoutEffect(() => {
    shouldFollowOutputRef.current = true
    restoreScrollHeightRef.current = null
  }, [activeThreadId])

  useEffect(() => {
    const input = chatInputRef.current
    if (input) {
      resizeComposer(input)
    }
  }, [chatInput])

  useEffect(() => {
    if (showExamples) {
      shouldFollowOutputRef.current = true
      if (chatStreamRef.current) chatStreamRef.current.scrollTop = 0
    } else if (shouldFollowOutputRef.current) {
      scrollToBottom('auto')
    }
  }, [activeThreadId, showExamples, visibleItems.length, lastItemSignature, busyTask?.id, pendingStep?.index, exchange?.id, supplements?.length, scrollToBottom])

  useLayoutEffect(() => {
    if (restoreScrollHeightRef.current === null) {
      return
    }
    const stream = chatStreamRef.current
    if (stream) {
      stream.scrollTop += stream.scrollHeight - restoreScrollHeightRef.current
    }
    restoreScrollHeightRef.current = null
  }, [showAllHistory])

  useEffect(() => {
    if (!expanded?.messageId) return
    const target = Array.from(chatStreamRef.current?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [])
      .find(element => element.dataset.messageId === expanded.messageId)
    if (!target) return
    shouldFollowOutputRef.current = false
    target.focus({ preventScroll: true })
    target.scrollIntoView?.({ block: 'center' })
  }, [expanded])

  return (
    <section className="chat-shell" aria-label={copy.chat}>
      {historySidebarOpen ? (
        <button
          type="button"
          className="chat-history-backdrop"
          aria-hidden="true"
          onClick={onCloseHistorySidebar}
          tabIndex={-1}
        />
      ) : null}
      {historyVisited && <Suspense fallback={historySidebarOpen ? <PanelLoading onCancel={onCloseHistorySidebar} /> : null}>
        <ChatHistorySidebar
          activeThreadId={activeThreadId}
          busyTask={busyTask}
          copy={copy}
          isOpen={historySidebarOpen}
          onClose={onCloseHistorySidebar}
          onDeleteThread={onDeleteThread}
          onNewChat={handleHistoryNewChat}
          loadHistoryMessages={loadHistoryMessages}
          refreshThreadSummaries={refreshThreadSummaries}
          onSelectThread={async (threadId: string, messageId?: string, query = '') => {
            if (!messageId) return void onSelectThread(threadId)
            if (threadId === activeThreadId && items.some(item => item.type === 'message' &&
              item.message.id === messageId && item.message.content.toLocaleLowerCase().includes(query))) {
              onCloseHistorySidebar()
            } else if (!await onSelectThread(threadId)) return
            setExpanded({ threadId, messageId })
          }}
          threadSummaries={threadSummaries}
        />
      </Suspense>}
      <div className="panel-title conversation-panel-title chat-shell-header">
        <div className="panel-title-main">
          <IconButton
            size="md"
            aria-expanded={historySidebarOpen}
            aria-label={historySidebarOpen ? copy.closeHistorySidebar : copy.openHistorySidebar}
            title={historySidebarOpen ? copy.closeHistorySidebar : copy.openHistorySidebar}
            onClick={onToggleHistorySidebar}
            className="chat-history-toggle"
          >
            <IconSidebarToggle size={18} strokeWidth={1.8} />
            <span className="conversation-panel-label" aria-hidden="true">{copy.history}</span>
          </IconButton>
          <h2 className="visually-hidden">{copy.chat}</h2>
        </div>
        <Button
          variant="secondary"
          size="sm"
          aria-label={copy.newChat}
          onClick={handleStartNewChat}
          disabled={isBusy}
          title={busyTask ? copy.waitForCurrentRun : copy.newChat}
          className="panel-title-action"
        >
          <IconNewChat size={16} strokeWidth={1.8} />
          {copy.newChat}
        </Button>
      </div>
      {sessionStripVisible ? (
        <div className="chat-session-strip" aria-label={copy.sessionState}>
          {displayStatus ? (
            <span className={`chat-session-pill status-${displayStatus}`}>
              {isRunningStep ? (
                <LoaderCircle className="chat-run-status-spinner" size={13} />
              ) : (
                <Activity size={13} />
              )}
              {formatSessionStatus(displayStatus, copy)}
            </span>
          ) : null}
          {sessionSummary && sessionSummary.stepNumber > 0 ? (
            <span className="chat-session-pill">
              {copy.sessionStep(sessionSummary.stepNumber)}
            </span>
          ) : null}
          {visibleQueuedMessageCount > 0 ? (
            <span className="chat-session-pill queued">
              <MessageSquare size={13} />
              {onQueue ? <button type="button" className="queue-open" onClick={onQueue}>{copy.queuedMessages(visibleQueuedMessageCount)}</button> : copy.queuedMessages(visibleQueuedMessageCount)}
            </span>
          ) : null}
          {sessionSummary && sessionSummary.contextCompactedThroughStep > 0 ? (
            <span className="chat-session-pill compacted">
              <Layers3 size={13} />
              {copy.contextCompactedThroughStep(sessionSummary.contextCompactedThroughStep)}
            </span>
          ) : null}
        </div>
      ) : null}
      <div
        className="chat-stream"
        aria-label={copy.conversation}
        aria-live="off"
        onScroll={handleStreamScroll}
        ref={chatStreamRef}
        role="log"
      >
        {showExamples ? (
          <div className="chat-empty-state">
            <img className="chat-empty-icon" src="/webdroid-agent-logo.svg" alt="" />
            <strong>{copy.chatEmptyTitle}</strong>
            <p className="chat-empty-body">
              {ready
                ? copy.chatEmptyReadyBody
                : !deviceConnected && !hasModelConfig
                  ? copy.chatEmptySetupBody
                  : !deviceConnected
                    ? copy.chatEmptyNeedsDeviceBody
                    : copy.chatEmptyNeedsModelBody}
            </p>
            <ul className="chat-quick-starts">
              {copy.quickStartPrompts.map((prompt, index) => {
                const ExampleIcon = EXAMPLE_ICONS[index] ?? MessageSquare
                return (
                  <li key={prompt}>
                    <button
                      type="button"
                      className="chat-quick-start"
                      aria-label={ready ? copy.runExamplePrompt(prompt) : copy.useExamplePrompt(prompt)}
                      onClick={() => handleExample(prompt)}
                      disabled={isBusy}
                    >
                      <ExampleIcon size={17} aria-hidden="true" />
                      <span>{prompt}</span>
                      <span className="chat-quick-start-action">
                        {ready ? copy.exampleRunAction : copy.exampleDraftAction}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
            {!deviceConnected && onConnectDevice && webUsbSupported ? (
              <Button
                variant="primary"
                className="chat-connect"
                onClick={onConnectDevice}
                disabled={isBusy}
              >
                <Usb size={16} />
                {copy.chatEmptyConnectDevice}
              </Button>
            ) : !deviceConnected && !webUsbSupported ? (
              <p className="chat-connect-unavailable" role="status">{copy.setupWebUsbMissing}</p>
            ) : null}
          </div>
        ) : null}
        {hiddenItemCount > 0 && !showAllHistory ? (
          <button
            type="button"
            className="chat-load-earlier"
            onClick={() => {
              const stream = chatStreamRef.current
              restoreScrollHeightRef.current = stream?.scrollHeight ?? null
              shouldFollowOutputRef.current = false
              setExpanded({ threadId: activeThreadId })
            }}
          >
            {copy.showEarlierMessages(hiddenItemCount)}
          </button>
        ) : null}
        {visibleItems.length > 0 ? (
          <div className="chat-stream-list">
            {visibleItems.map((item) => {
              if (item.type === 'message') {
                return <ChatMessageItem key={`${activeThreadId}:${item.id}`} item={item} copy={copy} onSave={saveHistoryTemplate} />
              }
              const isLatestRun = currentRunItem === item
              const record = item.runId ? thread?.runs?.find((run) => run.runId === item.runId) : undefined
              return (
                <div className="chat-stream-item" key={item.id}>
                  <Suspense fallback={<RunProgressFallback />}>
                    <RunProgressBlock
                      active={isRunningStep && isLatestRun && item.turns.length > 0}
                      onOpenRunLog={onOpenRunLog}
                      outcome={runOutcome(isLatestRun ? displayStatus ?? record?.status : record?.status, item.turns.length)}
                      startedAt={record?.startedAt ?? (isLatestRun ? sessionSummary?.runStartedAt : undefined)}
                      finishedAt={record?.endedAt ?? (isLatestRun ? sessionSummary?.runFinishedAt : undefined)}
                      turns={item.turns}
                      thread={thread}
                      runId={item.runId}
                    />
                  </Suspense>
                </div>
              )
            })}
          </div>
        ) : null}
        <span className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
          {[
            busyTask?.label,
            sessionSummary && displayStatus
              ? `${formatSessionStatus(displayStatus, copy)}${
                  sessionSummary.stepNumber > 0 ? ` ${copy.sessionStep(sessionSummary.stepNumber)}` : ''
                }`
              : null,
          ]
            .filter(Boolean)
            .join('. ')}
        </span>
        {canStopRun && !currentRunItem ? (
          <Suspense fallback={<RunProgressFallback />}>
            <RunProgressPlaceholder startedAt={sessionSummary?.runStartedAt} />
          </Suspense>
        ) : null}
        {supplements?.length ? (
          <section className="chat-supplements" aria-live="polite" aria-label={copy.chatIntentSupplement}>
            <h3>{copy.chatIntentSupplement}</h3>
            <ul>
              {supplements.map((supplement) => (
                <li key={supplement.id} className={`chat-supplement status-${supplement.status}`}>
                  <span className="chat-supplement-message">{supplement.message}</span>
                  <span className="chat-supplement-status">
                    {supplement.status === 'received'
                      ? copy.chatSupplementReceived
                      : supplement.status === 'applied'
                        ? supplement.step === undefined
                          ? copy.chatSupplementApplied
                          : copy.chatSupplementAppliedAt(supplement.step)
                        : copy.chatSupplementUnapplied}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {pendingStep && !exchange ? (
          <PendingActionCard
            busyTask={busyTask}
            copy={copy}
            onExecutePendingStep={onExecutePendingStep}
            pendingStep={pendingStep}
          />
        ) : exchange ? (
          <Suspense fallback={null}>
            <NeedsYouCard
              key={exchange.id}
              exchange={exchange}
              message={exchange.message}
              onContinue={onSubmitChatMessage}
              onOpenRunLog={() => onOpenRunLog(currentRunId)}
              onResolveExchange={onResolveExchange}
              status={exchange.kind === 'question' ? 'awaiting_review' : 'awaiting_takeover'}
            />
          </Suspense>
        ) : !isBusy && sessionSummary && sessionSummary.status !== 'idle' && sessionSummary.status !== 'done' && sessionSummary.status !== 'running' ? (
          <Suspense fallback={null}>
            <NeedsYouCard
              failureClass={sessionSummary.latestFailureClass}
              message={sessionSummary.latestStatusMessage}
              onAnswer={() => chatInputRef.current?.focus()}
              onContinue={onSubmitChatMessage}
              onOpenRunLog={() => onOpenRunLog(currentRunId)}
              onResume={onResumeRun}
              status={sessionSummary.status}
              takeoverKind={sessionSummary.latestTakeoverKind}
              reviewKind={sessionSummary.latestReviewKind}
            />
          </Suspense>
        ) : null}
      </div>
      {!showExamples && showScrollToBottom ? (
        <IconButton
          size="md"
          aria-label={copy.scrollToLatest}
          title={copy.scrollToLatest}
          onClick={() => scrollToBottom()}
          className="chat-scroll-bottom"
        >
          <ArrowDown size={16} />
        </IconButton>
      ) : null}
      <form
        className="chat-composer"
        onSubmit={(event) => {
          event.preventDefault()
          submitChatIfNotEmpty()
        }}
      >
        <div className="chat-input-frame" onClick={focusComposerShell}>
          {offlineQueue ? (
            <p className="chat-intent-warning" role="status">{copy.chatQueueOffline}</p>
          ) : exchange ? (
            <div className="chat-intent-label" role="note">
              {copy.chatIntentNextTask}
            </div>
          ) : isRunningStep || staleSupplementSelected ? (
            <div className="chat-composer-modes" role="group" aria-label={copy.chatMessage}>
              <button
                className={submissionMode === 'supplement' ? 'is-selected' : ''}
                type="button"
                aria-pressed={submissionMode === 'supplement'}
                onClick={() => chooseSubmissionMode('supplement')}
                disabled={runStopping || staleSupplementSelected}
              >
                {copy.chatSupplementMode}
              </button>
              <button
                className={submissionMode === 'queue' ? 'is-selected' : ''}
                type="button"
                aria-pressed={submissionMode === 'queue'}
                onClick={() => chooseSubmissionMode('queue')}
                disabled={runStopping}
              >
                {copy.chatQueueMode}
              </button>
            </div>
          ) : null}
          {staleSupplementSelected ? (
            <p className="chat-intent-warning" role="status">{copy.chatSupplementUnavailable}</p>
          ) : null}
          <label className="chat-input-label" htmlFor={chatInputId}>
            <span className="visually-hidden">{copy.chatMessage}</span>
            <textarea
              id={chatInputId}
              autoComplete="off"
              ref={chatInputRef}
              className="chat-input"
              name="chatMessage"
              value={chatInput}
              onChange={handleChatInputChange}
              onKeyDown={handleComposerKeyDown}
              rows={chatInputRows}
              placeholder={
                exchange && ready
                  ? copy.chatIntentNextTask
                  : !deviceConnected
                    ? !hasModelConfig ? copy.chatPlaceholderSetup : copy.chatPlaceholderNeedsDevice
                  : !hasModelConfig
                    ? copy.chatPlaceholderNeedsModel
                    : copy.chatPlaceholder
              }
            />
          </label>
          <div className="chat-input-actions">
            <button
              type="button"
              className="chat-template-trigger"
              aria-haspopup="dialog"
              aria-expanded={templateRequest !== null}
              aria-label={copy.chatTemplateLibrary}
              title={copy.chatTemplateLibrary}
              onClick={openTemplateLibrary}
            >
              <BookmarkPlus size={15} />
              <span>{copy.chatTemplateLibrary}</span>
            </button>
            {onConfigureModel ? (
              <Button
                className="chat-model-button"
                size="sm"
                variant="ghost"
                onClick={onConfigureModel}
                aria-label={modelAction}
                title={modelAction}
              >
                {hasModelConfig ? (
                  <ModelProviderIcon model={modelLabel} size={16} />
                ) : (
                  <Boxes size={16} />
                )}
                <span>{modelName}</span>
                <ChevronDown size={14} />
              </Button>
            ) : null}
            {onVoice && <button type="button" className="voice-open" onClick={onVoice}
              aria-label={copy.voiceControl} title={copy.voiceControl} aria-haspopup="dialog"><Mic size={17}/></button>}
            <span className="chat-input-hint" aria-hidden="true">
              <kbd>Shift</kbd> + <kbd>Enter</kbd> {copy.chatNewLine}
            </span>
            {canStopRun ? (
              <>
                {!chatIsEmpty ? (
                  <IconButton
                    size="md"
                    type="submit"
                    disabled={submissionBlocked}
                    title={copy.send}
                    aria-label={copy.send}
                    className="chat-send"
                  >
                    <ArrowUp size={20} />
                  </IconButton>
                ) : null}
                <IconButton
                  size="md"
                  disabled={runPausing || runStopping}
                  onClick={onPauseRun}
                  title={runPausing ? copy.pauseRunPendingHint : copy.pauseRun}
                  aria-label={runPausing ? copy.pauseRunPending : copy.pauseRun}
                  className="chat-send chat-pause"
                >
                  {runPausing ? <LoaderCircle size={14} className="spin" /> : <Pause size={14} />}
                </IconButton>
                <IconButton
                  size="md"
                  onClick={onStopRun}
                  title={runStopping ? copy.stopRunPending : copy.stopRun}
                  disabled={runStopping}
                  aria-label={runStopping ? copy.stopRunPending : copy.stopRun}
                  className="chat-send chat-stop"
                >
                  <IconStop size={14} />
                </IconButton>
              </>
            ) : (
              <IconButton
                size="md"
                type="submit"
                disabled={chatIsEmpty || submissionBlocked}
                title={offlineQueue ? copy.chatQueueOffline : staleSupplementSelected ? copy.chatSupplementUnavailable : submissionBlocked ? copy.waitForCurrentRun : chatIsEmpty ? copy.typeMessageFirst : copy.send}
                aria-label={offlineQueue ? copy.chatQueueOffline : staleSupplementSelected ? copy.chatSupplementUnavailable : submissionBlocked ? copy.waitForCurrentRun : chatIsEmpty ? copy.typeMessageFirst : copy.send}
                className="chat-send"
              >
                <ArrowUp size={20} />
              </IconButton>
            )}
          </div>
        </div>
      </form>
      {templateRequest ? (
        <Suspense fallback={<PanelLoading onCancel={() => setTemplateRequest(null)} />}>
          <TaskTemplateDialog {...templateRequest} onApply={applyTemplate} onClose={() => setTemplateRequest(null)} />
        </Suspense>
      ) : null}
    </section>
  )
}

const ChatMessageItem = memo(function ChatMessageItem({
  item,
  copy,
  onSave,
}: {
  onSave: (source: string) => void
  item: Extract<InteractionStreamItem, { type: 'message' }>
  copy: AppCopy
}) {
  return (
    <article className={`chat-message ${item.message.role} chat-stream-item`} data-message-id={item.message.id} tabIndex={-1}>
      <span className="visually-hidden">
        {formatConversationRole(item.message.role, copy)}
      </span>
      {item.message.role === 'user' && item.message.content.trim() ? (
        <IconButton
          size="sm"
          className="chat-save-history-template"
          title={copy.chatSaveTemplate}
          aria-label={copy.chatSaveTemplateForMessage(item.message.content.slice(0, 60))}
          onClick={() => onSave(item.message.content)}
        >
          <BookmarkPlus size={15} />
        </IconButton>
      ) : null}
      {item.message.role === 'assistant' ? <>
        <img className="chat-agent-avatar" src="/webdroid-agent-logo.svg" alt="" />
        <ReadAloud content={item.message.content} />
      </> : <LazyMarkdownContent className="chat-message-content" content={item.message.content} />}
    </article>
  )
})

function resizeComposer(textarea: HTMLTextAreaElement) {
  textarea.style.height = 'auto'
  textarea.style.height = `${Math.min(textarea.scrollHeight, 132)}px`
}

function RunProgressFallback() {
  return (
    <div className="run-progress-block is-active run-progress-skeleton" aria-hidden="true">
      <span />
      <span />
    </div>
  )
}

function shouldShowSessionSummary(summary: AgentSessionSummary) {
  return (
    summary.status !== 'idle' ||
    summary.stepNumber > 0 ||
    summary.pendingUserMessageCount > 0 ||
    summary.contextCompactedThroughStep > 0
  )
}

/** Runs that stopped before the first step have no item in the interaction stream. */
function includeEmptyRuns(items: ChatDisplayItem[], thread?: AgentThread) {
  if (!thread?.runs?.length) return items
  const missing = new Set(thread.runs.filter((run) => run.status && run.status !== 'running' && run.status !== 'idle')
    .map((run) => run.runId))
  for (const turn of thread.turns) if (turn.runId) missing.delete(turn.runId)
  if (!missing.size) return items

  // Position each record after the preceding message or step. Event order
  // stays unambiguous even when two runs share a timestamp.
  const positions = new Map<string, number>()
  items.forEach((item, index) => {
    if (item.type === 'message') positions.set(item.message.id, index)
    else for (const turn of item.turns) positions.set(turn.id, index)
  })
  let position = -1
  let added = 0
  for (const event of thread.events) {
    if (event.type === 'user_message' || event.type === 'assistant_message') {
      position = positions.get(event.messageId) ?? position
    } else if (event.type === 'assistant_action') {
      position = positions.get(event.turnId) ?? position
    } else if (event.type === 'status_change' && event.status !== 'running' && event.runId && missing.has(event.runId)) {
      items.splice(position + 1 + added, 0, { type: 'run', id: `empty-${event.runId}`, runId: event.runId, turns: [] })
      missing.delete(event.runId)
      added += 1
    }
  }
  const runId = thread.currentRunId
  if (runId && missing.has(runId)) items.push({ type: 'run', id: `empty-${runId}`, runId, turns: [] })
  return items
}

/** A final step can still carry an unverified answer after the run ends. */
function runOutcome(status: AgentSessionSummary['status'] | undefined, turnCount: number): RunProgressOutcome | undefined {
  switch (status) {
    case 'done':
      return turnCount === 0 ? 'success' : undefined
    case 'error':
      return 'failed'
    case 'paused':
    case 'stopped':
    case 'awaiting_review':
    case 'awaiting_takeover':
      return 'unfinished'
    default:
      return undefined
  }
}

function formatSessionStatus(status: AgentSessionSummary['status'], copy: AppCopy) {
  switch (status) {
    case 'running':
      return copy.sessionStatusRunning
    case 'awaiting_review':
      return copy.sessionStatusAwaitingReview
    case 'awaiting_takeover':
      return copy.sessionStatusAwaitingTakeover
    case 'done':
      return copy.sessionStatusDone
    case 'paused':
      return copy.sessionStatusPaused
    case 'stopped':
      return copy.sessionStatusStopped
    case 'error':
      return copy.sessionStatusError
    case 'idle':
    default:
      return copy.sessionStatusIdle
  }
}

function messageToItem(message: AgentConversationMessage): InteractionStreamItem {
  return {
    type: 'message',
    id: `message-${message.id}`,
    message,
  }
}

function latestTurnRunId(items?: InteractionStreamItem[]) {
  return items
    ? [...items].reverse().find((item) => item.type === 'step')?.turn.runId
    : undefined
}

function formatConversationRole(role: 'user' | 'assistant' | 'observation', copy: AppCopy) {
  if (role === 'assistant') {
    return copy.assistant
  }
  if (role === 'observation') {
    return copy.observation
  }
  return copy.user
}
