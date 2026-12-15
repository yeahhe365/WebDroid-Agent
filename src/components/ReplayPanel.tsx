import { useEffect, useState } from 'react'
import { Film, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import { useDisplayImageUrl } from '../hooks/useDisplayImageUrl'
import type { AgentThread, AgentTurn } from '../lib/agentThread'
import type { AgentAction, ScreenSize } from '../lib/actionTypes'
import { APP_COPY } from '../lib/appCopy'
import { groupChatItems } from '../lib/chatRun'
import { buildInteractionStream } from '../lib/interactionStream'
import { containsSensitiveData } from '../lib/sensitiveFilter'
import { getThreadRun, type ThreadRunDetail } from '../lib/taskRuns'
import '../styles/replay.css'

// The timeline never renders free-form tool results, typed text, model traces
// or command lines. A secret can remain on screen after the input step.
function privateTurn(turn?: AgentTurn) {
  if (!turn) return false
  const privateAction = (action: AgentAction) => ['input_text', 'type_secret', 'paste', 'set_clipboard',
    'interact', 'take_over', 'sequence', 'repeat', 'custom_tool'].includes(action.action) ||
    ('risk' in action && action.risk === 'sensitive')
  return (turn.safetyDecision && turn.safetyDecision !== 'allow') || turn.takeoverKind ||
    privateAction(turn.action) || privateAction(turn.executionAction) || containsSensitiveData(turn.preview)
}

function touchPoint(turn: AgentTurn, size: ScreenSize) {
  const action = turn.executionAction
  if (['planned', 'awaiting_review', 'awaiting_takeover'].includes(turn.status)) return null
  const point = (x: number, y: number) => Number.isFinite(x) && Number.isFinite(y) &&
    x >= 0 && x < size.width && y >= 0 && y < size.height ? { x, y } : null
  if ('x' in action) return point(action.x, action.y)
  if (action.action === 'swipe') return point(action.fromX, action.fromY)
  if (action.action === 'tap_ref' && Array.isArray(turn.deviceCommands)) {
    const tap = turn.deviceCommands.find(argv => Array.isArray(argv) && argv[0] === 'input' && argv[1] === 'tap')
    if (tap && /^\d+$/.test(tap[2]) && /^\d+$/.test(tap[3])) return point(Number(tap[2]), Number(tap[3]))
  }
  return null
}

export function ReplayPanel({ zh, thread }: { zh: boolean; thread: AgentThread }) {
  const [selected, setSelected] = useState('')
  const [hide, setHide] = useState(false)
  const groups = groupChatItems(buildInteractionStream(thread))
  const dates = new Map<string, number>()
  for (const group of groups) {
    if (group.type === 'run' && group.runId && !dates.has(group.runId)) dates.set(group.runId, group.turns[0].createdAt)
  }
  const ids = [...dates.keys()].reverse()
  const id = ids.includes(selected) ? selected : ids[0]
  const run = id ? getThreadRun(thread, id) : undefined
  if (!run?.turns?.length) return <div className="replay-empty">
    <Film size={24} aria-hidden="true" />
    <h3>{zh ? '当前对话暂无可回放的步骤' : 'No recorded steps in this chat'}</h3>
    <p className="studio-note">{zh ? '从历史记录中打开其他任务，即可回顾执行过程。' : 'Open another task from chat history to replay its steps.'}</p>
  </div>
  return <section className="studio-stack">
    <label className="replay-run">{zh ? '选择运行记录' : 'Recorded run'}
      <select value={id} onChange={e => setSelected(e.target.value)}>
        {ids.map((key, i) => {
          const date = dates.get(key) ?? thread.createdAt
          return <option key={key} value={key}>#{ids.length - i} · {new Date(date).toLocaleString(zh ? 'zh-CN' : 'en-US')}</option>
        })}
      </select>
    </label>
    <Timeline key={`${thread.id}/${id}`} run={run} zh={zh} hide={hide} toggleImages={() => setHide(value => !value)} />
    <p className="studio-note">{zh ? '仅回顾本地步骤，不会操控设备。输入内容和已识别的敏感步骤截图已隐藏，其他截图可能仍含个人信息。' : 'Local playback only. Input text and recognized sensitive frames are hidden. Other screenshots may contain personal information.'}</p>
  </section>
}

function Timeline({ run, zh, hide, toggleImages }: {
  run: ThreadRunDetail; zh: boolean; hide: boolean; toggleImages: () => void
}) {
  const [index, setIndex] = useState(0)
  const [speed, setSpeed] = useState(1)
  const [playing, setPlaying] = useState(false)
  const [broken, setBroken] = useState('')
  const count = run.turns.length
  const position = Math.min(index, count - 1)
  const turn = run.turns[position]
  const copy = APP_COPY[zh ? 'zh-CN' : 'en-US']
  const label = copy.actionNames[turn.action.action]
  const status = {
    executed: copy.stepStatusExecuted, planned: copy.stepStatusPlanned, done: copy.stepStatusDone,
    failed: copy.stepStatusFailed, awaiting_review: copy.stepStatusAwaitingReview,
    awaiting_takeover: copy.stepStatusTakeover,
  }[turn.status]
  // Once text may have been entered, it can stay visible on every later
  // screen. Keep all following frames in this run private as well.
  const isPrivate = privateTurn(turn) || run.turns.slice(0, position).some(privateTurn)
  const shot = run.screenshotReferences.find(ref => ref.step === turn.index)?.screenshot ?? turn.deviceSnapshot.screenshot
  const source = !hide && !isPrivate && broken !== turn.id && /^data:image\/(?:png|jpe?g|webp);base64,/i.test(shot?.dataUrl ?? '') ? shot?.dataUrl : null
  const image = useDisplayImageUrl(source)
  const size = shot?.screen
  const dot = size && touchPoint(turn, size)
  const action = turn.executionAction
  const swipe = size && dot && action.action === 'swipe' && action.toX >= 0 && action.toX < size.width && action.toY >= 0 && action.toY < size.height ? action : null
  const last = position === count - 1
  useEffect(() => {
    if (!playing) return
    const timer = window.setTimeout(() => {
      if (position + 1 >= count - 1) setPlaying(false)
      setIndex(Math.min(count - 1, position + 1))
    }, 1500 / speed)
    return () => window.clearTimeout(timer)
  }, [playing, speed, position, count])
  const seek = (i: number) => { setPlaying(false); setIndex(i) }
  return <div className="studio-card studio-stack replay-timeline">
    <div className="studio-row">
      <strong>{position + 1} / {count} · {typeof label === 'string' ? label : '–'}</strong>
      <span>{typeof status === 'string' ? status : '–'} · {Math.round(turn.timing.totalMs)} ms</span>
      <button aria-pressed={hide} onClick={toggleImages}>{hide ? zh ? '显示截图' : 'Show images' : zh ? '隐藏截图' : 'Hide images'}</button>
    </div>
    {!hide && <div className="replay-screen">
      {image && size ? <div className="replay-frame">
        <img key={turn.id} src={image} alt={zh ? `第 ${turn.index} 步截图` : `Step ${turn.index} screenshot`} onError={() => setBroken(turn.id)} />
        {dot && <>
          {swipe && <svg viewBox={`0 0 ${size.width} ${size.height}`} aria-hidden="true" preserveAspectRatio="none">
            <line x1={dot.x} y1={dot.y} x2={swipe.toX} y2={swipe.toY} vectorEffect="non-scaling-stroke" />
          </svg>}
          <span className="replay-dot" role="img" aria-label={`${zh ? '触点' : 'Touch'} (${dot.x}, ${dot.y})`}
            style={{ left: `${100 * dot.x / size.width}%`, top: `${100 * dot.y / size.height}%` }} />
        </>}
      </div> : <span>{isPrivate ? zh ? '敏感步骤已隐藏截图' : 'Sensitive frame hidden' : zh ? '这一步没有可用截图' : 'No image available for this step'}</span>}
    </div>}
    <input type="range" min="1" max={count} value={position + 1} disabled={count === 1}
      aria-label={zh ? '回放进度' : 'Timeline'}
      aria-valuetext={zh ? `第 ${position + 1} 步，共 ${count} 步` : `Step ${position + 1} of ${count}`}
      onChange={e => seek(Number(e.target.value) - 1)} />
    <div className="studio-row replay-buttons">
      <button aria-label={zh ? '上一步' : 'Previous step'} disabled={!position} onClick={() => seek(position - 1)}><SkipBack size={16} /></button>
      <button className="primary" aria-pressed={playing} disabled={count === 1} onClick={() => { if (last) setIndex(0); setPlaying(!playing) }}>
        {playing ? <Pause size={16} /> : <Play size={16} />}{playing ? zh ? '暂停' : 'Pause' : zh ? '播放' : 'Play'}
      </button>
      <button aria-label={zh ? '下一步' : 'Next step'} disabled={last} onClick={() => seek(position + 1)}><SkipForward size={16} /></button>
      <select aria-label={zh ? '播放速度' : 'Playback speed'} value={speed} onChange={e => setSpeed(Number(e.target.value))}>
        {[0.5, 1, 2, 4].map(rate => <option key={rate} value={rate}>{rate}×</option>)}
      </select>
    </div>
  </div>
}
