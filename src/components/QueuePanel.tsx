import { useState } from 'react'
import type { ChatQueue, QueueItem } from '../hooks/agentRunInteraction'

export function QueuePanel({ queue, zh }: { queue: ChatQueue; zh: boolean }) {
  const [draft, setDraft] = useState<{ item: QueueItem; value: string } | null>(null)
  const [notice, setNotice] = useState('')
  const stale = zh ? '消息已发送或队列已变化，未应用修改。' : 'Message sent or queue changed. No changes applied.'
  const current = queue.items.find((item) => item.id === draft?.item.id && item.message === draft.item.message)
  function startEdit(item: QueueItem) {
    if (item.kind === 'task' && !item.held && !queue.hold(item)) return setNotice(stale)
    setNotice('')
    setDraft({ item, value: item.message })
  }
  function finish(item: QueueItem, content?: string, resumed = false) {
    const updated = content === undefined ? queue.withdraw(item) : queue.edit(item, content)
    if (!updated) return setNotice(stale)
    setDraft(null)
    setNotice(content === undefined ? (zh ? '已撤回消息。' : 'Message withdrawn.') : resumed ? (zh ? '已恢复原文。' : 'Original message resumed.') : (zh ? '已更新消息。' : 'Message updated.'))
  }
  return <div className="studio-stack">
    <p className="studio-note">{zh
      ? '编辑排队任务时，该任务和后续任务会等你确认。补充要求只在发送给模型之前可以修改。'
      : 'Editing a queued task holds it and the tasks after it. Supplements can change until the model receives them.'}</p>
    {queue.setVerifyQueue && <label className="studio-row">
      <input type="checkbox" checked={queue.verifyQueue} onChange={e => queue.setVerifyQueue?.(e.target.checked)} />
      {zh ? '上一项结果未核实时，暂停队列并等我确认' : 'Hold the queue if the previous result is unverified'}
    </label>}
    {notice && <p role="status">{notice}</p>}
    {draft && <section className="studio-card studio-stack">
      <label>{zh ? '编辑消息' : 'Edit message'}
        <textarea rows={4} value={draft.value} onChange={(event) => setDraft({ ...draft, value: event.target.value })} />
      </label>
      {!current && <p role="alert">{stale}</p>}
      <div className="studio-row">
        {current && <button type="button" className="primary" disabled={!draft.value.trim()} onClick={() => finish(current, draft.value)}>
          {zh ? '保存修改' : 'Save changes'}</button>}
        {current?.held ? <button type="button" onClick={() => finish(current, current.message, true)}>
          {zh ? '按原文继续' : 'Resume original'}</button>
          : <button type="button" onClick={() => setDraft(null)}>{zh ? '取消' : 'Cancel'}</button>}
        {current && <button className="danger" type="button" onClick={() => finish(current)}>{zh ? '撤回' : 'Withdraw'}</button>}
      </div>
    </section>}
    {!draft && !queue.items.length && <p>{zh ? '暂无待发送消息。' : 'No messages waiting to be sent.'}</p>}
    {queue.items.map((item) => item === current ? null : <section className="studio-card studio-stack" key={item.id}>
      <strong>{item.kind === 'supplement' ? (zh ? '本轮补充' : 'Current task')
        : item.held ? (zh ? '等待确认' : 'On hold') : (zh ? '排队任务' : 'Queued task')}</strong>
      {item.review && <small>{zh ? '请先核对上一项的结果。' : 'Check the previous result before continuing.'}</small>}
      <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.message}</div>
      <div className="studio-row">
        {item.held && <button type="button" disabled={Boolean(draft)} onClick={() => finish(item, item.message, true)}>{zh ? '按原文继续' : 'Resume original'}</button>}
        <button type="button" disabled={Boolean(draft)} onClick={() => startEdit(item)}>{zh ? '编辑' : 'Edit'}</button>
        <button className="danger" type="button" disabled={Boolean(draft)} onClick={() => finish(item)}>{zh ? '撤回' : 'Withdraw'}</button>
      </div>
    </section>)}
  </div>
}
