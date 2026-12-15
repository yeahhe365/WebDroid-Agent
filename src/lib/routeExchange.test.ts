import { describe, expect, it, vi } from 'vitest'
import { exportRoute, previewRoute, ROUTE_FILE_LIMIT } from './routeExchange'
import type { Route } from './routes'

const hash = (n: number) => n.toString(16).padStart(64, 'a')
const source = 'com.android.settings'
const route: Route = {
  title: '电池', device: 'e'.repeat(64), id: crypto.randomUUID(),
  steps: [
    { source, before: hash(1), after: hash(2), target: { kind: 'tap', label: '耗电详情', key: hash(10) } },
    { source, before: hash(2), after: hash(3), target: { kind: 'scroll', up: false, key: hash(11) } },
    { source, before: hash(3), after: hash(4), target: { kind: 'back' } },
    { source, before: hash(4), after: hash(5), target: { kind: 'home' } },
    { source, before: hash(5), after: hash(6), target: { kind: 'launch', app: source } },
  ],
}
const file = (data: unknown) => new Blob([JSON.stringify({ type: 'webdroid-route', version: 1, data })])

describe('portable navigation routes', () => {
  it('round-trips only validated navigation fields with no local identifiers', async () => {
    const extra = { ...route, serial: 'private', steps: route.steps.map(step => ({ ...step,
      screenshot: 'private', target: { ...step.target, x: 10, y: 15, text: 'private' } })) }
    const exported = exportRoute(extra)
    const data = { title: route.title, steps: route.steps }
    expect(exported).toEqual({ type: 'webdroid-route', version: 1, data })
    expect(await previewRoute(new Blob([JSON.stringify(exported)]))).toEqual(data)
    expect(await previewRoute(file(extra))).toEqual(data)
  })

  it.each([
    { kind: 'tap', label: '允许', key: hash(1) },
    { kind: 'tap', label: 'Sign in', key: hash(1) },
    { kind: 'tap', label: 'Check', x: 40, y: 50 },
    { kind: 'launch', app: 'com.example.bank' },
    { kind: 'launch', app: 'com.android.permissioncontroller' },
    { kind: 'open_url', url: 'https://example.org/' },
    { kind: 'input_text', text: 'private' },
    { kind: 'scroll', up: 1, key: hash(2) },
  ])('refuses unsafe or incomplete target $kind', async target => {
    const invalid = { ...route, steps: [{ ...route.steps[0], target }] }
    expect(await previewRoute(file(invalid))).toBeUndefined()
    expect(exportRoute(invalid as Route)).toBeUndefined()
  })

  it('rejects an unknown format, a broken chain, sensitive text and overlong routes', async () => {
    const invalid = [new Blob(['{']), new Blob([JSON.stringify(route)]),
      new Blob([JSON.stringify({ ...exportRoute(route), version: 2 })]),
      file({ ...route, steps: route.steps.slice().reverse() }), file({ ...route, title: '验证码 345678' }),
      file({ ...route, steps: Array.from({ length: 41 }, (_, i) => ({ ...route.steps[0], before: hash(i), after: hash(i + 1) })) }),
    ]
    for (const item of invalid) expect(await previewRoute(item)).toBeUndefined()
  })

  it('checks byte size before reading and handles unreadable files', async () => {
    const text = vi.fn(async () => { throw new Error('read failed') })
    for (const size of [0, ROUTE_FILE_LIMIT + 1]) expect(await previewRoute({ size, text })).toBeUndefined()
    expect(text).not.toHaveBeenCalled()
    expect(await previewRoute({ size: 1, text })).toBeUndefined()
    expect(text).toHaveBeenCalledOnce()
  })
})
