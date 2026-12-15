import { useState } from 'react'
import { Workflow } from 'lucide-react'
import type { useAutomations } from '../hooks/useAutomations'
import { boundPhone, nextOccurrence, type Automation, type AutomationDraft } from '../lib/automations'

type Props = { zh: boolean; automations: ReturnType<typeof useAutomations> }

export function AutomationsPanel({ zh, automations }: Props) {
  const { plans, error, running, stop, launch, canRun, save, remove, deviceId, deviceName } = automations
  const { editing, setEditing, saving, setSaving, resume } = automations
  const [deleting, setDeleting] = useState<Pick<Automation, 'id' | 'revision'>>()
  const repeatLabels = zh ? { manual: '仅手动', daily: '每天', weekly: '每周' }
    : { manual: 'Manual', daily: 'Daily', weekly: 'Weekly' }
  const weekdays = zh ? [...'日一二三四五六'].map(d => `周${d}`) : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
  const results = zh ? { done: '完成', paused: '已中断', failed: '失败', busy: '未就绪，已跳过', unfinished: '未确认完成' }
    : { done: 'Completed', paused: 'Interrupted', failed: 'Failed', busy: 'Skipped · not ready', unfinished: 'Unconfirmed' }
  const reasons = zh ? { expired: '错过触发时间', unselected: '未选中绑定的手机', suspended: '页面挂起，已暂停' }
    : { expired: 'Missed start time', unselected: 'Assigned phone not selected', suspended: 'Paused after suspension' }
  const cancel = zh ? '取消' : 'Cancel'
  const sample = zh ? ['查看今天的天气和温度', '查看今天的日历安排'] : ["Check today's weather and temperature", "Read today's calendar events"]
  function createDraft(example: boolean) {
    setDeleting(undefined)
    setEditing({ draft: {
      title: example ? (zh ? '早间简报' : 'Morning briefing') : '', tasks: example ? sample : [''],
      repeat: 'manual', deviceId, deviceName, weekday: 1, enabled: false, time: '08:00',
    } })
  }
  const draft = editing?.draft
  const update = (changes: Partial<AutomationDraft>) => {
    if (editing && !saving) setEditing({ ...editing, draft: { ...editing.draft, ...changes } })
  }
  const device = (item: AutomationDraft) => item.deviceId
    ? [item.deviceName, boundPhone(item.deviceId) ? item.deviceId.slice(-6) : zh ? '旧绑定，请重新绑定' : 'Reassign this phone'].filter(Boolean).join(' · ')
    : zh ? '未绑定设备' : 'No device assigned'

  const message = error && <p role="alert">{{
    invalid: zh ? '请填写名称、每项任务和有效时间，启用定时前需绑定设备。' : 'Add a title, tasks and valid time. Assign a phone before scheduling.',
    sensitive: zh ? '请移除密码、验证码等敏感信息后再保存。' : 'Remove sensitive details before saving.',
    changed: zh ? '工作流已更改，请重新打开后编辑。' : 'Workflow changed. Reopen it before editing.',
    storage: zh ? '读写失败，请检查浏览器存储。' : 'Could not read or save workflows. Check browser storage.',
    unsupported: zh ? '请用支持 Web Locks 的浏览器访问 HTTPS 页面。' : 'Open the HTTPS page in a browser with Web Locks support.',
    busy: zh ? '手机或工作流正忙，或本次定时已触发。' : 'The phone or workflow is busy, or this run was already triggered.',
    locked: zh ? '工作流正在运行或由其他页面修改，请稍后重试。' : 'This workflow is running or being edited in another tab. Try again later.',
  }[error]}</p>

  return <div className="studio-stack">
    <p className="studio-note">{zh
      ? '任务在本对话中依次执行，成功后才继续。定时需保持页面开启、浏览器唤醒并选中绑定的手机。错过不补发。'
      : 'Tasks run in order in this chat. Each must succeed to continue. Keep the page awake and the assigned phone selected. Missed runs are skipped.'}</p>
    {running && <div className="studio-row" role="status">
      <strong>{running.title} · {running.step}/{running.total}</strong>
      <button onClick={stop}>{zh ? '停止工作流' : 'Stop workflow'}</button>
    </div>}
    {!draft && message}
    {draft ? <form className="studio-stack plan-editor" aria-busy={saving} onSubmit={async event => {
      event.preventDefault()
      if (saving) return
      const form = event.currentTarget
      setSaving(true)
      const ok = await save({ ...draft, title: draft.title.trim(), tasks: draft.tasks.map(s => s.trim()) }, editing.original)
      if (ok) setEditing(current => current === editing ? undefined : current)
      else requestAnimationFrame(() => form.scrollIntoView?.({ block: 'end' }))
      setSaving(false)
    }}>
      <fieldset disabled={saving} style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0, border: 0, padding: 0, margin: 0 }}>
      <label>{zh ? '工作流名称' : 'Workflow name'}
        <input required value={draft.title} onChange={e => update({ title: e.target.value })} placeholder={zh ? '早间简报' : 'Morning briefing'} />
      </label>
      {draft.tasks.map((text, i) => {
        const label = `${zh ? '任务' : 'Task'} ${i + 1}`
        return <div key={i} className="plan-task">
          <div className="studio-row">
            <strong>{label}</strong>
            {i > 0 && <button type="button" aria-label={zh ? `上移${label}` : `Move ${label} up`} onClick={() => {
              const tasks = draft.tasks.slice()
              tasks.splice(i - 1, 2, text, tasks[i - 1])
              update({ tasks })
            }}>{zh ? '上移' : 'Move up'}</button>}
            {draft.tasks.length > 1 && <button type="button" aria-label={zh ? `移除${label}` : `Remove ${label}`} onClick={() => update({ tasks: draft.tasks.filter((_, index) => i !== index) })}>
              {zh ? '移除' : 'Remove'}
            </button>}
          </div>
          <textarea rows={2} required aria-label={label} value={text} placeholder={zh ? '输入一个独立任务' : 'Describe one task'}
            onChange={e => update({ tasks: draft.tasks.map((t, index) => index === i ? e.target.value : t) })} />
        </div>
      })}
      <div className="studio-row">
        <button type="button" onClick={() => update({ tasks: [...draft.tasks, ''] })}>{zh ? '＋ 添加任务' : '+ Add task'}</button>
      </div>
      <div className="studio-stack studio-card">
        <div className="studio-row">
          <span>{device(draft)}</span>
          {deviceId && draft.deviceId !== deviceId && <button type="button" onClick={() => update({ deviceId, deviceName, enabled: false })}>
            {draft.deviceId ? zh ? '重新绑定当前手机' : 'Reassign to selected phone' : zh ? '绑定当前手机' : 'Assign selected phone'} · {deviceId.slice(-6)}
          </button>}
        </div>
        <div className="studio-row">
          <label>{zh ? '重复' : 'Repeat'}
            <select value={draft.repeat} onChange={e => {
              const repeat = e.target.value as AutomationDraft['repeat']
              update({ repeat, enabled: repeat !== 'manual' && boundPhone(draft.deviceId) && (draft.repeat === 'manual' || draft.enabled) })
            }}>{Object.entries(repeatLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          </label>
          {draft.repeat === 'weekly' && <label>{zh ? '星期' : 'Weekday'}
            <select value={draft.weekday} onChange={e => update({ weekday: Number(e.target.value) })}>
              {weekdays.map((label, i) => <option key={label} value={i}>{label}</option>)}
            </select>
          </label>}
          {draft.repeat !== 'manual' && <label>{zh ? '本地时间' : 'Local time'}
            <input required type="time" value={draft.time} onChange={e => update({ time: e.target.value })} />
          </label>}
        </div>
        {draft.repeat !== 'manual' && (boundPhone(draft.deviceId) ? <label className="studio-row">
          <input type="checkbox" checked={draft.enabled} onChange={e => update({ enabled: e.target.checked })} />
          {zh ? '按时自动执行' : 'Run automatically'}
        </label> : <small className="studio-note">{zh ? '计划将暂停。连接并绑定手机后可启用定时。' : 'Schedule paused until you assign a phone and enable it.'}</small>)}
      </div>
      <div className="studio-row">
        <button className="primary" type="submit" disabled={saving}>{zh ? '保存工作流' : 'Save workflow'}</button>
        <button type="button" onClick={() => setEditing(undefined)}>{cancel}</button>
        {message || <small className="studio-note">{zh ? '刷新或关闭页面会丢失草稿。' : 'Reloading or closing this tab clears your draft.'}</small>}
      </div>
      </fieldset>
    </form> : <>
      <div className="studio-row">
        <button className="primary" onClick={() => createDraft(false)}>{zh ? '新建工作流' : 'New workflow'}</button>
        <span className="studio-note">{Intl.DateTimeFormat().resolvedOptions().timeZone}</span>
      </div>
      {!plans.length && !error && <section className="studio-card studio-stack plan-example">
        <div className="studio-row"><Workflow size={19} aria-hidden="true"/>
          <strong>{zh ? '早间简报' : 'Morning briefing'}</strong>
          <span className="studio-note">{zh ? '示例' : 'Example'}</span>
        </div>
        <ol>{sample.map(task => <li key={task}>{task}</li>)}</ol>
        <div className="studio-row">
          <button type="button" onClick={() => createDraft(true)}>{zh ? '使用示例' : 'Use example'}</button>
          <span className="studio-note">{zh ? '仅填入草稿，不会自动运行。' : 'Creates a draft. Nothing runs automatically.'}</span>
        </div>
      </section>}
      {plans.map(plan => {
        const next = nextOccurrence(plan)
        const proceed = resume(plan)
        const last = plan.history[0]
        return <section className="studio-card studio-stack" key={plan.id}>
        <div className="studio-row"><strong>{plan.title}</strong>
          <span className={next ? 'status ok' : 'status'}>
            {plan.repeat === 'weekly' ? weekdays[plan.weekday] : repeatLabels[plan.repeat]}
            {plan.repeat !== 'manual' && ` ${plan.time}${next ? '' : zh ? ' · 已暂停' : ' · Paused'}`}
          </span>
        </div>
        <span className="studio-note">{device(plan)}</span>
        {next && <small className="studio-note">{zh ? '下次执行' : 'Next run'} · {next.toLocaleString(zh ? 'zh-CN' : 'en-US', { dateStyle: 'short', timeStyle: 'short' })}</small>}
        <details><summary>{zh ? `${plan.tasks.length} 项任务` : `Tasks (${plan.tasks.length})`}</summary>
          <ol>{plan.tasks.map((text, i) => <li key={i}>{text}</li>)}</ol>
        </details>
        <div className="studio-row">
          {proceed && <button className="primary" disabled={!canRun(plan)} onClick={proceed}>{zh ? '继续剩余任务' : 'Continue remaining tasks'} · {last.completed + 1}/{last.total}</button>}
          <button disabled={!canRun(plan)} onClick={() => void launch(plan)}>{proceed ? zh ? '从头执行' : 'Restart' : zh ? '立即执行' : 'Run now'}</button>
          {plan.repeat !== 'manual' && boundPhone(plan.deviceId) && <button disabled={running?.id === plan.id}
            onClick={() => void save({ ...plan, enabled: !plan.enabled }, plan)}>
            {plan.enabled ? zh ? '暂停定时' : 'Pause schedule' : zh ? '启用定时' : 'Enable schedule'}</button>}
          <button disabled={running?.id === plan.id} onClick={() => { setDeleting(undefined); setEditing({ draft: plan, original: plan }) }}>{zh ? '编辑' : 'Edit'}</button>
          {deleting?.id === plan.id && deleting.revision === plan.revision ? <>
            <button className="danger" onClick={async () => { if (await remove(plan)) setDeleting(undefined) }}>{zh ? '确认删除' : 'Confirm deletion'}</button>
            <button onClick={() => setDeleting(undefined)}>{cancel}</button>
          </> : <button disabled={running?.id === plan.id} onClick={() => setDeleting({ id: plan.id, revision: plan.revision })}>{zh ? '删除' : 'Delete'}</button>}
        </div>
        {!running && !canRun(plan) && <small className="studio-note">{zh ? '请选中对应手机、配置模型，等当前任务结束后再试。' : 'Select the assigned phone, configure a model and wait for an idle chat.'}</small>}
        {plan.history.length > 0 && <details>
          <summary>{zh ? '执行记录' : 'Run history'} · {running?.id === plan.id ? zh ? '执行中' : 'Running' : last.reason ? reasons[last.reason] : results[last.status]}</summary>
          {plan.history.map(({ at, manual, completed, total, status, reason }, i) => <p className="studio-note" key={i}>
            {new Date(at).toLocaleString(zh ? 'zh-CN' : 'en-US')} · {manual ? zh ? '手动' : 'Manual' : zh ? '定时' : 'Scheduled'} · {reason ? reasons[reason] : results[status]} {completed}/{total}
          </p>)}
        </details>}
        </section>
      })}
    </>}
  </div>
}
