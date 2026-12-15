import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AUTOMATIONS_KEY, boundPhone, canRun, checkpoint, nextOccurrence, readAutomations, slotFor, updateAutomations, validateAutomation,
  type Automation, type AutomationDraft, type AutomationError, type AutomationInput, type AutomationResult,
} from '../lib/automations'

type Progress = { id: string; title: string; step: number; total: number }
type Trigger = { slot: string; target: number }
type Editing = { draft: AutomationDraft; original?: Automation }

function inWindow(target: number, now: number) {
  return now >= target && now < target + 15000
}

// Both runs and edits take this lock before any phone or storage lock. Edits
// must fail immediately rather than wait to delete a newly completed run.
function withPlanLock<T>(id: string, action: (lock: Lock | null) => Promise<T>) {
  return navigator.locks.request(`${AUTOMATIONS_KEY}/${id}`, { ifAvailable: true }, action)
}

// A workflow may be unassigned, and multiple workflows can target one phone.
// Neither lock may queue a run behind one already in progress in another tab.
function withAutomationLocks(id: string, deviceId: string, execute: (conflict?: 'plan' | 'phone') => Promise<void>) {
  return withPlanLock(id, lock => {
    if (!lock) return execute('plan')
    return navigator.locks.request(`${AUTOMATIONS_KEY}/phone/${deviceId}`, { ifAvailable: true }, phone => execute(phone ? undefined : 'phone'))
  })
}

export function useAutomations(input: AutomationInput) {
  const [plans, setPlans] = useState(readAutomations)
  const [editing, setEditing] = useState<Editing>()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<AutomationError | 'locked' | null>(null)
  const [running, setRunning] = useState<Progress | null>(null)
  const latest = useRef(input)
  const releaseStep = useRef<(() => void) | null>(null)
  const selectedAt = useRef(0)
  useLayoutEffect(() => { selectedAt.current = Date.now() }, [input.deviceId])
  const active = useRef<{ cancelled: boolean; inTask: boolean; suspended: boolean } | null>(null)

  useLayoutEffect(() => {
    if (active.current && (latest.current.deviceId !== input.deviceId || latest.current.threadId !== input.threadId)) {
      active.current.cancelled = true
    }
    latest.current = input
    const release = releaseStep.current
    releaseStep.current = null
    release?.()
  })

  const stop = useCallback(() => {
    const run = active.current
    if (!run) return
    run.cancelled = true
    releaseStep.current?.()
    if (run.inTask) latest.current.stop()
  }, [])

  const update = useCallback(async (edit: Parameters<typeof updateAutomations>[0]) => {
    const result = await updateAutomations(edit)
    if ('list' in result && result.list) setPlans(result.list)
    const error = 'error' in result ? result.error : null
    setError(error ?? null)
    return !error
  }, [])

  const editPlan = async (original: Automation | undefined, edit: Parameters<typeof updateAutomations>[0]) => {
    if (!original) return update(edit)
    if (!navigator.locks?.request) {
      setError('unsupported')
      return false
    }
    try {
      return await withPlanLock(original.id, async lock => {
        if (lock) return update(edit)
        setError('locked')
        return false
      })
    } catch {
      setError('storage')
      return false
    }
  }

  const save = async (draft: AutomationDraft, original?: Automation) => {
    const invalid = validateAutomation(draft)
    if (invalid) {
      setError(invalid)
      return false
    }
    return editPlan(original, (list) => {
      let plan: Automation
      if (original) {
        const current = list.find(item => item.id === original.id)
        if (!current || current.revision !== original.revision) return 'changed'
        const { id, history, lastSlot, revision } = current
        plan = Object.assign(current, draft, { id, history, lastSlot, revision: revision + 1 })
      } else {
        plan = { ...draft, id: crypto.randomUUID(), revision: 1, history: [] }
        list.unshift(plan)
      }
      // A delayed timer in another tab must not pick up a plan that wasn't
      // armed when this minute started.
      plan.armedAt = Date.now()
      const elapsed = slotFor(plan, new Date())
      if (elapsed) plan.lastSlot = elapsed
    })
  }

  const remove = (plan: Automation) => editPlan(plan, (list) => {
    const index = list.findIndex(item => item.id === plan.id && item.revision === plan.revision)
    if (index < 0) return 'changed'
    list.splice(index, 1)
  })

  const launch = useCallback(async (plan: Automation, due?: Trigger, resume?: AutomationResult) => {
    if (active.current) {
      // A clash is a missed occurrence, not permission to run later. Save
      // it even when this workflow's previous run is still in progress.
      if (due) await update(list => {
        const current = list.find(item => item.id === plan.id)
        if (!current || current.revision !== plan.revision || slotFor(current, new Date()) !== due.slot) return
        current.lastSlot = due.slot
        current.history.unshift({ at: Date.now(), manual: false, completed: 0, total: current.tasks.length, status: 'busy' })
        current.history.length = Math.min(current.history.length, 10)
      })
      return
    }
    if (!navigator.locks?.request) return setError('unsupported')
    const manual = !due
    const run = { cancelled: false, inTask: false, suspended: false }
    active.current = run
    // Check timer gaps rather than task duration. A long model request is fine
    // while the event loop keeps ticking. Recheck before every dispatch, even
    // when the returning request's callback runs before the overdue timer.
    let pulse = Date.now()
    const check = () => {
      const now = Date.now()
      if (now - pulse >= 90000) run.suspended = true
      pulse = now
    }
    const heartbeat = window.setInterval(check, 30000)
    try {
      await withAutomationLocks(plan.id, latest.current.deviceId ?? '', async conflict => {
        // Only the holder of this workflow's lock may claim its slot.
        if (conflict === 'plan' || (conflict && manual) || run.cancelled) {
          if (manual) setError('busy')
          return
        }
        const receipt: AutomationResult = {
          at: Date.now(), manual, total: plan.tasks.length, completed: resume?.completed ?? 0, status: 'unfinished',
        }
        const claimed = await update(list => {
          const current = list.find(item => item.id === plan.id)
          if (!current || current.revision !== plan.revision) return 'changed'
          if (resume) {
            const previous = checkpoint(current, latest.current.threadId)
            if (!previous || previous.at !== resume.at || previous.completed !== resume.completed) return 'changed'
            if (run.cancelled || !canRun(current, latest.current)) return 'busy'
          }
          if (due) {
            if (slotFor(current, new Date(due.target)) !== due.slot) return 'busy'
            current.lastSlot = due.slot
          }
          if (conflict || run.cancelled || !canRun(current, latest.current)) receipt.status = 'busy'
          current.history = [{ ...receipt }, ...current.history].slice(0, 10)
        })
        if (!claimed || receipt.status === 'busy') return
        const persist = (status: AutomationResult['status']) => update(list => {
          const current = list.find(item => item.id === plan.id)
          const entry = current?.history.find(item => item.status === 'unfinished' && item.at === receipt.at)
          if (!entry) return 'changed'
          Object.assign(entry, receipt, { status })
        })
        for (const task of plan.tasks.slice(receipt.completed)) {
          const current = readAutomations()?.find(item => item.id === plan.id)
          // Acquiring a lock or saving the claim may have taken us past the
          // original deadline. This only limits when a workflow can start.
          if (due && !receipt.completed && !inWindow(due.target, Date.now())) {
            receipt.status = 'busy'
            receipt.reason = 'expired'
            break
          }
          if (run.cancelled || current?.revision !== plan.revision || !canRun(plan, latest.current)) {
            receipt.status = 'paused'
            break
          }
          check()
          if (run.suspended) {
            receipt.status = 'paused'
            receipt.reason = 'suspended'
            receipt.checkpoint = { revision: plan.revision, threadId: latest.current.threadId }
            break
          }
          setRunning({ id: plan.id, title: plan.title, step: receipt.completed + 1, total: receipt.total })
          try {
            if (receipt.completed === (resume?.completed ?? 0)) latest.current.onStart?.(manual)
            run.inTask = true
            receipt.status = await latest.current.runAutomationTask(task, () => {
              check()
              return active.current === run && !run.cancelled && !run.suspended
            })
            if (run.suspended && receipt.status !== 'done') {
              receipt.status = 'paused'
              receipt.reason = 'suspended'
            }
          } catch {
            receipt.status = 'failed'
          } finally {
            run.inTask = false
          }
          if (receipt.status !== 'done') break
          receipt.completed++
          if (receipt.completed === receipt.total) break
          if (!await persist('unfinished')) return
          // A completed agent can still be marked busy in the last commit.
          // Wait for the commit that releases it, never retry a rejected task.
          if (!run.cancelled && latest.current.busy) {
            await new Promise<void>(resolve => {
              releaseStep.current = resolve
              setRunning({ id: plan.id, title: plan.title, step: receipt.completed, total: receipt.total })
            })
          }
        }
        await persist(receipt.status)
      })
    } catch {
      setError('storage')
    } finally {
      window.clearInterval(heartbeat)
      active.current = null
      setRunning(null)
    }
  }, [update])

  useEffect(() => {
    const freeze = () => { if (active.current) active.current.suspended = true }
    const refresh = (event: StorageEvent) => {
      if (event.key === AUTOMATIONS_KEY || event.key === null) setPlans(readAutomations())
    }
    // Arm only the next minute boundary. Reloads, device reconnects, sleep
    // and background timer throttling must not replay missed occurrences.
    let timer: number
    let reportTimer: number
    function arm() {
      const target = (Math.floor(Date.now() / 60000) + 1) * 60000
      timer = window.setTimeout(() => {
        const now = Date.now()
        const missed: ((list: Automation[]) => void)[] = []
        let reportAt = 0
        for (const plan of readAutomations() ?? []) {
          const date = nextOccurrence(plan, Math.max(target - 1, plan.armedAt ?? 0))
          if (!date || date.getTime() > now) continue
          const at = date.getTime()
          const slot = slotFor(plan, date)!
          const timely = at === target && inWindow(target, now)
          if (timely && selectedAt.current < target && latest.current.deviceId === plan.deviceId) {
            void launch(plan, { slot, target })
            continue
          }
          // A different tab may still claim this slot with its selected phone.
          // Only report a miss after the entire dispatch window has closed.
          reportAt = Math.max(reportAt, at + 15000)
          missed.push(list => {
            const current = list.find(item => item.id === plan.id)
            if (!current || current.revision !== plan.revision || slotFor(current, date) !== slot ||
                current.history.some(entry => !entry.manual && entry.at >= at)) return
            current.lastSlot = slot
            current.history.push({ at, manual: false, total: current.tasks.length, completed: 0,
              status: 'busy', reason: timely ? 'unselected' : 'expired' })
            current.history.sort((a, b) => b.at - a.at)
            current.history.length = Math.min(current.history.length, 10)
          })
        }
        if (missed.length) reportTimer = window.setTimeout(() => {
          void update(list => missed.forEach(report => report(list)))
        }, reportAt - now)
        arm()
      }, target - Date.now())
    }
    arm()
    window.addEventListener('storage', refresh)
    window.addEventListener('pagehide', stop)
    document.addEventListener('freeze', freeze)
    return () => {
      if (active.current) active.current.cancelled = true
      releaseStep.current?.()
      window.clearTimeout(timer)
      window.clearTimeout(reportTimer)
      window.removeEventListener('storage', refresh)
      window.removeEventListener('pagehide', stop)
      document.removeEventListener('freeze', freeze)
    }
  }, [launch, stop, update])

  return {
    editing, setEditing, saving, setSaving,
    resume: (plan: Automation) => {
      const entry = checkpoint(plan, input.threadId)
      if (entry) return () => launch(plan, undefined, entry)
    },
    plans: plans ?? [], error: plans === null ? 'storage' as const : error, running, save, remove, stop,
    launch: (plan: Automation) => launch(plan), canRun: (plan: Automation) => !running && canRun(plan, input),
    deviceId: input.deviceId && boundPhone(input.deviceId) ? input.deviceId : '', deviceName: input.deviceName ?? '',
  }
}
