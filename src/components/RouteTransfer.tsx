import { useLayoutEffect, useRef, useState } from 'react'
import { boundPhone } from '../lib/automations'
import { downloadJsonFile } from '../lib/fileExport'
import { exportRoute, previewRoute, type RoutePreview } from '../lib/routeExchange'
import { changeRoute, routeHash, safeRouteText, type Route } from '../lib/routes'
import { describeRouteStep } from '../lib/skillLearning'
import '../styles/route-transfer.css'

type Props = {
  zh: boolean
  route?: Route
  phone?: string
  signal?: AbortSignal
  name?: string
  close: () => void
}

export default function RouteTransfer({ zh, route, phone, signal, name, close }: Props) {
  const t = (cn: string, en: string) => zh ? cn : en
  const [file] = useState(() => route && exportRoute(route))
  const [preview, setPreview] = useState<RoutePreview | undefined>(file?.data)
  const [filename, setFilename] = useState('')
  const [invalid, setInvalid] = useState(Boolean(route && !file))
  const [error, setError] = useState(false)
  const [busy, setBusy] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  const saving = useRef(false)
  const request = useRef(0)
  const connection = useRef(0)
  useLayoutEffect(() => () => { request.current++ }, [])
  // A switch away and back still invalidates the confirmation in progress.
  useLayoutEffect(() => { connection.current++ }, [signal, phone])

  async function read(input: HTMLInputElement) {
    const selected = input.files?.[0]
    if (!selected || saving.current) return
    input.value = ''
    const id = ++request.current
    setFilename(selected.name)
    setError(false)
    setInvalid(false)
    setPreview(undefined)
    const next = await previewRoute(selected)
    if (id !== request.current) return
    setInvalid(!next)
    setPreview(next)
  }
  const ready = phone && boundPhone(phone) && signal && !signal.aborted
  async function save() {
    if (!ready || !phone || !signal || !preview || saving.current || !safeRouteText(preview.title)) return
    const id = ++request.current
    const confirmed = connection.current
    saving.current = true
    setBusy(true)
    setError(false)
    try {
      const device = await routeHash(phone)
      if (request.current !== id) return
      if (!signal.aborted && confirmed === connection.current &&
        changeRoute(undefined, { id: crypto.randomUUID(), device, title: preview.title.trim(), steps: preview.steps })) {
        close()
        return
      }
    } catch { /* Keep the preview for retry. */ }
    if (request.current !== id) return
    saving.current = false
    setBusy(false)
    setError(true)
  }
  const choose = t('选择路线文件', 'Choose a route file')
  return <section className="studio-card studio-stack route-transfer">
    <div className="studio-row">
      <strong>{route ? t('导出路线', 'Export route') : t('导入路线', 'Import route')}</strong>
      {!route && <small className="studio-note">JSON ≤ 64 KiB</small>}
    </div>
    {route ? <p className="studio-note">{t('文件含路线名称、应用包名、控件名称和页面校验信息。分享前请核对。', 'Check the title, package names, control labels and screen fingerprints before sharing.')}</p> :
      <div className="studio-row">
        <input hidden ref={picker} aria-label={choose} type="file" accept=".json,application/json" disabled={busy} onChange={e => void read(e.currentTarget)} />
        <button type="button" disabled={busy} onClick={() => picker.current?.click()}>{filename ? t('重新选择文件', 'Choose another file') : choose}</button>
        <bdi className="route-filename" title={filename} role="status">{filename}</bdi>
      </div>}
    {invalid && <p role="alert">{t('请检查文件大小、格式和步骤。仅支持不含敏感操作的导航路线。', 'Check the size, format and steps. Only navigation routes without sensitive actions are supported.')}</p>}
    {preview && <>
      {route ? <strong>{preview.title}</strong> : <label>{t('路线名称', 'Route name')}
        <input value={preview.title} disabled={busy} maxLength={80} onChange={e => setPreview({ ...preview, title: e.target.value })} />
      </label>}
      {!safeRouteText(preview.title) && <p role="alert">{t('请填写不含敏感信息的名称。', 'Enter a name without sensitive information.')}</p>}
      <ol>{preview.steps.map((step, i) => <li key={i}>
        {describeRouteStep(step, zh)} <small className="studio-note">{step.source}</small>
      </li>)}</ol>
      {!route && <p className="studio-note" aria-live="polite">{ready
        ? t(`绑定到 ${name ?? ''} · ${phone?.slice(-6)}，保存后不会自动回放。`, `Bind to ${name ?? ''} · ${phone?.slice(-6)}. Saving does not start playback.`)
        : t('请选中可稳定识别的空闲手机后保存。', 'Select an idle phone with a stable ID to save.')}</p>}
    </>}
    {error && <p role="alert">{t('保存失败，请核对手机和浏览器存储。', 'Save failed. Check the phone and browser storage.')}</p>}
    <div className="studio-row">
      {file ? <button className="primary" onClick={() => downloadJsonFile('webdroid-route.json', file)}>{t('下载 JSON', 'Download JSON')}</button> :
        preview && <button className="primary" disabled={busy || !ready || !safeRouteText(preview.title)} onClick={save}>{busy ? t('正在保存…', 'Saving…') : t('确认绑定并保存', 'Bind and save')}</button>}
      <button onClick={() => { request.current++; close() }}>{t('返回路线列表', 'Back to routes')}</button>
    </div>
  </section>
}
