import { Suspense, useRef, useState, useEffect, type ComponentProps } from 'react'
import { ArrowLeft, AudioLines, BookOpen, Boxes, ChartNoAxesCombined, ChevronRight, ClipboardList, Film, LayoutGrid, ListOrdered, Route, ScanLine, Search, Smartphone, Sparkles, Workflow, X } from 'lucide-react'
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap'
import { useOverlayLayer } from '../hooks/useOverlayLayer'
import { useBodyOverflow } from '../hooks/useBodyOverflow'
import { AskScreenPanel } from './AskScreenPanel'
import { AutomationsPanel } from './AutomationsPanel'
import { DevicesPanel } from './DevicesPanel'
import { KnowledgePanel } from './KnowledgePanel'
import { MemoryPanel } from './MemoryPanel'
import { ModelsPanel } from './ModelsPanel'
import { QueuePanel } from './QueuePanel'
import { lazyWithRetry } from '../lib/lazyWithRetry'
import { ResultsPanel } from './ResultsPanel'
import { RoutesPanel } from './RoutesPanel'
import { SkillManager } from './SkillManager'
import { VoicePanel } from './VoicePanel'
import '../styles/studio.css'

const ReplayPanel = lazyWithRetry(() => import('./ReplayPanel').then(m => ({ default: m.ReplayPanel })))
const UsagePanel = lazyWithRetry(() => import('./UsagePanel').then(m => ({ default: m.UsagePanel })))

const tools = [
  ['routes', Route, '示范与回放', 'Teach & repeat', '示范一次，按页面内容重放', 'Teach a route and replay it'],
  ['plans', Workflow, '定时与工作流', 'Workflows', '串联任务，按计划运行', 'Chain tasks and schedule runs'],
  ['queue', ListOrdered, '任务队列', 'Task queue', '编辑或撤回待处理的消息', 'Edit or withdraw pending messages'],
  ['ask', ScanLine, '框选提问', 'Ask about screen', '只发送选中的截图区域', 'Ask about a selected region'],
  ['voice', AudioLines, '语音控制', 'Voice control', '口述任务，核对后发送', 'Dictate and review a request'],
  ['devices', Smartphone, '设备管理', 'Devices', '连接手机，切换操作目标', 'Connect and switch phones'],
  ['results', ClipboardList, '结果清单', 'Saved results', '保存回复，比较历史版本', 'Save answers and compare revisions'],
  ['replay', Film, '执行回顾', 'Run replay', '逐步查看本次对话的操作', 'Review steps from this chat'],
  ['skills', Sparkles, '技能管理', 'Skills', '学习、编辑和分享技能', 'Learn, edit and share skills'],
  ['memory', Boxes, '记忆管理', 'Memory', '查看并更正记住的偏好', 'Manage saved preferences'],
  ['knowledge', BookOpen, '应用知识库', 'App guides', '查看和调整应用操作提示', 'Edit app-specific instructions'],
  ['models', LayoutGrid, '备用模型', 'Model fallback', '设置主模型不可用时的备选', 'Set up a second model'],
  ['usage', ChartNoAxesCombined, '用量与费用', 'Token usage', '按天和模型统计用量', 'Track usage and estimate costs'],
] as const
export type StudioPage = typeof tools[number][0] | 'home'
type Props = {
  zh: boolean
  initial: StudioPage
  close: () => void
  ask: ComponentProps<typeof AskScreenPanel>
  voice: ComponentProps<typeof VoicePanel>
  plans: ComponentProps<typeof AutomationsPanel>['automations']
  routes: ComponentProps<typeof RoutesPanel>
  models: ComponentProps<typeof ModelsPanel>
  memory: ComponentProps<typeof MemoryPanel>
  knowledge: ComponentProps<typeof KnowledgePanel>
  queue: ComponentProps<typeof QueuePanel>['queue']
  results: ComponentProps<typeof ResultsPanel>
}

export function Studio({ zh, initial, close, ask, voice, plans, routes, models, memory, knowledge, queue, results }: Props) {
  const [page, setPage] = useState(initial)
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const nav = useRef<HTMLElement>(null)
  const origin = useRef<{ top: number; tool?: StudioPage }>({ top: 0 })
  const dialog = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const current = tools.find(t => t[0] === page)
  const home = zh ? '工具中心' : 'Tools'
  const devices = routes.device.devices
  const activeId = devices.activeId
  const activeName = devices.available.find(d => d.id === activeId)?.name
  function filterTools(value: string) {
    if (nav.current) nav.current.scrollTop = 0
    setQuery(value)
  }
  function openTool(tool: StudioPage, fromSearch = false) {
    if (!current) origin.current = { top: nav.current?.scrollTop ?? 0, tool: fromSearch ? undefined : tool }
    setPage(tool)
  }
  useOverlayLayer(true, () => {
    if (current || !query) return close()
    filterTools('')
    search.current?.focus()
  })
  useBodyOverflow(true)
  useDialogFocusTrap({active: true, containerRef: dialog, initialFocusRef: title})
  useEffect(() => {
    const desktop = window.matchMedia?.('(pointer: fine) and (min-width: 821px)')?.matches
    const list = nav.current
    if (!current) {
      const { top, tool } = origin.current
      if (list) list.scrollTop = top
      const card = tool && list?.querySelector<HTMLElement>(`[data-tool="${tool}"]`)
      const target = card || (desktop ? search.current : title.current)
      target?.focus({ preventScroll: true })
      card?.scrollIntoView?.({ block: 'nearest' })
      return
    }

    list?.querySelector('[aria-current]')?.scrollIntoView?.({ block: 'nearest' })
    const heading = title.current
    const root = dialog.current
    if (!root || !heading) return
    const focusFirstControl = () => {
      const target = root.querySelector<HTMLElement>(
        '.studio-content :is(button,input:not([type="hidden"]),select,textarea,[tabindex]):not(:disabled,[hidden],[tabindex="-1"])',
      )
      if (!target) return false
      if (!desktop && target.matches('textarea,input:not([type=checkbox],[type=radio],[type=range])')) return true
      target.focus({ preventScroll: true })
      return true
    }

    heading.focus({ preventScroll: true })
    if (focusFirstControl()) return
    // Lazy tools may mount after the user has already tabbed to another control.
    const observer = new MutationObserver(() => {
      if (document.activeElement !== heading || focusFirstControl()) observer.disconnect()
    })
    observer.observe(root, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [current])
  const searchLabel = zh ? '搜索工具或功能' : 'Search tools and features'
  const keyword = current ? '' : query.trim().toLowerCase()
  const matches = tools.filter(([key, , ...labels]) => !keyword ||
    [key, ...labels].some(text => text.toLowerCase().includes(keyword)))
  const groups = [
    { name: zh ? '任务自动化' : 'Automation', entries: tools.slice(0, 3) },
    { name: zh ? '手机与输入' : 'Phone & input', entries: tools.slice(3, 6) },
    { name: zh ? '任务记录' : 'History', entries: tools.slice(6, 8) },
    { name: zh ? '技能与知识' : 'Skills & knowledge', entries: tools.slice(8, 11) },
    { name: zh ? '模型' : 'Models', entries: tools.slice(11) },
  ].map(group => ({ ...group, entries: group.entries.filter(entry => matches.includes(entry)) }))
    .filter(group => group.entries.length)
  function renderTool() {
    switch(page) {
      case 'plans': return <AutomationsPanel zh={zh} automations={plans} />
      case 'routes': return <RoutesPanel {...routes} />
      case 'devices': return <DevicesPanel zh={zh} devices={devices} />
      case 'queue': return <QueuePanel zh={zh} queue={queue} />
      case 'ask': return <AskScreenPanel key={activeId} {...ask} onDevices={() => setPage('devices')} />
      case 'voice': return <VoicePanel key={`${activeId}:${results.thread.id}`} {...voice} />
      case 'models': return <ModelsPanel {...models} />
      case 'usage': return <UsagePanel zh={zh} />
      case 'knowledge': return <KnowledgePanel {...knowledge} />
      case 'memory': return <MemoryPanel {...memory} />
      case 'skills': return <SkillManager locale={zh ? 'zh-CN' : 'en-US'} />
      case 'results': return <ResultsPanel key={results.thread.id} {...results} />
      case 'replay': return <ReplayPanel key={results.thread.id} zh={zh} thread={results.thread} />
    }
  }
  return <div className="studio-backdrop" onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div ref={dialog} className="studio" role="dialog" aria-modal="true" aria-labelledby="studio-title" data-page={page}>
      <header className="studio-head">
        {current ? <button type="button" className="studio-back" onClick={()=>setPage('home')} aria-label={home}><ArrowLeft size={18}/><span>{home}</span><ChevronRight size={15}/></button> : <LayoutGrid size={21}/>}
        <h2 id="studio-title" ref={title} tabIndex={-1}>{current ? current[zh ? 2 : 3] : home}</h2>
        {!current && <label className="studio-search">
          <Search size={17} aria-hidden="true" />
          <input ref={search} type="search" aria-label={searchLabel} placeholder={searchLabel}
            value={query} onChange={event => filterTools(event.target.value)}
            onKeyDown={event => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && keyword && matches.length === 1) {
                event.preventDefault()
                openTool(matches[0][0], true)
              }
            }}/>
        </label>}
        {activeName && <span title={activeName} className="studio-target">{activeName}</span>}
        <button type="button" className="studio-close" aria-label={zh ? '关闭工具中心' : 'Close tools'} onClick={close}><X size={19}/></button>
      </header>
      <div className="studio-layout">
        <nav ref={nav} aria-label={home} className="studio-nav">
          {!matches.length && <p role="status" className="studio-note">
            {zh ? '没有匹配的工具，请换个关键词。' : 'No tools found. Try another keyword.'}
          </p>}
          {groups.map(({name, entries}) => <section key={name}>
            <h3>{name}</h3>
            <div>{entries.map(([key, Icon, cn, en, hintCn, hintEn]) => {
              const count = key==='queue' ? queue.items.length : key==='devices' ? devices.available.length : 0
              return <button key={key} data-tool={key} type="button" aria-current={page===key ? 'page' : undefined} onClick={()=>openTool(key)}>
                <i><Icon size={19} aria-hidden="true" /></i>
                <span><strong>{zh ? cn : en}{count ? ` · ${count}` : ''}</strong>{!current && <small>{zh ? hintCn : hintEn}</small>}</span>
              </button>
            })}</div>
          </section>)}
        </nav>
        {current && <Suspense key={page} fallback={<div className="studio-loading" role="status">{zh ? '正在加载…' : 'Loading…'}</div>}>
          <section className="studio-content">{renderTool()}</section>
        </Suspense>}
      </div>
    </div>
  </div>
}
