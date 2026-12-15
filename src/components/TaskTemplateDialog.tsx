import { BookmarkPlus, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useBodyOverflow } from '../hooks/useBodyOverflow'
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap'
import { useOverlayLayer } from '../hooks/useOverlayLayer'
import {
  deleteTaskTemplate,
  fillTaskTemplate,
  loadTaskTemplates,
  TASK_TEMPLATES_KEY,
  saveTaskTemplate,
  taskTemplateFields,
  type TaskTemplate,
} from '../lib/taskTemplates'
import { useAppCopy } from './AppContext'
import { Button, IconButton } from './primitives'
import '../styles/task-templates.css'

type Props = {
  source: string
  create: boolean
  onClose: () => void
  onApply: (prompt: string) => void
}

export function TaskTemplateDialog({ source, create, onClose, onApply }: Props) {
  const copy = useAppCopy()
  const panel = useRef<HTMLElement>(null)
  const [{ templates, readFailed }, setLibrary] = useState(loadTaskTemplates)
  const [editing, setEditing] = useState(create)
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState(source)
  const [selected, setSelected] = useState<TaskTemplate | null>(null)
  const [values, setValues] = useState<Record<string, string>>({})
  const [deleting, setDeleting] = useState<string | null>(null)
  const [error, setError] = useState(false)
  const fields = selected ? taskTemplateFields(selected.prompt) : []
  useOverlayLayer(true, onClose)
  useBodyOverflow(true)
  useDialogFocusTrap({ active: true, containerRef: panel })

  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (event.key !== TASK_TEMPLATES_KEY && event.key !== null) return
      setLibrary(loadTaskTemplates())
      setDeleting(null)
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [])

  const save = () => {
    const saved = saveTaskTemplate(name, prompt)
    setError(!saved)
    if (!saved) return
    setLibrary(loadTaskTemplates())
    setName('')
    setPrompt(source)
    setEditing(false)
  }
  const remove = (id: string) => {
    if (deleting !== id) {
      setDeleting(id)
      return
    }
    const removed = deleteTaskTemplate(id)
    setError(!removed)
    if (removed) setLibrary(loadTaskTemplates())
    setDeleting(null)
  }
  const choose = (template: TaskTemplate) => {
    setError(false)
    setDeleting(null)
    setValues(Object.fromEntries(taskTemplateFields(template.prompt).map((field) => [field, ''])))
    setSelected(template)
  }

  return createPortal(
    <div className="sensitive-action-dialog-page" role="dialog" aria-modal="true" aria-label={copy.chatTemplateLibrary} onClick={onClose}>
      <section className="sensitive-action-dialog-panel chat-template-panel" ref={panel} onClick={(event) => event.stopPropagation()}>
        <div className="chat-template-panel-head">
          <h2>{editing ? copy.chatSaveTemplate : selected ? copy.chatTemplateFillTitle(selected.name) : copy.chatTemplateLibrary}</h2>
          <IconButton size="sm" onClick={onClose} aria-label={copy.chatTemplateClose}><X size={16} /></IconButton>
        </div>
        {readFailed || error ? <p role="alert">{readFailed ? copy.chatTemplateReadError : copy.chatTemplateError}</p> : null}
        {editing ? (
          <form className="chat-template-editor" onSubmit={(event) => { event.preventDefault(); save() }}>
            <label>{copy.chatTemplateName}<input required value={name} onChange={(event) => setName(event.target.value)} /></label>
            <label>{copy.chatTemplateContent}<textarea required value={prompt} onChange={(event) => setPrompt(event.target.value)} rows={4} /></label>
            <p>{copy.chatTemplateHint}</p>
            <div className="chat-template-editor-actions">
              <Button size="sm" onClick={onClose}>{copy.cancel}</Button>
              <Button size="sm" variant="primary" type="submit" disabled={!name.trim() || !prompt.trim()}>{copy.chatTemplateSave}</Button>
            </div>
          </form>
        ) : selected ? (
          <form className="chat-template-editor" onSubmit={(event) => {
            event.preventDefault()
            if (fields.every((field) => values[field].trim())) onApply(fillTaskTemplate(selected.prompt, values))
          }}>
            {fields.map((field) => (
              <label key={field}>
                {field}
                <input
                  autoComplete="off"
                  required
                  value={values[field]}
                  onChange={(event) => setValues({ ...values, [field]: event.target.value })}
                />
              </label>
            ))}
            <div className="chat-template-preview">{fillTaskTemplate(selected.prompt, values)}</div>
            <div className="chat-template-editor-actions">
              <Button size="sm" onClick={onClose}>{copy.cancel}</Button>
              <Button size="sm" variant="primary" type="submit" disabled={fields.some((field) => !values[field].trim())}>{copy.chatTemplateApply}</Button>
            </div>
          </form>
        ) : (
          <>
            {templates.length ? (
              <ul className="chat-template-list">
                {templates.map((template) => (
                  <li key={template.id}>
                    <button type="button" className="chat-template-use" aria-label={copy.chatTemplateUse(template.name)} onClick={() => choose(template)}>
                      <strong>{template.name}</strong>
                      <span>{template.prompt}</span>
                    </button>
                    {deleting === template.id ? (
                      <span className="chat-template-delete-confirm">
                        <Button size="sm" onClick={() => setDeleting(null)}>{copy.cancel}</Button>
                        <Button size="sm" variant="danger" onClick={() => remove(template.id)}>{copy.chatTemplateConfirmDelete}</Button>
                      </span>
                    ) : (
                      <IconButton size="sm" aria-label={copy.chatTemplateDelete(template.name)} onClick={() => remove(template.id)}><Trash2 size={15} /></IconButton>
                    )}
                  </li>
                ))}
              </ul>
            ) : readFailed ? null : <p>{copy.chatTemplateEmpty}</p>}
            <Button size="sm" variant="secondary" onClick={() => { setEditing(true); setDeleting(null); setError(false) }}>
              <BookmarkPlus size={15} />{copy.chatSaveTemplate}
            </Button>
          </>
        )}
      </section>
    </div>,
    document.body,
  )
}
