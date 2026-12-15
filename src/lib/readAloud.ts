type Reading = { finish: (error?: string) => void }
let current: Reading | undefined

export function stopReading() {
  current?.finish()
}

// Keep sentences intact when possible, and bound even a single unpunctuated line.
function segments(text: string) {
  const parts: string[] = []
  let part = ''
  let weight = 0
  for (const c of text) {
    part += c
    weight += /\p{Script=Han}/u.test(c) ? 3 : 1
    if (weight >= 200 || /[。！？!?\n]/.test(c) || /\.\s$/.test(part) || (weight >= 145 && /[，、,；;\s]/.test(c))) {
      if (part.trim()) parts.push(part.trim())
      part = ''
      weight = 0
    }
  }
  if (part.trim()) parts.push(part.trim())
  return parts
}

export function readAloud(text: string, zh: boolean, done: (error?: string) => void) {
  stopReading()
  const synth = window.speechSynthesis
  const unavailable = zh ? '此浏览器不支持本机朗读。' : 'This browser does not support local speech.'
  const failed = zh ? '朗读中断，请重试。' : 'Reading interrupted. Try again.'
  if (!synth || !window.SpeechSynthesisUtterance) {
    done(unavailable)
    return
  }
  const parts = segments(text)
  if (!parts.length) {
    done()
    return
  }
  const chinese = /\p{Script=Han}/u.test(text) || (zh && !/[a-z]/i.test(text))
  const missing = zh ? `请在系统中安装${chinese ? '中文' : '英文'}本机语音后重试。`
    : `Install a local ${chinese ? 'Chinese' : 'English'} voice and try again.`
  let timer: number
  let active: SpeechSynthesisUtterance | undefined
  let index = 0
  const reading = { finish }
  current = reading

  function finish(error?: string) {
    if (current !== reading) return
    current = undefined
    window.clearTimeout(timer)
    window.removeEventListener('pagehide', stopReading)
    synth.removeEventListener?.('voiceschanged', start)
    if (active) {
      try { synth.cancel() } catch { /* The browser may already have stopped. */ }
    }
    done(error)
  }

  function speak(voice: SpeechSynthesisVoice) {
    if (current !== reading) return
    window.clearTimeout(timer)
    if (index === parts.length) return finish()
    try {
      const utterance = new SpeechSynthesisUtterance(parts[index++])
      active = utterance
      utterance.lang = voice.lang
      utterance.voice = voice
      utterance.onend = () => {
        if (active !== utterance || current !== reading) return
        active = undefined
        speak(voice)
      }
      utterance.onerror = () => { if (active === utterance) finish(failed) }
      timer = window.setTimeout(() => finish(failed), 60000)
      synth.speak(utterance)
    } catch { finish(failed) }
  }

  function start() {
    if (current !== reading || index) return
    try {
      const voices = synth.getVoices()
      const local = voices.filter(v => v.localService === true && (chinese ? /^(zh|cmn)\b/i : /^en\b/i).test(v.lang))
      const voice = local.find(v => v.lang.toLowerCase() === (chinese ? 'zh-cn' : 'en-us')) ?? local[0]
      if (voice) speak(voice)
      else if (voices.length) finish(missing)
    } catch { finish(unavailable) }
  }
  window.addEventListener('pagehide', stopReading)
  synth.addEventListener?.('voiceschanged', start)
  timer = window.setTimeout(() => finish(missing), 1800)
  start()
  return () => finish()
}
