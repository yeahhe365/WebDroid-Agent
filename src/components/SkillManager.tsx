import { ChevronDown, Download, Pause, Play, Trash2, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { APP_COPY, type Locale } from '../lib/appCopy'
import type { DraftedSkill, SkillStatus, SkillText } from '../lib/skillDraft'
import { exportSkill, previewSkill, SKILL_FILE_LIMIT } from '../lib/skillExchange'
import { downloadJsonFile } from '../lib/fileExport'
import {
  commitSkill,
  deleteSkill,
  loadSkillPreferences,
  loadSkills,
  MAX_SKILLS,
  saveSkillPreferences,
  setSkillStatus,
  subscribeSkills,
} from '../lib/skillStore'
import { ConfirmDialog } from './ConfirmDialog'
import { Button, Input, Textarea } from './primitives'
import '../styles/skill-manager.css'

const labels = {
  'zh-CN': {
    title: '技能库', rules: '技能如何启用和暂停？',
    import: '导入技能', paste: '粘贴技能', file: '选择文件', preview: '预览技能', accept: '收下技能',
    importHint: '可用导出的 JSON，或用 TXT、Markdown 文本。首行写名称，后面每行一步。文件上限 32 KB。',
    invalid: '请检查格式和敏感信息。名称最多 60 字，最多 24 步，每步最多 160 字。',
    duplicate: '已有同名技能，请修改名称。', changed: '此技能已更改。请重新打开后再编辑。', full: '技能库已满。请先删除不再使用的技能。',
    edit: '编辑', save: '保存修改', name: '技能名称', when: '适用场景', app: '应用（可选）', steps: '步骤（每行一步）',
    review: '请核对步骤。收下、修改或恢复版本后，技能默认暂停，恢复试用后才会提供给模型。',
    history: '历史版本', restore: '恢复此版本', previous: '仅保留最近 5 个旧版本。恢复后会另存为新版本。',
    share: '分享', copy: '复制技能', copied: '已复制', download: '导出 JSON', imported: '本地导入',
    private: '仅分享当前技能文字。已隐藏常见的手机号和邮箱，请确认没有其他私人信息。',
    copyError: '无法复制，请选择导出文件。',

    learning: '自动学习',
    learningHint: '从已核实的任务生成草稿并记录使用效果。',
    suggestions: '技能建议',
    suggestionsHint: '遇到相似任务时，向模型提供可用步骤。',
    empty: '还没有技能。系统会在核实多步任务完成后，尝试保存技能草稿。',
    disabled: '还没有技能。开启自动学习后，系统会从已完成的任务中学习。',
    rule: '试用技能也可被推荐。实际采用并核实成功后自动启用。最近三次有效结果中有两次失败会自动暂停。未采用、取消和设备掉线不计分。',
    trial: '试用中', enabled: '已启用', paused: '已暂停', autoPaused: '自动暂停',
    activate: '启用', pause: '暂停', resume: '恢复试用',
    source: '来源', chat: '会话', run: '运行', unknown: '未记录来源',
    last: '最近建议', adopted: '已采用', skipped: '未采用', never: '暂无建议记录',
    recent: '近期效果（从新到旧）', success: '成功', failure: '失败', unscored: '暂无有效结果',
    confirm: '删除技能？',
    deleteChanged: '技能已更改或移除。请重新核对后再删除。',
    confirmText: (title: string) => `将删除「${title}」的步骤、历史版本和使用记录。此操作无法撤销。`,
    error: '未能保存更改。请检查浏览器存储权限和剩余空间后重试。',
  },
  'en-US': {
    title: 'Skill library', rules: 'When do skills activate or pause?',
    import: 'Import skill', paste: 'Paste skill', file: 'Choose file', preview: 'Preview skill', accept: 'Accept skill',
    importHint: 'Use an exported JSON file, TXT or Markdown. Start with the name, then add one step per line. Maximum file size is 32 KB.',
    invalid: 'Check the format and remove sensitive data. Use up to 60 characters for the title and 24 steps of up to 160 characters each.',
    duplicate: 'Choose a different name. This one is in use.', changed: 'The skill has changed. Reopen it before editing.', full: 'The library is full. Remove an unused skill first.',
    edit: 'Edit', save: 'Save changes', name: 'Skill name', when: 'When to use', app: 'App (optional)', steps: 'Steps (one per line)',
    review: 'Review the steps. Imported, edited and restored skills stay paused until you resume their trial.',
    history: 'Version history', restore: 'Restore this version', previous: 'The last 5 versions are kept. Restoring creates a new version.',
    share: 'Share', copy: 'Copy skill', copied: 'Copied', download: 'Export JSON', imported: 'Imported locally',
    private: 'Shares the current recipe only. Common mobile numbers and email addresses are masked. Check for other private details.',
    copyError: 'Copy failed. Try exporting a file.',

    learning: 'Automatic learning',
    learningHint: 'Draft skills from verified tasks and track results.',
    suggestions: 'Skill suggestions',
    suggestionsHint: 'Offer relevant steps to the model for similar tasks.',
    empty: 'No skills yet. Verified tasks with multiple steps can become drafts.',
    disabled: 'No skills yet. Turn on automatic learning to draft skills from completed tasks.',
    rule: 'Trial skills can be suggested. A verified success after use enables a skill. Two failures in the last three scored runs pause it. Unused suggestions, cancellations and disconnects do not count.',
    trial: 'Trial', enabled: 'Enabled', paused: 'Paused', autoPaused: 'Auto-paused',
    activate: 'Enable', pause: 'Pause', resume: 'Resume trial',
    source: 'Source', chat: 'Chat', run: 'Run', unknown: 'Source unavailable',
    last: 'Last suggestion', adopted: 'Used', skipped: 'Unused', never: 'No suggestions yet',
    recent: 'Recent results, newest first', success: 'Success', failure: 'Failure', unscored: 'No scored runs yet',
    confirm: 'Delete skill?',
    deleteChanged: 'This skill changed or was removed. Review it before deleting.',
    confirmText: (title: string) => `This will permanently delete the steps, versions and usage history for “${title}”.`,
    error: 'Changes could not be saved. Check browser storage permissions and available space.',
  },
}

function readLibrary() {
  return { preferences: loadSkillPreferences(), skills: loadSkills() }
}

export function SkillManager({ locale }: { locale: Locale }) {
  const text = labels[locale]
  const copy = APP_COPY[locale]
  const [{ preferences, skills }, setLibrary] = useState(readLibrary)
  const [importing, setImporting] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<DraftedSkill | null>(null)
  const [failure, setFailure] = useState<'error' | 'deleteChanged' | null>(null)

  useEffect(() => subscribeSkills(() => setLibrary(readLibrary())), [])

  function toggle(name: keyof typeof preferences, checked: boolean) {
    setFailure(saveSkillPreferences({ ...loadSkillPreferences(), [name]: checked }) ? null : 'error')
  }

  return (
    <section className="skill-manager" aria-label={text.title}>
      <div className="skill-actions">
        <span className="skill-hint">{skills.length} / {MAX_SKILLS}</span>
        <Button variant="primary" onClick={() => setImporting(true)} disabled={importing}><Upload size={15} />{text.import}</Button>
      </div>
      {importing && <ImportSkill locale={locale} onClose={() => setImporting(false)} />}
      <div className="skill-preferences">
        {(['learning', 'suggestions'] as const).map((name) => (
          <label key={name} className="toggle">
            <span>{text[name]}<small>{text[`${name}Hint`]}</small></span>
            <input
              type="checkbox"
              aria-label={text[name]}
              aria-description={text[`${name}Hint`]}
              checked={preferences[name]}
              onChange={(event) => toggle(name, event.target.checked)}
            />
          </label>
        ))}
      </div>
      {failure && <p className="settings-error" role="alert">{text[failure]}</p>}
      <details className="skill-hint"><summary>{text.rules}</summary>{text.rule}</details>
      {skills.length === 0 && (
        <p className="skill-hint">{preferences.learning ? text.empty : text.disabled}</p>
      )}
      {skills.map((skill) => (
        <SkillRow
          key={skill.id}
          locale={locale}
          skill={skill}
          onChange={(status) => setFailure(setSkillStatus(skill.id, status) ? null : 'error')}
          onDelete={() => setPendingDelete(skill)}
        />
      ))}
      {pendingDelete && (
        <ConfirmDialog
          open
          danger
          title={text.confirm}
          message={text.confirmText(pendingDelete.title)}
          cancelLabel={copy.cancel}
          confirmLabel={copy.deleteThreadAction}
          onCancel={() => setPendingDelete(null)}
          onConfirm={() => {
            const result = deleteSkill(pendingDelete)
            if (result === 'changed') setLibrary(readLibrary())
            setFailure(result === 'changed' ? 'deleteChanged' : result ? null : 'error')
            setPendingDelete(null)
          }}
        />
      )}
    </section>
  )
}

function SkillRow({ locale, skill, onChange, onDelete }: {
  locale: Locale
  skill: DraftedSkill
  onChange: (status: SkillStatus) => void
  onDelete: () => void
}) {
  const text = labels[locale]
  const [panel, setPanel] = useState<'share' | 'history' | DraftedSkill | null>(null)
  const close = () => setPanel(null)
  const status = skill.status ?? 'trial'
  const { source, lastSuggestion, recent } = skill
  const date = (at: number) => new Date(at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })

  return (
    <details className="skill-row">
      <summary>
        <ChevronDown size={16} aria-hidden="true" />
        <strong>{skill.title}</strong>
        <span className="skill-badge" data-tone={status}>
          {status === 'paused' && skill.autoPaused ? text.autoPaused : text[status]}
        </span>
      </summary>
      <div className="skill-body">
        <dl>
          <dt>{text.source}</dt>
          <dd>
            {[skill.app, skill.createdAt > 0 && date(skill.createdAt),
              source ? `${text.chat} ${source.threadId}` : skill.version ? text.imported : text.unknown,
              source?.runId && `${text.run} ${source.runId}`].filter(Boolean).join(' · ')}
          </dd>
          <dt>{text.last}</dt>
          <dd>
            {lastSuggestion
              ? [lastSuggestion.adopted ? text.adopted : text.skipped, date(lastSuggestion.at),
                  lastSuggestion.runId && `${text.run} ${lastSuggestion.runId}`].filter(Boolean).join(' · ')
              : text.never}
          </dd>
          <dt>{text.recent}</dt>
          <dd className="skill-results">
            {recent?.length ? recent.map((outcome, index) => (
              <span key={index} className="skill-badge" data-tone={outcome}>{text[outcome]}</span>
            )) : text.unscored}
          </dd>
        </dl>
        <ol>{skill.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
        <div className="skill-actions">
          {status === 'trial' && (
            <Button variant="primary" onClick={() => onChange('enabled')}>{text.activate}</Button>
          )}
          {status === 'paused' ? (
            <Button onClick={() => onChange('trial')}><Play size={14} />{text.resume}</Button>
          ) : (
            <Button onClick={() => onChange('paused')}><Pause size={14} />{text.pause}</Button>
          )}
          <Button onClick={() => setPanel(skill)}>{text.edit}</Button>
          <Button onClick={() => setPanel('share')}>{text.share}</Button>
          {!!skill.history?.length && <Button onClick={() => setPanel('history')}>{text.history}</Button>}
          <Button variant="danger" onClick={onDelete}>
            <Trash2 size={14} />{APP_COPY[locale].deleteThreadAction}
          </Button>
        </div>
        {panel === 'share' && <ShareSkill key={skill.version} locale={locale} skill={skill} onClose={close} />}
        {panel === 'history' && <SkillHistory locale={locale} skill={skill} onClose={close} />}
        {panel && typeof panel === 'object' && <SkillEditor locale={locale} original={panel} initial={panel} onClose={close} />}
      </div>
    </details>
  )
}

type PanelProps = { locale: Locale; onClose: () => void }
type SkillProps = PanelProps & { skill: DraftedSkill }
type SaveError = Exclude<ReturnType<typeof commitSkill>, 'saved'>

function ImportSkill({ locale, onClose }: PanelProps) {
  const text = labels[locale]
  const picker = useRef<HTMLInputElement>(null)
  const [input, setInput] = useState('')
  const [preview, setPreview] = useState<SkillText | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  function check(source: string) {
    const parsed = previewSkill(source)
    setPreview(parsed)
    setError(!parsed)
  }
  async function read(file: File) {
    if (file.size > SKILL_FILE_LIMIT || !/\.(txt|md|json)$/i.test(file.name)) return setError(true)
    setBusy(true)
    try {
      check(await file.text())
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  if (preview) return <SkillEditor locale={locale} initial={preview} onClose={onClose} />
  return (
    <div className="skill-editor">
      <p className="skill-hint">{text.importHint}</p>
      <Button disabled={busy} onClick={() => picker.current?.click()}>{text.file}</Button>
      <input hidden ref={picker} type="file" aria-label={text.file} accept=".txt,.md,.json" disabled={busy} onChange={(e) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) void read(file)
      }} />
      <label>{text.paste}<Textarea rows={4} disabled={busy} value={input} onChange={(e) => setInput(e.target.value)} /></label>
      {error && <span role="alert">{text.invalid}</span>}
      <div className="skill-results">
        <Button variant="primary" disabled={busy || !input.trim()} onClick={() => check(input)}>{text.preview}</Button>
        <Button onClick={onClose}>{APP_COPY[locale].cancel}</Button>
      </div>
    </div>
  )
}

function SkillEditor({ locale, original, initial, onClose }: PanelProps & { original?: DraftedSkill; initial: SkillText }) {
  const text = labels[locale]
  const [error, setError] = useState<SaveError | null>(null)
  const [title, setTitle] = useState(initial.title)
  const [app, setApp] = useState(initial.app ?? '')
  const [whenToUse, setWhen] = useState(initial.whenToUse)
  const [body, setBody] = useState(initial.steps.join('\n'))
  function submit() {
    const steps = body.split('\n').filter((line) => line.trim())
    const result = commitSkill({ title, app, whenToUse, steps }, original)
    if (result === 'saved') onClose()
    else setError(result)
  }
  return (
    <div className="skill-editor">
      <strong>{original ? text.edit : text.preview}</strong>
      <p className="skill-hint">{text.review}</p>
      <label>{text.name}<Input value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label>{text.app}<Input value={app} onChange={(e) => setApp(e.target.value)} /></label>
      <label>{text.when}<Textarea rows={2} value={whenToUse} onChange={(e) => setWhen(e.target.value)} /></label>
      <label>{text.steps}<Textarea rows={5} value={body} onChange={(e) => setBody(e.target.value)} /></label>
      {error && <span role="alert">{text[error]}</span>}
      <div className="skill-results">
        <Button variant="primary" onClick={submit}>{original ? text.save : text.accept}</Button>
        <Button onClick={onClose}>{APP_COPY[locale].cancel}</Button>
      </div>
    </div>
  )
}

function SkillHistory({ locale, skill, onClose }: SkillProps) {
  const text = labels[locale]
  const [error, setError] = useState<SaveError | null>(null)
  return (
    <div className="skill-editor">
      <p className="skill-hint">{text.previous} {text.review}</p>
      {skill.history?.map((item, index) => (
        <details key={`${skill.version}-${index}`}>
          <summary>v{(skill.version ?? 1) - index - 1} · {item.title} · {new Date(item.replacedAt).toLocaleString(locale)}</summary>
          <p>{[item.app, item.whenToUse].filter(Boolean).join(' · ')}</p>
          <ol>{item.steps.map((step, i) => <li key={i}>{step}</li>)}</ol>
          <Button onClick={() => {
            const result = commitSkill(item, skill)
            if (result === 'saved') onClose()
            else setError(result)
          }}>{text.restore}</Button>
        </details>
      ))}
      {error && <span role="alert">{text[error]}</span>}
      <Button onClick={onClose}>{APP_COPY[locale].cancel}</Button>
    </div>
  )
}

function ShareSkill({ locale, skill, onClose }: SkillProps) {
  const text = labels[locale]
  const file = exportSkill(skill)
  const json = JSON.stringify(file, null, 2)
  const [copy, setCopy] = useState<'copied' | 'copyError' | null>(null)
  async function share() {
    try {
      await navigator.clipboard.writeText(json)
      setCopy('copied')
    } catch {
      setCopy('copyError')
    }
  }
  return (
    <div className="skill-editor">
      {file ? <>
        <p className="skill-hint">{text.private}</p>
        <Textarea aria-label={text.share} readOnly rows={6} value={json} />
        {copy && <span role="status">{text[copy]}</span>}
        <div className="skill-results">
          <Button onClick={() => void share()}>{text.copy}</Button>
          <Button onClick={() => downloadJsonFile('webdroid-skill.json', file)}><Download size={14} />{text.download}</Button>
        </div>
      </> : <span role="alert">{text.invalid}</span>}
      <Button onClick={onClose}>{APP_COPY[locale].cancel}</Button>
    </div>
  )
}
