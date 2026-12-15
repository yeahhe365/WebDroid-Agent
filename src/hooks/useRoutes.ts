import { useCallback, useEffect, useRef, useState } from 'react'
import type { DeviceBackend } from '../adapters/deviceTypes'
import type { AgentAction, ScreenSize } from '../lib/actionTypes'
import type { ReplayInput, Route, RouteStep } from '../lib/routeReplay'
import { readRouteDraft, saveRouteDraft } from '../lib/routeDraft'
import { boundPhone } from '../lib/automations'

type Status = 'recorded' | 'unsupported' | 'changed' | 'review' | 'device' | 'stopped' | 'done' | 'limit' | 'recovered'
type Recording = { id: string; signal: AbortSignal; serial: string; steps: RouteStep[]; detach: () => void }

export function useRoutes() {
  const active = useRef<Recording | null>(null)
  const playback = useRef<AbortController | null>(null)
  const wait = useRef<{ until: Promise<void>; resume: () => void } | null>(null)
  const [draft, updateDraft] = useState(readRouteDraft)
  const [draftError, setDraftError] = useState(false)
  const [recording, setRecording] = useState(false)
  const [playing, setPlaying] = useState<Route>()
  const [paused, setPaused] = useState(false)
  const [stepCount, setStepCount] = useState(draft?.steps.length ?? 0)
  const [status, setStatus] = useState<Status | undefined>(draft && 'recovered')

  const setDraft = useCallback((next?: Route) => {
    updateDraft(next)
    setStepCount(next?.steps.length ?? 0)
    setDraftError(!saveRouteDraft(next))
  }, [])

  const finish = useCallback((reason: Status): undefined => {
    active.current?.detach()
    active.current = null
    setRecording(false)
    setStatus(reason)
  }, [])
  const resume = useCallback(() => {
    wait.current?.resume()
    wait.current = null
    setPaused(false)
  }, [])
  function pause() {
    if (!playback.current || wait.current) return
    let release!: () => void
    const until = new Promise<void>((resolve) => { release = resolve })
    wait.current = { until, resume: release }
    setPaused(true)
  }
  const stop = useCallback(() => {
    if (active.current) finish(active.current.steps.length ? 'recorded' : 'stopped')
    playback.current?.abort()
    resume()
  }, [finish, resume])
  useEffect(() => () => {
    active.current?.detach()
    active.current = null
    playback.current?.abort()
  }, [])

  function start(signal: AbortSignal, serial: string) {
    if (signal.aborted || !boundPhone(serial) || active.current || playback.current || draft) return false
    const lost = () => finish('device')
    signal.addEventListener('abort', lost, { once: true })
    active.current = { id: crypto.randomUUID(), signal, serial, steps: [], detach: () => signal.removeEventListener('abort', lost) }
    setRecording(true)
    setStepCount(0)
    setStatus(undefined)
    return true
  }

  // The controller calls the returned callback only for this command. A failed
  // observation never interrupts the user's manual command or learns later ones.
  const beforeDirectAction = useCallback(async (action: AgentAction, signal: AbortSignal,
    backend: DeviceBackend, screen?: ScreenSize) => {
    const run = active.current
    if (!run) return
    if (signal !== run.signal || signal.aborted) return finish('device')
    try {
      const { recordTarget, routeFrame, routeHash, ROUTE_LIMIT } = await import('../lib/routeReplay')
      const before = await routeFrame(backend, signal, screen)
      if (active.current !== run) return
      const previous = run.steps.at(-1)
      if (!before || (previous && before.signature !== previous.after)) return finish('changed')
      const target = await recordTarget(before, action)
      const device = await routeHash(run.serial)
      if (active.current !== run) return
      if (!target) return finish('unsupported')
      return async (success: boolean) => {
        if (active.current !== run) return
        if (!success) return finish('review')
        const after = await routeFrame(backend, signal).catch(() => null)
        if (active.current !== run) return
        if (!after || before.signature === after.signature ||
          (target.kind === 'launch' && target.app !== after.source)) return finish('changed')
        run.steps.push({ source: before.source, before: before.signature, after: after.signature, target })
        setDraft({ id: run.id, title: '', device, steps: [...run.steps] })
        if (run.steps.length >= ROUTE_LIMIT) finish('limit')
      }
    } catch {
      if (active.current === run) finish('changed')
    }
  }, [finish, setDraft])

  async function play(input: Omit<ReplayInput, 'progress' | 'paused'>) {
    if (!boundPhone(input.serial) || draft || active.current || playback.current || input.signal.aborted) return
    const control = new AbortController()
    playback.current = control
    const signal = AbortSignal.any([input.signal, control.signal])
    setPlaying(input.route)
    setStatus(undefined)
    setStepCount(0)
    try {
      const { replayRoute } = await import('../lib/routeReplay')
      setStatus(await replayRoute({ ...input, signal, progress: setStepCount, paused: () => wait.current?.until }))
    } catch {
      setStatus('changed')
    } finally {
      playback.current = null
      resume()
      setPlaying(undefined)
    }
  }

  return {
    start, stop, pause, resume, play, beforeDirectAction, status, stepCount, recording,
    playing: Boolean(playing), current: playing, paused, draft, setDraft, draftError,
    discard() { setDraft(undefined); setStatus(undefined) },
  }
}
