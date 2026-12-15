import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { ScanLine } from 'lucide-react'
import { askScreen, cropScreen, screenRegion, type Region } from '../lib/askScreen'
import { changeResult } from '../lib/resultLists'
import type { ModelConfig, OpenAiClient } from '../lib/openAiTypes'
import type { ModelScreenshotView } from '../lib/screenshot'
import '../styles/ask-screen.css'

type Props = {
  zh: boolean
  screen: ModelScreenshotView | null
  client: OpenAiClient
  model: ModelConfig
  ready: boolean
  onDevices?: () => void
  onRefresh?: () => Promise<void>
  refreshing?: boolean
  busy?: boolean
  onDraft?: (text: string) => void
}

export function AskScreenPanel({ screen, zh, onDevices, onRefresh, refreshing, busy, ...props }: Props) {
  // Never let a late reply or an old selection attach to a replacement frame.
  const [frame, setFrame] = useState({ screen, id: 0 })
  const [question, setQuestion] = useState('')
  const [capturing, setCapturing] = useState(false)
  const [failed, setFailed] = useState(false)
  if (frame.screen !== screen) setFrame({ screen, id: frame.id + 1 })
  const pending = refreshing || capturing
  const t = (cn: string, en: string) => zh ? cn : en
  if (!screen && !onRefresh) return <div className="studio-stack ask-screen-empty">
    <ScanLine size={42} aria-hidden="true" />
    <h3>{t('连接手机后即可框选提问', 'Connect a phone to ask about its screen')}</h3>
    <p className="studio-note">{t('在截图上框选区域，确认后只发送选区和问题。', 'Select part of a screenshot. Only the crop and your question are sent after confirmation.')}</p>
    {onDevices && <button type="button" className="primary" onClick={onDevices}>{t('前往设备管理', 'Open devices')}</button>}
  </div>
  async function refresh() {
    if (!onRefresh || pending || busy) return
    setFrame({ screen, id: frame.id + 1 })
    setCapturing(true)
    setFailed(false)
    try { await onRefresh() }
    catch { setFailed(true) }
    finally { setCapturing(false) }
  }
  return <div className="studio-stack">
    {onRefresh && <div className="studio-row">
      <button type="button" disabled={pending || busy} onClick={refresh}>
        {pending ? t('正在刷新…', 'Refreshing…') : t('刷新画面', 'Refresh screen')}
      </button>
    </div>}
    {!pending && (failed || !screen || !/^data:image\/(png|jpe?g|webp);base64,/i.test(screen.dataUrl)
      ? <p className="studio-note">{t('未能获取当前画面，请重新刷新。', 'No current screenshot. Try refreshing again.')}</p>
      : <CropQuestion key={frame.id} {...props} zh={zh} src={screen.dataUrl} question={question} setQuestion={setQuestion} />)}
  </div>
}

function CropQuestion({ src, zh, ready, client, model, question, setQuestion, onDraft }: Omit<Props, 'screen'> & {
  src: string; question: string; setQuestion: (text: string) => void
}) {
  const image = useRef<HTMLImageElement>(null)
  const drag = useRef<{ clientX: number; clientY: number; pointerId: number; rect: DOMRect } | null>(null)
  const request = useRef<AbortController | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  const [region, setRegion] = useState<Region | null>(null)
  const [crop, setCrop] = useState<ModelScreenshotView | null>(null)
  const [answer, setAnswer] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const t = (cn: string, en: string) => zh ? cn : en
  useEffect(() => () => request.current?.abort(), [])

  function clear() {
    drag.current = null
    setCrop(null)
    setRegion(null)
    setAnswer('')
    setError('')
  }

  function select(next: Region) {
    clear()
    if (!image.current) return
    try {
      const preview = cropScreen(image.current, next)
      if (!preview) return setError(t('请选择局部区域，避开整屏或过小的选区。', 'Select part of the screen, leaving a margin.'))
      setRegion(next)
      setCrop(preview)
    } catch {
      setError(t('无法裁剪，请刷新画面后重试。', 'Could not crop. Refresh the screen and try again.'))
    }
  }

  function pointer(event: PointerEvent<HTMLImageElement>) {
    if (loading || !size.width) return
    if (event.type === 'pointerdown') {
      if (drag.current) return clear()
      if (event.button !== 0 || (event.isPrimary === false && event.pointerType === 'touch')) return
      event.currentTarget.setPointerCapture?.(event.pointerId)
      clear()
      drag.current = { clientX: event.clientX, clientY: event.clientY, pointerId: event.pointerId, rect: event.currentTarget.getBoundingClientRect() }
      return
    }
    const start = drag.current
    if (!start || event.pointerId !== start.pointerId) return
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width !== start.rect.width || rect.height !== start.rect.height || rect.top !== start.rect.top || rect.left !== start.rect.left) return clear()
    const next = screenRegion(start, event, rect, size)
    if (event.type === 'pointerup') select(next)
    else setRegion(next)
  }

  async function submit() {
    if (!ready || !crop || !question.trim() || request.current) return
    const controller = new AbortController()
    request.current = controller
    setLoading(true)
    setError('')
    setAnswer('')
    try {
      const text = await askScreen(client, model, crop, question, controller.signal, zh)
      if (controller.signal.aborted) return
      if (text) setAnswer(text)
      else setError(t('模型未返回有效回答。手机未执行任何操作。', 'No valid answer was returned. No phone action was taken.'))
    } catch {
      if (!controller.signal.aborted) setError(t('请求失败，请检查视觉模型配置后重试。', 'Request failed. Check the vision model and try again.'))
    } finally {
      if (request.current === controller) {
        request.current = null
        setLoading(false)
      }
    }
  }

  return <div className="studio-stack">
    <p className="studio-note">{t('在截图上拖动框选。确认后仅发送预览区域和问题，手机不会执行操作。', 'Drag over the screenshot. Only the preview and your question will be sent. No phone actions will run.')}</p>
    <div className="ask-screen-layout">
      <div className="ask-screen-stage">
        <div className="ask-screen-image">
          <img ref={image} draggable={false} src={src} alt={t('框选截图区域', 'Select a screenshot area')}
            onLoad={({ currentTarget: img }) => setSize({width: img.naturalWidth, height: img.naturalHeight})}
            onError={() => setError(t('无法显示截图，请刷新画面。', 'Could not display the image. Refresh the screen.'))}
            onPointerDown={pointer} onPointerMove={pointer} onPointerUp={pointer}
            onPointerCancel={() => { if (drag.current) clear() }} onLostPointerCapture={() => { if (drag.current) clear() }} />
          {region && <span style={{
            left: `${region.x / size.width * 100}%`, top: `${region.y / size.height * 100}%`,
            width: `${region.width / size.width * 100}%`, height: `${region.height / size.height * 100}%`,
          }} />}
        </div>
      </div>
      <div className="studio-stack">
        {size.width > 0 && <details className="ask-screen-manual">
          <summary>{t('按像素框选', 'Select by pixels')} · {size.width} × {size.height}</summary>
          <form className="studio-grid" onChange={() => { setCrop(null); setAnswer('') }} onSubmit={event => {
            event.preventDefault()
            const data = new FormData(event.currentTarget)
            if (!loading) select({x: Number(data.get('x')), y: Number(data.get('y')), width: Number(data.get('width')), height: Number(data.get('height'))})
          }}>
            {(['x', 'y', 'width', 'height'] as const).map((key, index) => <label key={key}>
              {['X', 'Y', t('宽', 'Width'), t('高', 'Height')][index]}
              <input key={region?.[key]} name={key} type="number" required min={index < 2 ? 0 : 2} max={index % 2 ? size.height : size.width}
                defaultValue={region?.[key] ?? (index < 2 ? 0 : '')} disabled={loading} />
            </label>)}
            <button disabled={loading}>{t('预览选区', 'Preview crop')}</button>
          </form>
        </details>}
        {crop && <div className="studio-card">
          <div className="studio-row"><strong>{t('发送预览', 'Preview')} · {crop.screen.width} × {crop.screen.height}</strong>
            <button type="button" disabled={loading} onClick={clear}>{t('重选', 'Clear')}</button></div>
          <img className="ask-screen-preview" src={crop.dataUrl} alt={t('即将发送的局部截图', 'Crop to send')} />
        </div>}
        <label>{t('关于选区的问题', 'Question about this area')}
          <textarea rows={3} maxLength={2000} value={question} disabled={loading} onChange={event => {setQuestion(event.target.value); setAnswer('')}}
            placeholder={t('例如，比较这两款商品的参数', 'Compare the specifications of these two items')} />
        </label>
        {!ready && <p className="studio-note">{t('请先配置视觉模型。', 'Configure a vision model first.')}</p>}
        {error && <p role="alert">{error}</p>}
        <div className="studio-row">
          <button type="button" className="primary" disabled={!ready || !crop || !question.trim() || loading} onClick={submit}>
            {loading ? t('分析中…', 'Analyzing…') : t('确认发送选区并提问', 'Send crop and ask')}
          </button>
          {loading && <button type="button" onClick={() => { request.current?.abort(); request.current = null; setLoading(false) }}>{t('取消', 'Cancel')}</button>}
        </div>
        {answer && <Answer zh={zh} question={question} answer={answer} onDraft={onDraft} />}
      </div>
    </div>
  </div>
}

function Answer({ zh, question, answer, onDraft }: Pick<Props, 'zh' | 'onDraft'> & { question: string; answer: string }) {
  const [copied, setCopied] = useState(false)
  const [save, setSave] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [error, setError] = useState('')
  const t = (cn: string, en: string) => zh ? cn : en
  async function saveText() {
    setSave('saving')
    setError('')
    const result = await changeResult(undefined, {
      title: question.trim().split('\n')[0].slice(0, 48), body: `${question.trim()}\n\n${answer}`,
    })
    if (typeof result !== 'string') return setSave('saved')
    setSave('idle')
    setError(result === 'sensitive' ? t('问答含有敏感信息，无法保存。', 'Sensitive text cannot be saved.')
      : result === 'full' ? t('清单已满，请先清理。', 'The list library is full.')
      : result === 'invalid' ? t('内容过长，无法保存。', 'The text is too long to save.')
      : t('保存失败，请检查浏览器存储。', 'Could not save. Check browser storage.'))
  }
  async function copy() {
    setError('')
    try { await navigator.clipboard.writeText(answer); setCopied(true) }
    catch { setError(t('复制失败，请手动选择文字。', 'Select and copy the text manually.')) }
  }
  return <div className="studio-card studio-stack">
    <div className="ask-screen-answer" role="status">{answer}</div>
    <div className="studio-row">
      <button type="button" onClick={copy}>{copied ? t('已复制', 'Copied') : t('复制回答', 'Copy answer')}</button>
      <button type="button" disabled={save !== 'idle'} onClick={saveText}>
        {save === 'saved' ? t('已存入清单', 'Saved') : t('保存问答到清单', 'Save Q&A to results')}
      </button>
      {onDraft && <button type="button" onClick={() => onDraft(answer)}>{t('追加到草稿', 'Append to draft')}</button>}
    </div>
    {error && <p role="alert">{error}</p>}
  </div>
}
