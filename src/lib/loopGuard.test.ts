import { describe, expect, it } from 'vitest'
import type { DeviceScreenTree } from '../adapters/uiAutomator'
import { LoopGuard } from './loopGuard'

function screen(label: string): DeviceScreenTree {
  return { nodes: [
    { index: 0, text: 'List', className: 'android.widget.TextView' },
    { index: 1, text: label, className: 'android.widget.TextView',
      bounds: { left: 10, top: 20, right: 300, bottom: 90 }, selected: false },
  ] }
}

const tap = (reason: string, tree = screen('Same row')) => ({
  action: { action: 'tap', x: 40, y: 50, reason } as const,
  currentApp: 'Shop', deviceState: { packageName: 'shop' }, screenTree: tree,
})

describe('LoopGuard', () => {
  it('ignores changing rationale for the same target on a static screen', () => {
    const guard = new LoopGuard()
    expect(guard.check(tap('try again')).stop).toBeUndefined()
    expect(guard.check(tap('search elsewhere')).stop).toBeUndefined()
    expect(guard.check(tap('move to item')).warning).toContain('No new content')
    expect(guard.check(tap('one more try')).stop).toContain('without progress')
  })

  it('normalizes tiny coordinate changes when identifying a repeated tap target', () => {
    const guard = new LoopGuard()
    for (let i = 0; i < 3; i++) {
      expect(guard.check({
        action: { action: 'tap', x: 101 + i * 7, y: 211 + i * 5 },
        currentApp: 'Shop', deviceState: { packageName: 'shop' }, screenTree: screen('Same row'),
      }).stop).toBeUndefined()
    }
    expect(guard.check({
      action: { action: 'tap', x: 120, y: 223 },
      currentApp: 'Shop', deviceState: { packageName: 'shop' }, screenTree: screen('Same row'),
    }).stop).toContain('without progress')
  })

  it('allows the same swipe while new rows keep arriving', () => {
    const guard = new LoopGuard()
    for (const row of ['one', 'two', 'three', 'four', 'five', 'six']) {
      const checked = guard.check({
        action: { action: 'swipe', fromX: 20, fromY: 400, toX: 20, toY: 100 },
        currentApp: 'Shop', deviceState: { packageName: 'shop' }, screenTree: screen(row),
      })
      expect(checked.stop).toBeUndefined()
    }
  })

  it('warns after two cycles and stops after a third A-B-A-B cycle', () => {
    const guard = new LoopGuard()
    const check = (name: string) => guard.check({
      action: { action: 'back' }, currentApp: 'Shop', deviceState: { packageName: 'shop' }, screenTree: screen(name),
    })
    check('A'); check('B'); check('A')
    expect(check('B').warning).toContain('No new content')
    check('A'); check('B')
    expect(check('A').stop).toContain('cycles')
  })

  it('counts observed no-effect outcomes, not waiting or a screen transition as stagnation', () => {
    const guard = new LoopGuard()
    const first = { ...tap('first'), actionEffect: { kind: 'no_effect' as const } }
    expect(guard.check(first).stalled).toBe(false)
    const second = { ...tap('second'), actionEffect: { kind: 'no_effect' as const } }
    expect(guard.check(second).stalled).toBe(false)
    const third = { ...tap('third'), actionEffect: { kind: 'no_effect' as const } }
    expect(guard.check(third).stalled).toBe(true)
  })

  it('has a fixed upper bound for repeated waits when the screen tree is unavailable', () => {
    const guard = new LoopGuard()
    for (let i = 0; i < 3; i++) {
      expect(guard.check({ action: { action: 'wait', ms: 1000 }, currentApp: 'Shop' }).stop).toBeUndefined()
    }
    expect(guard.check({ action: { action: 'wait', ms: 1000 }, currentApp: 'Shop' }).stop).toContain('wait')
  })
})
