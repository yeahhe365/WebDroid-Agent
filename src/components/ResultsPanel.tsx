import { useEffect, useState } from 'react'
import type { AgentThread } from '../lib/agentThread'
import {
  changeResult, compareResultLines, readResults, RESULT_BODY_LIMIT, RESULT_LIST_KEY, RESULT_TITLE_LIMIT,
  type ResultList, type ResultVersion,
} from '../lib/resultLists'
import { containsSensitiveData } from '../lib/sensitiveFilter'
import '../styles/result-lists.css'

type Props = { zh: boolean; thread: AgentThread; onDraft: (text: string) => void }
type Edit = { base?: ResultList; title: string; body: string }

export function ResultsPanel({ zh, thread, onDraft }: Props) {
  const [lists, setLists] = useState(readResults)
  const [selected, setSelected] = useState(lists?.[0]?.id ?? '')
  const [edit, setEdit] = useState<Edit>()
  const [deleting, setDeleting] = useState<ResultList>()
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const current = lists?.find(item => item.id === selected)
  const latest = current?.versions[0]
  const replies = thread.messages.filter(message => message.role === 'assistant' && message.content.trim()).reverse()
  const storageError = zh ? '无法读写清单，请检查浏览器存储。' : 'Check browser storage and try again.'

  function reload() {
    const next = readResults()
    setLists(next)
    setSelected(id => next?.some(item => item.id === id) ? id : next?.[0]?.id ?? '')
    setDeleting(undefined)
  }

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== RESULT_LIST_KEY && event.key !== null) return
      reload()
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [])

  function begin(next?: Edit) {
    setError('')
    setDeleting(undefined)
    setEdit(next)
  }

  async function commit() {
    if (waiting || (!edit && !deleting)) return
    setWaiting(true)
    const result = await changeResult(deleting ?? edit?.base, edit)
    setWaiting(false)
    if (typeof result === 'string') {
      if (result === 'stale') reload()
      setError({
        storage: storageError,
        stale: zh ? '清单已在其他页面更改，请核对后再操作。' : 'The list changed in another tab. Review it before continuing.',
        full: zh ? '最多保存 30 份清单。' : 'You can save up to 30 lists.',
        invalid: zh ? '请检查标题和内容长度。' : 'Check the title and body lengths.',
        sensitive: zh ? '请先移除敏感信息。' : 'Remove sensitive information first.',
      }[result])
      setDeleting(undefined)
      return
    }
    setLists(result.lists)
    setSelected(result.id)
    begin()
  }

  const loadReply = (body: string, base?: ResultList) => begin({
    title: base?.versions[0].title ?? body.trim().split('\n')[0].slice(0, 48), body, base,
  })

  return <section className="studio-stack result-lists" inert={waiting} aria-busy={waiting}>
    <p className="studio-note">{zh ? '清单保存在本机浏览器，每份保留最近 10 版。删除会话后清单仍会保留。' : 'Lists keep 10 versions in this browser, even after a chat is deleted.'}</p>
    {(error || !lists) && <p role="alert">{error || storageError}</p>}
    {edit ? <form className="studio-stack" onSubmit={event => { event.preventDefault(); void commit() }}>
      <label>{zh ? '标题' : 'Title'}<input value={edit.title} maxLength={RESULT_TITLE_LIMIT} required disabled={waiting} onChange={e => setEdit({ ...edit, title: e.target.value })} /></label>
      <label>{zh ? '清单内容' : 'List content'}<textarea autoFocus rows={8} required disabled={waiting} maxLength={RESULT_BODY_LIMIT} value={edit.body} onChange={e => setEdit({ ...edit, body: e.target.value })} /></label>
      <small>{edit.body.length.toLocaleString()} / {RESULT_BODY_LIMIT.toLocaleString()}</small>
      <div className="studio-row">
        <button className="primary" disabled={waiting || !edit.title.trim() || !edit.body.trim()}>{edit.base ? zh ? '保存新版本' : 'Save version' : zh ? '保存清单' : 'Save list'}</button>
        {edit.base && error && <button type="button" disabled={waiting} onClick={() => begin({ ...edit, base: undefined })}>{zh ? '改为新清单' : 'Make a copy'}</button>}
        <button type="button" disabled={waiting} onClick={() => begin()}>{zh ? '取消' : 'Cancel'}</button>
      </div>
    </form> : <>
      <div className="studio-row">
        <button className="primary" onClick={() => loadReply('')}>{zh ? '新建清单' : 'New list'}</button>
        {!lists && <button onClick={() => { reload(); setError('') }}>{zh ? '重试' : 'Retry'}</button>}
      </div>
      {current && latest && <>
        <label>{zh ? '已存清单' : 'Saved lists'}
          <select value={current.id} onChange={event => { setSelected(event.target.value); begin() }} disabled={waiting}>
            {lists?.map((list, index) => <option key={list.id} value={list.id}>{index + 1} · {list.versions[0].title}</option>)}
          </select>
        </label>
        <ResultViewer key={`${current.id}-${latest.version}`} list={current} zh={zh} begin={begin} onDraft={onDraft} />
        {deleting ? <div className="studio-row">
          <span>{zh ? '删除清单和所有历史版本？' : 'Delete this list and its history?'}</span>
          <button disabled={waiting} onClick={() => setDeleting(undefined)}>{zh ? '取消' : 'Cancel'}</button>
          <button className="result-delete" disabled={waiting} onClick={() => void commit()}>{zh ? '确认删除' : 'Confirm deletion'}</button>
        </div> : <div className="studio-row"><button className="result-delete" onClick={() => setDeleting(current)}>{zh ? '删除清单' : 'Delete list'}</button></div>}
      </>}
      {replies.length ? <ReplyPicker key={thread.id} replies={replies} zh={zh} current={current} load={loadReply} /> :
        <p className="studio-note">{zh ? '收到 AI 回复后，可在这里将它存为清单或更新已有清单。' : 'Save a chat reply here once you have received one.'}</p>}
    </>}
  </section>
}

function ReplyPicker({ zh, replies, current, load }: {
  zh: boolean; replies: AgentThread['messages']; current?: ResultList; load: (body: string, base?: ResultList) => void
}) {
  const [id, setId] = useState(replies[0].id)
  const selected = replies.find(item => item.id === id) ?? replies[0]
  const blocked = containsSensitiveData(selected.content)
  return <div className="studio-card studio-stack">
    <label>{zh ? '当前对话的回复' : 'Chat reply'}
      <select value={selected.id} onChange={e => setId(e.target.value)}>
        {replies.map((reply, i) => <option key={reply.id} value={reply.id}>
          {replies.length - i} · {containsSensitiveData(reply.content) ? '••••' : reply.content.slice(0, 56)}
        </option>)}
      </select>
    </label>
    {blocked ? <p className="studio-note">{zh ? '这条回复含有敏感信息，无法直接保存。' : 'This reply contains sensitive information.'}</p> :
      <div className="studio-row">
        <button onClick={() => load(selected.content)}>{zh ? '存为新清单' : 'New list from reply'}</button>
        {current && <button onClick={() => load(selected.content, current)}>{zh ? '更新所选清单' : 'Update selected list'}</button>}
      </div>}
  </div>
}

function ResultViewer({ zh, list, begin, onDraft }: Pick<Props, 'zh' | 'onDraft'> & {
  list: ResultList; begin: (edit: Edit) => void
}) {
  const [index, setIndex] = useState(0)
  const [instruction, setInstruction] = useState('')
  const revision = list.versions[index]
  const previous = list.versions[index + 1]
  const toText = (entry: ResultVersion) => `${entry.title}\n${entry.body}`
  const diff = previous && compareResultLines(toText(revision), toText(previous))
  return <div className="studio-card studio-stack">
    <label>{zh ? '版本历史' : 'Version history'}
      <select value={index} onChange={e => setIndex(Number(e.target.value))}>
        {list.versions.map((entry, i) => <option key={entry.version} value={i}>v{entry.version} · {new Date(entry.savedAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}</option>)}
      </select>
    </label>
    <strong>{revision.title}</strong>
    <div key={revision.version} className="result-text">{revision.body}</div>
    {diff && (diff.reordered || diff.added.length + diff.removed.length > 0) && <details>
      <summary>{zh ? '与上一版对比' : 'Changes from previous version'} · {diff.reordered
        ? zh ? '行顺序已更改' : 'Line order changed'
        : `+${diff.added.length} −${diff.removed.length}`}</summary>
      <div className="result-text">{diff.reordered ? `v${previous.version} · ${toText(previous)}` :
        [diff.added, diff.removed].map((lines, i) => <div key={i} className={i ? 'result-delete' : 'result-added'}>
          {lines.map(line => `${i ? '−' : '+'} ${line}`).join('\n')}
        </div>)}</div>
    </details>}
    <label>{zh ? '下一步要求（可选）' : 'Next step (optional)'}<input value={instruction} onChange={e => setInstruction(e.target.value)} /></label>
    <div className="studio-row">
      <button className="primary" onClick={() => onDraft([toText(revision), instruction.trim()].filter(Boolean).join('\n\n'))}>{zh ? '放入草稿' : 'Add to draft'}</button>
      <button onClick={() => begin({ title: revision.title, body: revision.body, base: list })}>{index ? zh ? '从此版编辑' : 'Edit this version' : zh ? '编辑' : 'Edit'}</button>
    </div>
  </div>
}
