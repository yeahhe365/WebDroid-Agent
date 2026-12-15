import { Mic, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { stopReading } from '../lib/readAloud'

// Web Speech is still prefixed in Chromium. Only start it on an explicit click.
type VoiceResult = { isFinal: boolean; 0: { transcript: string } }
type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  start(): void
  stop(): void
  abort(): void
  onstart?: () => void
  onresult?: (event: { results: ArrayLike<VoiceResult> }) => void
  onerror?: (event: { error: string }) => void
  onend?: () => void
}
type SpeechAPI = new () => Recognition
type Recording = { rec: Recognition; original: string; confirmed: string; timer?: number }
export type VoiceDraft = { text: string; phone?: string }

export function VoicePanel({ zh, onDraft, onSend, getDraft, onDraftChange, phone }: {
  zh: boolean
  onDraft: (text: string) => void
  onSend?: (text: string) => void
  getDraft?: () => VoiceDraft | undefined
  onDraftChange?: (draft?: VoiceDraft) => void
  phone?: string
}) {
  const api = window as Window & { SpeechRecognition?: SpeechAPI; webkitSpeechRecognition?: SpeechAPI }
  const Speech = api.SpeechRecognition ?? api.webkitSpeechRecognition
  const active = useRef<Recording | null>(null)
  const [text, setText] = useState(() => getDraft?.()?.text ?? '')
  const [target, setTarget] = useState(() => getDraft?.()?.phone ?? phone)
  const [status, setStatus] = useState<'idle' | 'starting' | 'listening' | 'ending'>('idle')
  const [lang, setLang] = useState(zh ? 'zh-CN' : 'en-US')
  const [error, setError] = useState('')
  const [incomplete, setIncomplete] = useState(false)
  const t = (cn: string, en: string) => zh ? cn : en
  const busy = status !== 'idle'
  const changedPhone = Boolean(target && target !== phone && text.trim())

  function remember(value: string) {
    if (!value.trim()) setTarget(phone)
    onDraftChange?.(value.trim() ? { text: value, phone: target } : undefined)
  }

  function accept(callback?: (value: string) => void) {
    if (!callback || busy || !text.trim()) return
    callback(text.trim())
    onDraftChange?.()
  }

  function release(reason: 'end' | 'cancel' | 'interrupt' | 'close') {
    const current = active.current
    if (!current) return
    active.current = null
    window.clearTimeout(current.timer)
    if (reason !== 'end') {
      // Some browsers fire onerror synchronously or throw if already stopped.
      try { current.rec.abort() } catch { /* Already stopped. */ }
    }
    if (reason === 'close') return
    setIncomplete(reason === 'interrupt' || (reason === 'end' && current.confirmed === current.original))
    setText(reason === 'cancel' ? current.original : current.confirmed)
    setStatus('idle')
  }
  useEffect(() => {
    function hide() { release('interrupt') }
    function onVisibility() { if (document.hidden) hide() }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', hide)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', hide)
      release('close')
    }
  }, [])
  function setDeadline(recording: Recording, ms: number) {
    window.clearTimeout(recording.timer)
    recording.timer = window.setTimeout(() => {
      if (active.current !== recording) return
      release('interrupt')
      setError(t('识别超时，请核对已保留的文字。', 'Recognition timed out. Review the retained text.'))
    }, ms)
  }
  function listen() {
    if (!Speech || active.current || document.hidden) return
    stopReading()
    setError('')
    setIncomplete(false)
    try {
      const rec = new Speech()
      const recording = { rec, original: text, confirmed: text }
      active.current = recording
      rec.lang = lang
      rec.interimResults = true
      rec.continuous = false
      const prefix = text.trim() ? text.trimEnd() + '\n' : ''
      function started() {
        if (active.current === recording) setStatus(s => s === 'starting' ? 'listening' : s)
      }
      rec.onstart = started
      rec.onresult = ({ results }) => {
        if (active.current !== recording) return
        started()
        // The list replaces all previous results. Interim words may be withdrawn.
        const all = Array.from(results)
        const transcript = (items: VoiceResult[]) => {
          const words = items.map(result => result[0]?.transcript ?? '').join('').trim()
          return words ? prefix + words : text
        }
        const confirmed = transcript(all.filter(result => result.isFinal))
        // A device switch can remount this panel before effect cleanup runs.
        // Save confirmed words synchronously and keep provisional words local.
        if (recording.confirmed !== confirmed) remember(confirmed)
        recording.confirmed = confirmed
        setText(transcript(all))
      }
      rec.onend = () => {
        if (active.current === recording) release('end')
      }
      rec.onerror = ({ error }) => {
        if (active.current !== recording) return
        release('interrupt')
        setError(error === 'not-allowed' || error === 'service-not-allowed'
          ? t('请允许浏览器使用麦克风，也可以手动输入。', 'Allow microphone access or type your request.')
          : t('无法识别语音，请检查麦克风和网络后重试。', 'Check your microphone and network, then try again.'))
      }
      setStatus('starting')
      setDeadline(recording, 60000)
      rec.start()
    } catch {
      release('interrupt')
      setError(t('无法启动语音识别，请检查浏览器权限。', 'Could not start recognition. Check browser permissions.'))
    }
  }
  function finish() {
    const recording = active.current
    if (!recording || status !== 'listening') return
    setStatus('ending')
    setDeadline(recording, 3000)
    try { recording.rec.stop() } catch {
      release('interrupt')
      setError(t('录音已中断，请核对已保留的文字。', 'Recording interrupted. Review the retained text.'))
    }
  }
  return <div className="studio-stack">
    <div className="studio-card studio-stack">
      <div className="studio-row">
        <select aria-label={t('识别语言', 'Speech language')} disabled={busy} value={lang} onChange={e => setLang(e.target.value)}>
          <option value="zh-CN">{t('普通话', 'Mandarin')}</option><option value="zh-HK">{t('粤语', 'Cantonese')}</option><option value="en-US">English</option>
        </select>
        {busy ? <>
          <button type="button" disabled={status !== 'listening'} onClick={finish}><Square size={15} />{t('结束录音', 'Finish')}</button>
          <button type="button" onClick={() => {
            if (active.current) remember(active.current.original)
            release('cancel')
          }}>{t('取消本次录音', 'Cancel recording')}</button>
        </> : <button type="button" className="primary" disabled={!Speech} onClick={listen}><Mic size={16}/>{t('开始说话', 'Start speaking')}</button>}
      </div>
      <p role="status" className="studio-note">{!Speech ? t('此浏览器不支持语音识别，可尝试 Chrome 或使用系统听写。', 'Try Chrome or system dictation. This browser lacks speech recognition.') :
        status === 'starting' ? t('正在启动识别，请按浏览器提示允许使用麦克风。', 'Starting recognition. Allow microphone access if prompted.') :
        status === 'listening' ? t('正在听，请说出任务。', 'Listening. Say your request.') :
        status === 'ending' ? t('正在等待识别结果…', 'Waiting for the transcript…') :
        incomplete && !error ? t('识别未完成，已保留原稿和识别完成的文字。', 'Recognition was incomplete. Your draft and any final words were kept.') :
        t('说完后请核对文字，确认发送才会执行。', 'Review the text before sending. Nothing runs automatically.')}</p>
      {Speech && <p className="studio-note">{t('浏览器可能将音频发送给语音识别服务。请勿口述密码或验证码。', 'Your browser may send audio to its speech service. Avoid dictating passwords or verification codes.')}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
    <label className="studio-stack">{t('任务内容', 'Request')}<textarea rows={5} value={text} readOnly={busy} onChange={e => {
      setText(e.target.value)
      remember(e.target.value)
    }} placeholder={t('例如，打开设置查看剩余存储空间', 'Check available storage in Settings')} /></label>
    {changedPhone && <div className="studio-row">
      <span className="studio-note">{t('草稿来自之前的手机。请核对操作目标。', 'This draft is from a previous phone. Check the selected device.')}</span>
      {phone && <button type="button" disabled={busy} onClick={() => {
        setTarget(phone)
        onDraftChange?.({ text, phone })
      }}>{t('改用当前手机', 'Use selected phone')}</button>}
    </div>}
    <div className="studio-row">
      <button type="button" disabled={busy || !text.trim()} onClick={() => accept(onDraft)}>{t('追加到草稿', 'Append to draft')}</button>
      <button type="button" className="primary" disabled={!onSend || busy || !text.trim() || changedPhone} onClick={() => accept(onSend)}>{t('确认发送', 'Confirm and send')}</button>
    </div>
    {!onSend && <p className="studio-note">{t('连接手机、配置模型且任务空闲时可直接发送。', 'Sending requires an idle phone and a configured model.')}</p>}
  </div>
}
