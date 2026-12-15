import { useState } from 'react'
import { isSensitiveMemory, MAX_MEMORY_ITEMS, MEMORY_ITEM_MAX_LENGTH } from '../lib/memory'
import '../styles/studio-library.css'

type Props = {
  zh: boolean
  items: readonly string[]
  enabled: boolean
  onEnable: (value: boolean) => void
  onSave: (items: string[]) => boolean
}

export function MemoryPanel({ zh, items, enabled, onEnable, onSave }: Props) {
  const [query, setQuery] = useState('')
  const [editor, setEditor] = useState<{ value: string; original?: string } | null>(null)
  const [removing, setRemoving] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const text = editor?.value.trim() ?? ''
  const original = editor?.original
  const matches = items.filter((item) => item.toLowerCase().includes(query.trim().toLowerCase())).reverse()
  const full = items.length >= MAX_MEMORY_ITEMS
  const error = original && !items.includes(original) ? (zh ? '这条记忆已更改，请重新打开。' : 'This memory changed. Reopen it to edit.')
    : isSensitiveMemory(text) ? (zh ? '无法保存敏感内容，请移除密码、验证码、证件号或密钥。' : 'Remove passwords, verification codes, ID numbers or keys before saving.')
    : text !== original && items.includes(text) ? (zh ? '这条记忆已存在。' : 'This memory already exists.')
    : !original && full ? (zh ? '已达上限，请先删除不用的记忆。' : 'Memory is full. Remove an item to make room.')
    : ''
  const reset = () => {
    setEditor(null)
    setRemoving(null)
    setFailed(false)
  }
  const save = (next: string[]) => {
    if (!onSave(next)) {
      setFailed(true)
      return
    }
    if (editor && query.trim() && !text.toLowerCase().includes(query.trim().toLowerCase())) setQuery('')
    reset()
  }
  const search = zh ? '搜索记忆' : 'Search memories'
  const cancel = zh ? '取消' : 'Cancel'
  const failure = failed && <p role="alert">{zh ? '保存失败，请检查存储空间或其他标签页的更改后重试。' : 'Could not save. Check browser storage or changes in another tab and retry.'}</p>
  return (
    <section className="studio-stack">
      <div className="studio-card studio-library-entry">
        <label className="studio-row">
          <input type="checkbox" checked={enabled} onChange={(event) => onEnable(event.target.checked)} />
          {zh ? '启用任务记忆' : 'Use memory in tasks'}
        </label>
        <p className="studio-note">{zh
          ? '记忆保存在当前浏览器中。启用后，任务可记录新的信息，并将相关记忆发送给模型。关闭后仍可管理已有条目。'
          : 'Stored in this browser. When enabled, tasks can save new memories and send relevant ones to the model. You can still edit them when off.'}</p>
      </div>
      {editor ? (
        <form className="studio-stack studio-library-form" onSubmit={(event) => {
          event.preventDefault()
          if (!text || error || original === text) return
          save([...items.filter((item) => item !== original), text])
        }}>
          <label>{zh ? '记忆内容' : 'Memory text'}
            <textarea autoFocus required rows={4} maxLength={MEMORY_ITEM_MAX_LENGTH} value={editor.value}
              onChange={(event) => { setFailed(false); setEditor({ ...editor, value: event.target.value }) }} />
          </label>
          <span className="studio-note">{editor.value.length} / {MEMORY_ITEM_MAX_LENGTH}</span>
          {error && <p role="alert">{error}</p>}
          {failure}
          <div className="studio-row">
            <button type="submit" className="primary" disabled={!!error || !text || original === text}>{zh ? '保存记忆' : 'Save memory'}</button>
            <button type="button" onClick={reset}>{cancel}</button>
          </div>
        </form>
      ) : (
        <>
          <div className="studio-row">
            <button className="primary" type="button" disabled={full} onClick={() => { reset(); setEditor({ value: '' }) }}>{zh ? '新增记忆' : 'New memory'}</button>
            <span className="studio-note">{items.length} / {MAX_MEMORY_ITEMS}</span>
          </div>
          {full && <p className="studio-note">{error}</p>}
          <input type="search" aria-label={search} placeholder={search} value={query}
            onChange={(event) => { setQuery(event.target.value); reset() }} />
          {!matches.length && <p className="studio-note">{items.length ? (zh ? '没有匹配的记忆。' : 'No matching memories.') : (zh ? '还没有记忆。可以先添加一条常用偏好。' : 'Add a preference to get started.')}</p>}
          {matches.map((item) => (
            <article key={item} className="studio-card studio-library-entry">
              <p>{item}</p>
              {removing === item && failure}
              <div className="studio-row">
                {removing === item ? (
                  <>
                    <button key="cancel-delete" type="button" onClick={reset}>{cancel}</button>
                    <button key="confirm-delete" type="button" className="danger" style={{ marginInlineStart: 'auto' }} aria-label={(zh ? '确认删除 ' : 'Confirm deletion ') + item} onClick={() => save(items.filter((current) => current !== item))}>{zh ? '确认删除' : 'Confirm deletion'}</button>
                  </>
                ) : (
                  <>
                    <button type="button" onClick={() => { reset(); setEditor({ original: item, value: item }) }}>{zh ? '编辑' : 'Edit'}</button>
                    <button key="arm-delete" type="button" aria-label={(zh ? '删除 ' : 'Delete ') + item} onClick={() => { setFailed(false); setRemoving(item) }}>{zh ? '删除' : 'Delete'}</button>
                  </>
                )}
              </div>
            </article>
          ))}
        </>
      )}
    </section>
  )
}
