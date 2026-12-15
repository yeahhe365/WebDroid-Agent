import { Suspense, useEffect, useState } from 'react'
import { CircleDot, Play } from 'lucide-react'
import type { useBusyTask } from '../hooks/useBusyTask'
import type { useDeviceController } from '../hooks/useDeviceController'
import type { useRoutes } from '../hooks/useRoutes'
import { commitSkill } from '../lib/skillStore'
import { changeRoute, loadRoutes, routeHash, ROUTES_KEY, safeRouteText, type Route } from '../lib/routeReplay'
import { describeRouteStep as describe } from '../lib/skillLearning'
import { boundPhone } from '../lib/automations'
import { lazyWithRetry } from '../lib/lazyWithRetry'

const RouteTransfer = lazyWithRetry(() => import('./RouteTransfer'))

type Props = {
  zh: boolean
  routes: ReturnType<typeof useRoutes>
  device: ReturnType<typeof useDeviceController>
  runTask: ReturnType<typeof useBusyTask>['runTask']
  onClose: () => void
  blocked?: boolean
}

export function RoutesPanel({ zh, routes, device, runTask, onClose, blocked }: Props) {
  const [skill, setSkill] = useState<{ id: string; result: ReturnType<typeof commitSkill> }>()
  const [saved, setSaved] = useState(loadRoutes)
  const [transfer, setTransfer] = useState<Route | 'import'>()
  const [error, setError] = useState(false)
  const [editing, setEditing] = useState<{ original: Route; next: Route }>()
  const [deleting, setDeleting] = useState<Route>()
  const [legacy, setLegacy] = useState<{ route: Route; signal: AbortSignal; device: string; phone: string }>()
  const { recording, playing, stepCount, status, paused, draft } = routes
  const { connectionSignal, state, activeBackend } = device
  const serial = device.taskDeviceKey && boundPhone(device.taskDeviceKey) ? device.taskDeviceKey : undefined
  const canRun = serial && connectionSignal && !connectionSignal.aborted && !state.busyTask && !blocked
  const t = (cn: string, en: string) => zh ? cn : en
  const notice = status && {
    recovered: t('上次示范已中断。已找回核实过的步骤，请检查后保存或放弃。', 'Recording was interrupted. Review the recovered steps, then save or discard them.'),
    recorded: t('示范已结束。请核对步骤后保存。', 'Review the steps and save your demonstration.'),
    unsupported: t('示范停止。敏感、无名称或不支持的操作不会记录。', 'Recording stopped at a sensitive, unnamed or unsupported action.'),
    changed: t('页面或控件无法核对，已停止。请检查手机画面。', 'Stopped because the screen or control could not be verified. Check your phone.'),
    review: t('刚才的操作可能已生效，已停止。请先查看手机，避免重复操作。', 'Stopped. The last action may have taken effect. Check the phone before repeating it.'),
    device: t('请使用录制时的设备，并保持连接。', 'Keep the phone used for this demonstration connected and selected.'),
    stopped: t('已停止。', 'Stopped.'),
    done: t(`已核对全部 ${stepCount} 步。`, `Verified all ${stepCount} steps.`),
    limit: t('已达到 40 步上限，请保存。', 'Reached 40 steps. Save the recording to continue.'),
  }[status]
  useEffect(() => {
    function refresh(e: StorageEvent) {
      if (e.key === ROUTES_KEY || e.key === null) setSaved(loadRoutes())
    }
    window.addEventListener('storage', refresh)
    return () => window.removeEventListener('storage', refresh)
  }, [])
  function commit(original?: Route, next?: Route) {
    // Duplicating a tab can copy the session draft after its ID was assigned.
    if (!original && next && saved?.some(route => route.id === next?.id)) next = { ...next, id: crypto.randomUUID() }
    const ok = changeRoute(original, next)
    setError(!ok)
    setSaved(loadRoutes())
    if (ok) {
      if (!original) routes.discard()
      setEditing(undefined)
    }
    setDeleting(undefined)
  }
  function teach(route: Route) {
    const result = commitSkill({
      title: route.title, whenToUse: route.title, app: route.steps[0].source,
      steps: route.steps.map(step => describe(step, zh)),
    })
    setSkill({ id: route.id, result })
  }
  async function replay(route: Route) {
    if (!canRun || !connectionSignal || !serial) return
    // Old routes used only the serial. A match allows explicit migration,
    // never direct playback. The user must start playback separately.
    try {
      const device = await routeHash(serial)
      const old = state.deviceInfo?.serial
      if (route.device !== device && old && route.device === await routeHash(old)) {
        if (!connectionSignal.aborted) setLegacy({ route, signal: connectionSignal, device, phone: serial })
        return
      }
    } catch { setError(true); return }
    if (connectionSignal.aborted) return
    if (!loadRoutes()?.some(r => JSON.stringify(r) === JSON.stringify(route))) {
      setError(true)
      setSaved(loadRoutes())
      return
    }
    setError(false)
    void runTask('direct-command', t('回放路线', 'Replay route'), () => routes.play({
      route, serial, signal: connectionSignal, backend: activeBackend,
      refresh: device.refreshDisplayedSnapshot, invalidate: device.invalidateInteractiveFrame,
    }))
  }
  function steps(route: Route, completed = 0) {
    return <ol style={{ paddingInlineStart: 24, margin: 0, overflowWrap: 'anywhere' }}>
      {route.steps.map((step, i) => <li key={i}>{i < completed && '✓ '}{describe(step, zh)}</li>)}
    </ol>
  }
  const edit = editing?.next ?? draft
  const update = (next: Route) => editing ? setEditing({ ...editing, next }) : routes.setDraft(next)
  return <div className="studio-stack">
    <p className="studio-note">{t('在网页里示范打开应用、点选具名控件、滚动列表或返回。仅在本机保存路线和控件名称。输入与敏感步骤会结束示范。', 'Demonstrate app launches, labelled taps, list scrolling or navigation in this browser. Routes and button names stay local. Typing or sensitive steps end recording.')}</p>
    {!serial && <p className="studio-note">{t('请连接并选择可稳定识别的手机。', 'Select a phone with a stable device ID.')}</p>}
    {routes.draftError && <p role="alert">{draft
      ? t('无法更新临时草稿，请在刷新前保存路线。', 'Temporary storage unavailable. Save your route before reloading.')
      : t('临时草稿未能清除，刷新后可能再次出现。', 'Could not clear the draft. It may reappear after reloading.')}</p>}
    {error || !saved ? <p role="alert">{t('路线已变更或浏览器存储不可用，请检查后再试。', 'Routes changed or storage is unavailable. Check and retry.')}</p> : null}
    {notice && <p role="status">{notice}</p>}
    {playing || recording ? <section className="studio-card studio-stack">
      <strong aria-live="polite">{playing ? t(`回放「${routes.current?.title}」`, `Playing “${routes.current?.title}”`) : t('正在示范', 'Recording')} · {stepCount}{playing && ` / ${routes.current?.steps.length}`}</strong>
      <div className="studio-row">
        {playing && <button onClick={paused ? routes.resume : routes.pause}>{paused ? t('继续回放', 'Resume') : t('暂停回放', 'Pause')}</button>}
        {recording && <button onClick={onClose}>{t('继续示范', 'Continue recording')}</button>}
        <button className="primary" onClick={routes.stop}>{playing ? t('停止回放', 'Stop playback') : t('结束示范', 'Finish recording')}</button>
      </div>
      {routes.current ? steps(routes.current, stepCount) : draft && steps(draft)}
    </section> : edit ? <section className="studio-card studio-stack">
      <label>{t('路线名称', 'Route name')}<input maxLength={80} value={edit.title} placeholder={t('例如，查看电池用量', 'View battery usage')}
        onChange={event => update({ ...edit, title: event.target.value })} /></label>
      {edit.title && !safeRouteText(edit.title) && <small>{t('请避免敏感内容或长串数字。', 'Avoid private details or long numbers.')}</small>}
      {steps(edit)}
      <div className="studio-row">
        <button className="primary" disabled={!safeRouteText(edit.title)} onClick={() => commit(editing?.original, { ...edit, title: edit.title.trim() })}>{t('保存路线', 'Save route')}</button>
        <button disabled={edit.steps.length < 2} onClick={() => update({ ...edit, steps: edit.steps.slice(0, -1) })}>{t('移除末步', 'Trim last step')}</button>
        <button onClick={() => editing ? setEditing(undefined) : routes.discard()}>{editing ? t('取消', 'Cancel') : t('放弃草稿', 'Discard draft')}</button>
      </div>
    </section> : transfer ? <Suspense fallback={<p role="status">{t('正在加载…', 'Loading…')}</p>}>
      <RouteTransfer zh={zh} route={transfer === 'import' ? undefined : transfer}
        signal={canRun ? connectionSignal : undefined} phone={serial} name={state.deviceInfo?.name}
        close={() => { setTransfer(undefined); setSaved(loadRoutes()); setError(false) }} />
    </Suspense> : <>
      <div className="studio-row">
        <button className="primary" disabled={!canRun || !saved} onClick={() => {
          if (serial && connectionSignal && routes.start(connectionSignal, serial)) { setError(false); onClose() }
        }}><CircleDot size={16} />{t('开始示范', 'Start recording')}</button>
        <button onClick={() => setTransfer('import')}>{t('导入路线', 'Import route')}</button>
        <span className="studio-note">{t('再次打开此页结束示范并保存。', 'Return here to finish and save.')}</span>
      </div>
      <p className="studio-note">{t('回放会直接操作录制时的手机，无需模型。请先回到起始页面，页面不符时会停止。', 'Playback operates the original phone locally without a model. Return to the starting screen first. A mismatch stops playback.')}</p>
      {saved?.map(route => <section key={route.id} className="studio-card studio-stack">
        <strong style={{ overflowWrap: 'anywhere' }}>{route.title}</strong>
        <small className="studio-note" style={{ overflowWrap: 'anywhere' }}>{route.steps[0].source} · {route.steps.length} {t('步', 'steps')}</small>
        {steps(route)}
        <div className="studio-row">
          {legacy?.route === route && legacy.signal === connectionSignal && legacy.phone === serial ? <>
            <span>{t('旧路线仅记录了序列号摘要。请确认当前手机是原设备。绑定后不会自动回放。', 'This older route only checks the serial. Confirm the original phone. Binding does not start playback.')}</span>
            <button onClick={() => setLegacy(undefined)}>{t('取消', 'Cancel')}</button>
            <button disabled={!canRun} onClick={() => {
              if (!legacy.signal.aborted) commit(route, { ...route, device: legacy.device })
              setLegacy(undefined)
            }}>{t('确认绑定原手机', 'Bind original phone')}</button>
          </> : deleting?.id === route.id ? <>
            <button onClick={() => commit(deleting)}>{t('确认删除', 'Confirm deletion')}</button>
            <button onClick={() => setDeleting(undefined)}>{t('取消', 'Cancel')}</button>
          </> : <>
            <button disabled={!canRun} onClick={() => replay(route)}><Play size={15} />{t('回放路线', 'Replay route')}</button>
            <button onClick={() => teach(route)}>{t('存为技能', 'Save as skill')}</button>
            <button onClick={() => setTransfer(route)}>{t('导出路线', 'Export route')}</button>
            <button onClick={() => setEditing({ original: route, next: route })}>{t('编辑', 'Edit')}</button>
            <button onClick={() => setDeleting(route)}>{t('删除', 'Delete')}</button>
          </>}
        </div>
        {skill?.id === route.id && <small role="status" className="studio-note">{{
          saved: t('已存为暂停的技能。在技能管理中恢复试用后，模型才会参考它。', 'Saved as a paused skill. Resume its trial in Skills to let the model use it.'),
          duplicate: t('已有同名技能，请修改路线名称。', 'That skill already exists. Rename the route first.'),
          invalid: t('请检查隐私内容。技能最多 24 步，名称最多 60 字。', 'Check for private details. Skills allow 24 steps and 60 characters in the name.'),
          full: t('技能库已满。', 'Skill library full.'),
          changed: t('请重新打开路线后再试。', 'Reopen this route and retry.'),
          error: t('请检查浏览器存储后重试。', 'Check browser storage and retry.'),
        }[skill.result]}</small>}
      </section>)}
    </>}
  </div>
}
