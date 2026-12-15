import { Square, Volume2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { readAloud } from '../lib/readAloud'
import { useAppLocale } from './AppContext'
import { LazyMarkdownContent } from './LazyMarkdownContent'
import { IconButton } from './primitives'

export function ReadAloud({ content }: { content: string }) {
  const zh = useAppLocale() === 'zh-CN'
  const answer = useRef<HTMLDivElement>(null)
  const cancel = useRef<(() => void) | undefined>(undefined)
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string>()
  useLayoutEffect(() => () => cancel.current?.(), [content])

  const label = reading ? zh ? '停止朗读' : 'Stop reading' : zh ? '朗读回答' : 'Read aloud'
  function toggle() {
    if (reading) return cancel.current?.()
    setError(undefined)
    setReading(true)
    const text = answer.current?.innerText ?? answer.current?.textContent ?? content
    cancel.current = readAloud(text, zh, message => {
      setReading(false)
      setError(message)
    })
  }

  return <div className="chat-answer">
    <div ref={answer}><LazyMarkdownContent className="chat-message-content" content={content} /></div>
    {content.trim() && <div className="chat-read">
      <IconButton size="sm" title={label} aria-label={label} aria-pressed={reading} onClick={toggle}>
        {reading ? <Square size={14} fill="currentColor" /> : <Volume2 size={16} />}
      </IconButton>
      {error && <span role="alert">{error}</span>}
    </div>}
  </div>
}
