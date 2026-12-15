import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap'
import type { LoadHistoryMessages } from '../hooks/useHistorySearch'
import { useOverlayLayer } from '../hooks/useOverlayLayer'
import { chatExcerpt, chatMarkdown } from '../lib/chatMarkdown'
import { downloadBlob } from '../lib/fileExport'
import { useAppCopy, useAppLocale } from './AppContext'

export function ChatExportDialog({ id, load, close }: { id: string; load: LoadHistoryMessages; close: () => void }) {
  const copy = useAppCopy()
  const zh = useAppLocale() === 'zh-CN'
  const panel = useRef<HTMLElement>(null)
  const [rows, setRows] = useState<ReturnType<typeof chatExcerpt>>()
  const [selected, select] = useState(new Set<number>())
  const [preview, setPreview] = useState('')
  const [failed, setFailed] = useState(false)
  useOverlayLayer(true, close)
  useDialogFocusTrap({ active: true, containerRef: panel })
  useEffect(() => {
    let active = true
    void load(id).then(messages => {
      if (active) setRows(chatExcerpt(messages, copy))
    }).catch(() => { if (active) setFailed(true) })
    return () => { active = false }
  }, [id, load, copy])

  function proceed() {
    if (!rows || !selected.size) return
    if (!preview) return setPreview(chatMarkdown(rows, selected))
    try {
      downloadBlob('webdroid-chat.md', new Blob([preview], { type: 'text/markdown;charset=utf-8' }))
      close()
    } catch {
      setFailed(true)
    }
  }

  return createPortal(<div className="sensitive-action-dialog-page" role="dialog" aria-modal="true" aria-labelledby="excerpt-title" onClick={close}>
    <section className="sensitive-action-dialog-panel chat-excerpt" ref={panel} onClick={e => e.stopPropagation()}>
      <header className="sensitive-action-dialog-header"><h2 id="excerpt-title">{preview ? (zh ? 'Markdown 预览' : 'Markdown preview') : (zh ? '选择要导出的消息' : 'Choose messages')}</h2></header>
      <p className="sensitive-action-dialog-message">{zh ? '只导出所选文字。常见隐私已尝试隐藏，请在下载前核对。' : 'Selected text only. Automatic masking can miss private details. Review before downloading.'}</p>
      {failed && <p role="alert">{copy.historyExportFailed}</p>}
      {preview ? <pre tabIndex={0}>{preview}</pre> : !rows ? !failed && copy.loadingPanel : !rows.length ? copy.historyEmpty : <>
        <label><input type="checkbox" checked={selected.size === rows.length} onChange={e => select(new Set(e.target.checked ? rows.keys() : []))}/>
          {zh ? '全选' : 'Select all'} · {selected.size} / {rows.length}</label>
        <div className="chat-excerpt-list">
          {rows.map(({role, text}, i) => <label key={i}>
            <input type="checkbox" checked={selected.has(i)} onChange={e => {
              const next = new Set(selected)
              if (e.target.checked) next.add(i)
              else next.delete(i)
              select(next)
            }}/>
            <span><b>{role}</b> · {text.slice(0, 120)}{text.length > 120 ? '…' : ''}</span>
          </label>)}
        </div>
      </>}
      <div className="sensitive-action-dialog-actions">
        <button type="button" onClick={() => preview ? setPreview('') : close()}>{preview ? (zh ? '重新选择' : 'Back') : copy.cancel}</button>
        <button type="button" className="primary" disabled={!selected.size} onClick={proceed}>{preview ? (zh ? '下载 .md' : 'Download .md') : (zh ? '预览' : 'Preview')}</button>
      </div>
    </section>
  </div>, document.body)
}
