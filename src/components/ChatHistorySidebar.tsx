import { Download, History, Search, Trash2, X } from 'lucide-react'
import { IconNewChat } from './icons'
import { Suspense, useRef, useState, useEffect } from 'react'
import type { AppCopy } from '../lib/appCopy'
import type { BusyTask } from '../lib/busyTask'
import { historyChannel, type AgentThreadSummary } from '../lib/threadStore'
import { useHistorySearch, type LoadHistoryMessages } from '../hooks/useHistorySearch'
import { ConfirmDialog } from './ConfirmDialog'
import { useAppLocale } from './AppContext'
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap'
import { useOverlayLayer } from '../hooks/useOverlayLayer'
import { useBodyOverflow } from '../hooks/useBodyOverflow'
import { lazyWithRetry } from '../lib/lazyWithRetry'

const ChatExportDialog = lazyWithRetry(() => import('./ChatExportDialog').then(m => ({ default: m.ChatExportDialog })))

type ChatHistorySidebarProps = {
  activeThreadId: string
  busyTask: BusyTask | null
  copy: AppCopy
  isOpen: boolean
  onClose: () => void
  onDeleteThread: (threadId: string) => void
  onNewChat: () => void
  loadHistoryMessages?: LoadHistoryMessages
  refreshThreadSummaries?: () => void
  onSelectThread: (threadId: string, messageId?: string, query?: string) => void
  threadSummaries: AgentThreadSummary[]
}

const HISTORY_PAGE_SIZE = 100

export function ChatHistorySidebar({
  activeThreadId,
  busyTask,
  copy,
  isOpen,
  onClose,
  onDeleteThread,
  onNewChat,
  loadHistoryMessages,
  refreshThreadSummaries,
  onSelectThread,
  threadSummaries,
}: ChatHistorySidebarProps) {
  const [queryInput, setQueryInput] = useState('')
  const [exportId, setExportId] = useState<string>()
  const [deleteState, setDeleteState] = useState({ isOpen, rows: threadSummaries, target: null as AgentThreadSummary | null })
  if (deleteState.isOpen !== isOpen || deleteState.rows !== threadSummaries) {
    setDeleteState({
      isOpen,
      rows: threadSummaries,
      target: isOpen && deleteState.isOpen && deleteState.target
        ? threadSummaries.find(row => row.id === deleteState.target?.id) ?? null
        : null,
    })
  }
  const deleteTarget = deleteState.target
  const setDeleteTarget = (target: AgentThreadSummary | null) => setDeleteState({ isOpen, rows: threadSummaries, target })
  const [visiblePage, setVisiblePage] = useState({ query: '', count: HISTORY_PAGE_SIZE })
  const sidebarRef = useRef<HTMLElement | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const locale = useAppLocale()
  if (exportId && (!isOpen || !threadSummaries.some(row => row.id === exportId))) setExportId(undefined)

  function clearSearch() {
    setQueryInput('')
    searchRef.current?.focus()
  }

  useBodyOverflow(isOpen)
  useOverlayLayer(isOpen, queryInput ? clearSearch : onClose)
  useDialogFocusTrap({
    active: isOpen,
    containerRef: sidebarRef,
    initialFocusRef: globalThis.matchMedia?.('(pointer: fine) and (min-width: 821px)')?.matches ? searchRef : closeButtonRef,
  })

  useEffect(() => {
    if (!isOpen || !refreshThreadSummaries) return
    void refreshThreadSummaries()
    const channel = historyChannel()
    if (channel) channel.onmessage = refreshThreadSummaries
    window.addEventListener('focus', refreshThreadSummaries)
    return () => {
      window.removeEventListener('focus', refreshThreadSummaries)
      channel?.close()
    }
  }, [isOpen, refreshThreadSummaries])

  const isBusy = Boolean(busyTask)
  const exportLabel = locale === 'zh-CN' ? '导出选中消息' : 'Export selected messages'
  const trimmedQuery = isOpen ? queryInput.trim() : ''
  const normalizedQuery = trimmedQuery.toLocaleLowerCase()
  const { hits, searching, incomplete } = useHistorySearch(normalizedQuery, threadSummaries, loadHistoryMessages)
  const filteredSummaries = normalizedQuery ? threadSummaries.filter(summary =>
    hits?.has(summary.id) || [summary.title, summary.task].some(value =>
      value?.toLocaleLowerCase().includes(normalizedQuery))) : threadSummaries
  const renderedCount = visiblePage.query === normalizedQuery ? visiblePage.count : HISTORY_PAGE_SIZE
  const visibleSummaries = filteredSummaries.slice(0, renderedCount)
  const dateGroups = groupByDate(visibleSummaries, locale)
  const listTitle = trimmedQuery ? (locale === 'zh-CN' ? '搜索结果' : 'Search results') : copy.recentChats
  const emptyLabel =
    threadSummaries.length === 0
      ? copy.historyEmpty
      : trimmedQuery
        ? copy.historyNoMatchesForQuery(trimmedQuery.length > 64 ? `${trimmedQuery.slice(0, 64)}…` : trimmedQuery)
        : copy.historyNoMatches

  return (
    <aside
      className={`chat-history-sidebar ${isOpen ? 'open' : ''}`}
      aria-hidden={!isOpen}
      aria-label={copy.history}
      inert={isOpen ? undefined : true}
      ref={sidebarRef}
      role="complementary"
    >
      <div className="chat-history-header">
        <span>{copy.history}</span>
        <small className="chat-history-count">{threadSummaries.length}</small>
        <button
          type="button"
          className="chat-history-action"
          disabled={isBusy}
          onClick={onNewChat}
          title={isBusy ? copy.waitForCurrentRun : copy.newChat}
        >
          <IconNewChat size={16} strokeWidth={1.8} />
          {copy.newChat}
        </button>
        <button
          type="button"
          ref={closeButtonRef}
          className="icon-button chat-history-close"
          aria-label={copy.closeHistorySidebar}
          title={copy.closeHistorySidebar}
          onClick={onClose}
        >
          <X size={18} />
        </button>
      </div>

      {isOpen && (
        <>
          <div className="chat-history-search">
            <Search size={17} />
            <input
              ref={searchRef}
              type="text"
              id="chat-history-search"
              name="chatHistorySearch"
              autoComplete="off"
              aria-label={copy.historySearchAria}
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder={copy.historySearchPlaceholder}
            />
            {queryInput && (
              <button type="button" aria-label={copy.historySearchClear} title={copy.historySearchClear} onClick={clearSearch}>
                <X size={14} />
              </button>
            )}
          </div>

          <div className="chat-history-list" key={normalizedQuery}>
            {(searching || incomplete) && <p role="status" className="chat-history-status">
              {searching ? copy.historySearching : copy.historySearchIncomplete}
            </p>}
            {filteredSummaries.length === 0 ? searching || incomplete ? null : (
              <div className="chat-history-empty">
                {trimmedQuery ? <Search size={22} /> : <History size={22} />}
                <p>{emptyLabel}</p>
                {threadSummaries.length > 0 && trimmedQuery ? (
                  <button
                    type="button"
                    className="chat-history-empty-action"
                    onClick={clearSearch}
                  >
                    {copy.historySearchClear}
                  </button>
                ) : null}
              </div>
            ) : (
              <section aria-label={listTitle}>
                <h3>{listTitle}{trimmedQuery && ` · ${filteredSummaries.length}`}</h3>
                {dateGroups.map(({ label, rows }) => <div className="chat-history-date-group" key={label}>
                  <h4 className="chat-history-date-label">{label}</h4>
                  <div className="chat-history-items">
                  {rows.map((summary) => {
                    const isActive = summary.id === activeThreadId
                    const hit = hits?.get(summary.id)
                    const hasDistinctTask = Boolean(summary.task.trim() && summary.task.toLocaleLowerCase() !== summary.title.toLocaleLowerCase())
                    return (
                      <div
                        className={`chat-history-item-row ${isActive ? 'active' : ''}`}
                        key={summary.id}
                      >
                        <button
                          type="button"
                          className="chat-history-item"
                          disabled={isBusy}
                          aria-current={isActive ? 'page' : undefined}
                          aria-label={copy.openHistoryThread(summary.title) + (hasDistinctTask ? ' · ' + summary.task : '') + (hit ? ' · ' + hit.snippet : '')}
                          onClick={() => onSelectThread(summary.id, hit?.id, normalizedQuery)}
                          title={isBusy ? copy.waitForCurrentRun : summary.title}
                        >
                          <span
                            className={`chat-history-status-dot status-${summary.status}`}
                            aria-hidden="true"
                          />
                          <span className="chat-history-item-text">
                            <span className="chat-history-item-title">{highlight(summary.title, normalizedQuery)}</span>
                            {hasDistinctTask && <span className="chat-history-item-task">{highlight(summary.task, normalizedQuery)}</span>}
                            {hit && <span className="chat-history-snippet" dir="auto">{highlight(hit.snippet, normalizedQuery)}</span>}
                            <span className="chat-history-item-meta">
                              {formatHistoryTimestamp(summary.updatedAt, locale)}
                            </span>
                          </span>
                        </button>
                        {loadHistoryMessages && <button
                          type="button" className="chat-history-export" disabled={isBusy}
                          title={exportLabel} aria-label={`${exportLabel} · ${summary.title}`}
                          onClick={() => setExportId(summary.id)}
                        ><Download size={15} /></button>}
                        <button
                          type="button"
                          className="chat-history-delete"
                          disabled={isBusy}
                          aria-label={copy.deleteHistoryThread(summary.title)}
                          title={
                            isBusy
                              ? copy.waitForCurrentRun
                              : copy.deleteHistoryThread(summary.title)
                          }
                          onClick={() => setDeleteTarget(summary)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    )
                  })}
                  </div>
                </div>)}
                {visibleSummaries.length < filteredSummaries.length && <button
                  type="button"
                  className="chat-history-empty-action chat-history-more"
                  onClick={() => setVisiblePage({ query: normalizedQuery, count: renderedCount + HISTORY_PAGE_SIZE })}
                >
                  {locale === 'zh-CN' ? '显示更多（' + (filteredSummaries.length - visibleSummaries.length) + '）' : 'Show more (' + (filteredSummaries.length - visibleSummaries.length) + ')'}
                </button>}
              </section>
            )}
          </div>
        </>
      )}
      {isOpen && exportId && loadHistoryMessages && <Suspense fallback={null}>
        <ChatExportDialog key={exportId} id={exportId} load={loadHistoryMessages} close={() => setExportId(undefined)} />
      </Suspense>}
      <ConfirmDialog
        cancelLabel={copy.cancel}
        confirmLabel={copy.deleteThreadAction}
        danger
        message={deleteTarget ? copy.deleteThreadConfirm(deleteTarget.title) : ''}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (deleteTarget) {
            onDeleteThread(deleteTarget.id)
          }
          setDeleteTarget(null)
        }}
        open={deleteTarget !== null}
        title={deleteTarget ? copy.deleteHistoryThread(deleteTarget.title) : ''}
      />
    </aside>
  )
}

function highlight(text: string, query: string) {
  const start = query ? text.toLocaleLowerCase().indexOf(query) : -1
  if (start < 0) return text
  const end = start + query.length
  return <>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</>
}

function formatHistoryTimestamp(timestamp: number, locale: 'en-US' | 'zh-CN') {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return ''
  }

  return new Intl.DateTimeFormat(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date)
}

function groupByDate(rows: AgentThreadSummary[], locale: 'en-US' | 'zh-CN') {
  const now = new Date()
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())
  const groups = new Map<string, AgentThreadSummary[]>()
  for (const row of rows) {
    const date = new Date(row.updatedAt)
    const day = Number.isNaN(date.getTime()) ? Number.NaN : Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
    const age = Number.isNaN(day) ? Infinity : (today - day) / 86_400_000
    const key = age < 1 ? 'today' : age < 2 ? 'yesterday' : age <= 8 ? 'week' : 'older'
    const items = groups.get(key) ?? []
    items.push(row)
    groups.set(key, items)
  }
  const labels = locale === 'zh-CN'
    ? { today: '今天', yesterday: '昨天', week: '近 7 天', older: '更早' }
    : { today: 'Today', yesterday: 'Yesterday', week: 'Previous 7 days', older: 'Older' }
  return [...groups].map(([key, items]) => ({ label: labels[key as keyof typeof labels], rows: items }))
}
