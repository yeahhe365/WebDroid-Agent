import type { AgentStep } from '../lib/agent'
import type { AgentThread } from '../lib/agentThread'
import type { BusyTask } from '../lib/busyTask'
import type { InteractionStreamItem } from '../lib/interactionStream'
import type { AgentConversationMessage } from '../lib/openAiTypes'
import type { AgentThreadSummary } from '../lib/threadStore'
import type { LoadHistoryMessages } from '../hooks/useHistorySearch'
import type { AgentSessionSummary } from '../hooks/useAgentSessionHistory'
import type { ChatSupplement, ResolveExchange, UserExchange } from '../lib/chatInteraction'
import { ChatPanel } from './ChatPanel'

export type ConversationPanelProps = {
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
  onSubmitChatMessage: (message: string, mode?: 'supplement' | 'queue', runId?: string) => void
  onResolveExchange?: ResolveExchange
  onToggleHistorySidebar: () => void
  runPausing?: boolean
  runStopping?: boolean
}

export function ConversationPanel({
  onVoice, onQueue,
  activeThreadId,
  busyTask,
  conversation,
  deviceConnected,
  webUsbSupported,
  hasModelConfig,
  modelLabel,
  interactionItems,
  runId,
  thread,
  supplements,
  exchange,
  historySidebarOpen,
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
  runPausing,
  runStopping,
  pendingStep,
  queuedChatMessageCount,
  sessionSummary,
  threadSummaries,
}: ConversationPanelProps) {
  return (
    <aside className="panel conversation-panel">
      <ChatPanel
        onVoice={onVoice} onQueue={onQueue}
        activeThreadId={activeThreadId}
        busyTask={busyTask}
        conversation={conversation}
        deviceConnected={deviceConnected}
        webUsbSupported={webUsbSupported}
        hasModelConfig={hasModelConfig}
        modelLabel={modelLabel}
        interactionItems={interactionItems}
        runId={runId}
        thread={thread}
        supplements={supplements}
        exchange={exchange}
        historySidebarOpen={historySidebarOpen}
        queuedChatMessageCount={queuedChatMessageCount}
        sessionSummary={sessionSummary}
        threadSummaries={threadSummaries}
        onCloseHistorySidebar={onCloseHistorySidebar}
        onConfigureModel={onConfigureModel}
        onConnectDevice={onConnectDevice}
        onDeleteThread={onDeleteThread}
        onExecutePendingStep={onExecutePendingStep}
        onOpenRunLog={onOpenRunLog}
        onPauseRun={onPauseRun}
        onResumeRun={onResumeRun}
        loadHistoryMessages={loadHistoryMessages}
        refreshThreadSummaries={refreshThreadSummaries}
        onSelectThread={onSelectThread}
        onStartNewChat={onStartNewChat}
        runPausing={runPausing}
        runStopping={runStopping}
        onStopRun={onStopRun}
        onSubmitChatMessage={onSubmitChatMessage}
        onResolveExchange={onResolveExchange}
        onToggleHistorySidebar={onToggleHistorySidebar}
        pendingStep={pendingStep}
      />
    </aside>
  )
}
