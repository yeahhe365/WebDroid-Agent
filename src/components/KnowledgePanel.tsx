import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { APP_CARDS_KEY, BUILT_IN_APP_CARDS, serializeAppCards, type AppCard, type AppCardMap } from '../lib/appCards'
import { containsSensitiveData } from '../lib/sensitiveFilter'
import '../styles/studio-library.css'

type Props = {
  zh: boolean
  cards: AppCardMap
  onChange: (json: string, base: AppCardMap) => boolean
  error?: string | null
}

function isDefault(card: AppCard) {
  const base = BUILT_IN_APP_CARDS[card.packageName]
  return base?.title === card.title && base.content === card.content
}

export function KnowledgePanel({ zh, cards, onChange, error }: Props) {
  const [query, setQuery] = useState('')
  const [custom, setCustom] = useState(false)
  const [editing, setEditing] = useState<{ draft: AppCard; source?: AppCard } | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [lockError, setLockError] = useState(false)
  const failure = lockError ? (zh ? '保存失败，请重试。' : 'Could not save. Try again.') : error
  const keyword = query.trim().toLowerCase()
  const entries = Object.values(cards)
  const missing = Object.keys(BUILT_IN_APP_CARDS).filter((id) => !cards[id]).length
  const matches = entries.filter((card) => (!custom || !isDefault(card)) &&
    [card.title, card.packageName, card.content].some((field) => field.toLowerCase().includes(keyword)))
  const edit = (source?: AppCard) => {
    setEditing({ source, draft: source ?? { packageName: '', title: '', content: '' } })
    setDeleting(false)
  }
  const update = async (next: AppCardMap, reveal?: AppCard) => {
    if (saving) return
    setSaving(true)
    setLockError(false)
    const commit = () => onChange(serializeAppCards(next), cards)
    try {
      const saved = navigator.locks ? await navigator.locks.request(APP_CARDS_KEY, commit) : commit()
      if (saved) {
        setEditing(null)
        if (reveal) {
          const matchesQuery = [reveal.title, reveal.packageName, reveal.content]
            .some((field) => field.toLowerCase().includes(keyword))
          if (keyword && !matchesQuery) setQuery('')
          if (custom && isDefault(reveal)) setCustom(false)
        }
      }
    } catch {
      setLockError(true)
    } finally {
      setSaving(false)
    }
  }

  if (editing) {
    const { draft, source } = editing
    const id = draft.packageName.trim()
    const original = Object.hasOwn(BUILT_IN_APP_CARDS, id) ? BUILT_IN_APP_CARDS[id] : undefined
    const changed = source && (cards[id]?.title !== source.title || cards[id]?.content !== source.content)
    const invalid = changed ? (zh ? '卡片已更新，请返回列表后重新编辑。' : 'This card changed. Reopen it to edit.')
      : !source && id && !/^[a-z]\w*(?:\.[a-zA-Z]\w*)+$/.test(id) ? (zh ? '请输入完整的 Android 包名。' : 'Enter a valid Android package name.')
      : !source && Object.hasOwn(cards, id) ? (zh ? '该应用已有卡片，请在列表中编辑。' : 'This app already has a card. Edit it from the list.')
      : containsSensitiveData(`${draft.title}\n${draft.content}`) ? (zh ? '请移除卡片中的敏感信息。' : 'Remove sensitive information from this card.')
      : ''
    const patch = (fields: Partial<AppCard>) => {
      setEditing({ source, draft: { ...draft, ...fields } })
      setDeleting(false)
    }
    return (
      <form className="studio-stack studio-library-form" inert={saving} onSubmit={(event) => {
        event.preventDefault()
        if (invalid || !id || !draft.content.trim() || !draft.title.trim() || deleting) return
        update({ ...cards, [id]: { ...draft, packageName: id } }, { ...draft, packageName: id })
      }}>
        <label>{zh ? '应用名称' : 'App name'}
          <input autoFocus required value={draft.title} onChange={(event) => patch({ title: event.target.value })} />
        </label>
        <label>{zh ? 'Android 包名' : 'Android package'}
          <input required readOnly={!!source} value={draft.packageName} placeholder="com.example.app" spellCheck={false}
            onChange={(event) => patch({ packageName: event.target.value })} />
        </label>
        <label>{zh ? '操作提示' : 'App guidance'}
          <textarea rows={6} required value={draft.content} onChange={(event) => patch({ content: event.target.value })} />
        </label>
        {(invalid || failure) && <p role="alert">{invalid || failure}</p>}
        {deleting ? (
          <div className="studio-row">
            <span>{zh ? '移除已保存的「' + source?.title + '」（' + source?.packageName + '）？' : 'Remove saved “' + source?.title + '” (' + source?.packageName + ')?'}</span>
            <button key="confirm-remove" type="button" className="danger" disabled={!!changed} onClick={() => {
              const next = { ...cards }
              delete next[id]
              update(next)
            }}>{zh ? '确认移除' : 'Confirm removal'}</button>
            <button key="cancel-remove" type="button" onClick={() => setDeleting(false)}>{zh ? '取消' : 'Cancel'}</button>
          </div>
        ) : (
          <div className="studio-row">
            <button type="submit" className="primary" disabled={!!invalid || !id || !draft.title.trim() || !draft.content.trim()}>{zh ? '保存卡片' : 'Save card'}</button>
            <button type="button" onClick={() => setEditing(null)}>{zh ? '取消' : 'Cancel'}</button>
            {original && !isDefault(draft) && <button type="button" onClick={() => patch(original)}>{zh ? '使用内置内容' : 'Use default text'}</button>}
            {source && <button key="arm-remove" type="button" onClick={() => setDeleting(true)}>{zh ? '移除' : 'Remove'}</button>}
          </div>
        )}
      </form>
    )
  }

  const searchLabel = zh ? '搜索应用、包名或提示' : 'Search apps, packages or guidance'
  return (
    <section className="studio-stack" inert={saving}>
      <p className="studio-note">{zh ? '仅将当前应用匹配的操作提示发给模型。请勿填写密码等敏感信息。' : 'Only guidance for the foreground app goes to the model. Keep private information out.'}</p>
      <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={query} onChange={(event) => setQuery(event.target.value)} />
      <div className="studio-row">
        <button type="button" className="studio-library-filter" aria-pressed={custom} onClick={() => setCustom(!custom)}>{zh ? '仅自定义' : 'Custom only'}</button>
        <span className="studio-note" role="status">{matches.length} / {entries.length}</span>
        <button type="button" className="primary" onClick={() => edit()}>{zh ? '新增卡片' : 'New card'}</button>
        {missing > 0 && <button type="button" onClick={() => update({ ...BUILT_IN_APP_CARDS, ...cards })}>
          {zh ? `补齐 ${missing} 张内置卡片` : `Add ${missing} missing defaults`}
        </button>}
      </div>
      {failure && <p role="alert">{failure}</p>}
      {!matches.length && <p className="studio-note">{zh ? '没有匹配的应用卡片。' : 'No matching app cards.'}</p>}
      <div className="studio-grid app-guides">
        {matches.map((card) => (
          <article className="studio-library-entry" key={card.packageName}>
            <details>
              <summary>
                <ChevronDown size={16} aria-hidden="true" />
                <span><strong>{card.title}</strong><small className="studio-note">{card.packageName}</small></span>
                <small>{isDefault(card) ? (zh ? '内置' : 'Built-in') : (zh ? '自定义' : 'Custom')}</small>
              </summary>
              <p>{card.content}</p>
            </details>
            <button type="button" aria-label={`${zh ? '编辑' : 'Edit'} ${card.title}`} onClick={() => edit(card)}>{zh ? '编辑' : 'Edit'}</button>
          </article>
        ))}
      </div>
    </section>
  )
}
