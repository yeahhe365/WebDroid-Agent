import { describe, expect, it } from 'vitest'
import type { DeviceScreenTree, ScreenTreeNode } from '../adapters/uiAutomator'
import {
  assessTreeQuality,
  canUseTreeOnly,
  hasBlindArea,
  promptNodeLimit,
  treeQualityPromptNote,
} from './treeQuality'

let nextIndex = 0

function node(partial: Partial<ScreenTreeNode> = {}): ScreenTreeNode {
  nextIndex += 1
  return {
    index: nextIndex,
    bounds: { left: 0, top: 0, right: 100, bottom: 100 },
    ...partial,
  }
}

function tree(...nodes: ScreenTreeNode[]): DeviceScreenTree {
  return { nodes }
}

const named = (text: string, bounds?: ScreenTreeNode['bounds']) =>
  node({ text, ...(bounds ? { bounds } : {}) })

describe('tree quality', () => {
  const actionableTree = tree(
    ...Array.from({ length: 8 }, (_, index) =>
      node({
        text: `Setting ${index}`,
        clickable: true,
        bounds: { left: index * 10, top: 10, right: index * 10 + 8, bottom: 30 },
      }),
    ),
  )

  it('only enables tree-only requests for explicitly preferred, actionable settings screens', () => {
    expect(canUseTreeOnly({
      enabled: true,
      tree: actionableTree,
      screen: { width: 1080, height: 2400 },
      task: 'Turn off Bluetooth',
    })).toBe(true)
    expect(canUseTreeOnly({
      enabled: false,
      tree: actionableTree,
      screen: { width: 1080, height: 2400 },
      task: 'Turn off Bluetooth',
    })).toBe(false)
  })

  it('keeps screenshots for visual requests, screenshot recall, incomplete trees, and bad bounds', () => {
    const input = {
      enabled: true,
      tree: actionableTree,
      screen: { width: 1080, height: 2400 },
      task: 'Turn off Bluetooth',
    }
    expect(canUseTreeOnly({ ...input, task: 'Read the screenshot and identify the blue icon' })).toBe(false)
    expect(canUseTreeOnly({ ...input, userMessages: ['Please inspect this chart first'] })).toBe(false)
    expect(canUseTreeOnly({ ...input, hasRecalledScreenshots: true })).toBe(false)
    expect(canUseTreeOnly({ ...input, tree: tree(...actionableTree.nodes.slice(0, 4)) })).toBe(false)
    expect(canUseTreeOnly({
      ...input,
      tree: tree(...actionableTree.nodes.map((item) => ({
        ...item,
        bounds: { left: 0, top: 0, right: 4000, bottom: 300 },
      }))),
    })).toBe(false)
  })

  it('treats a missing tree as unusable', () => {
    expect(assessTreeQuality(undefined)).toEqual({ quality: 'unusable', reason: 'empty_tree' })
    expect(assessTreeQuality(tree())).toEqual({ quality: 'unusable', reason: 'empty_tree' })
  })

  it('accepts a screen with enough named nodes', () => {
    const check = assessTreeQuality(
      tree(...Array.from({ length: 8 }, (_, index) => named(`item ${index}`))),
    )

    expect(check).toEqual({ quality: 'adequate' })
    expect(treeQualityPromptNote(check)).toBeNull()
  })

  it('flags controls that carry no readable name', () => {
    const check = assessTreeQuality(
      tree(
        node({ clickable: true }),
        node({ clickable: true }),
        node({ clickable: true }),
        node({ clickable: true, text: 'ok' }),
      ),
    )

    expect(check.quality).toBe('partial')
    expect(check.reason).toBe('unlabeled_controls')
    expect(treeQualityPromptNote(check)).toContain('many controls carry no text')
  })

  it('calls a tree with no text at all unusable', () => {
    expect(assessTreeQuality(tree(node({ clickable: true }), node()))).toEqual({
      quality: 'unusable',
      reason: 'no_text',
    })
  })

  it('does not accept a resource id as a name', () => {
    const check = assessTreeQuality(
      tree(
        node({ clickable: true, resourceId: 'app:id/a' }),
        node({ clickable: true, resourceId: 'app:id/b' }),
        node({ clickable: true, resourceId: 'app:id/c' }),
        node({ clickable: true, resourceId: 'app:id/d' }),
      ),
    )

    expect(check.reason).toBe('unlabeled_controls')
  })

  it('treats a large nameless clickable region as a blind area', () => {
    const screen = { left: 0, top: 0, right: 1000, bottom: 1000 }
    const canvas = node({ clickable: true, bounds: screen })
    const check = assessTreeQuality(tree(canvas, named('hello'), named('world')))

    expect(hasBlindArea(tree(canvas, named('hello'), named('world')).nodes)).toBe(true)
    expect(check.reason).toBe('blind_area')
  })

  it('does not call a container blind when named nodes sit inside it', () => {
    const screen = { left: 0, top: 0, right: 1000, bottom: 1000 }
    const plate = node({ clickable: true, bounds: screen })
    const inside = (text: string) =>
      named(text, { left: 10, top: 10, right: 200, bottom: 60 })
    const nodes = tree(plate, inside('one'), inside('two'), inside('three'))

    expect(hasBlindArea(nodes.nodes)).toBe(false)
  })

  it('spends a bigger node budget on a poor tree', () => {
    const poor = assessTreeQuality(tree(node({ clickable: true }), node({ clickable: true })))
    const good = assessTreeQuality(
      tree(...Array.from({ length: 8 }, (_, index) => named(`item ${index}`))),
    )

    expect(promptNodeLimit(poor)).toBeGreaterThan(promptNodeLimit(good))
  })

  it('explains an empty tree in the prompt note', () => {
    expect(treeQualityPromptNote(assessTreeQuality(undefined))).toContain('the tree is empty')
  })
})

describe('screens that need an image even with enough readable text', () => {
  const input = {
    enabled: true,
    screen: { width: 1080, height: 2400 },
    task: 'Open Display',
  }
  const controls = Array.from({ length: 8 }, (_, index) =>
    node({ text: `Setting ${index}`, clickable: true }),
  )

  it('retains the screenshot for ambiguous or unusable controls and visual surfaces', () => {
    for (const extra of [
      node({ clickable: true, text: 'Setting 2' }),
      node({ clickable: true, text: 'Display', enabled: false }),
      node({ clickable: true, text: 'Display', bounds: undefined }),
      node({ clickable: true }),
      node({ className: 'android.webkit.WebView' }),
      node({ className: 'android.view.SurfaceView' }),
    ]) {
      expect(canUseTreeOnly({ ...input, tree: tree(...controls, extra) })).toBe(false)
    }
    expect(canUseTreeOnly({
      ...input,
      tree: tree(...controls.map((control) => ({ ...control, enabled: false }))),
    })).toBe(false)
    expect(canUseTreeOnly({
      ...input,
      tree: tree(...controls, ...Array.from({ length: 60 }, () => named('row'))),
    })).toBe(false)
  })

  it('checks visual details requested by any user message', () => {
    for (const message of ['Compare both photos', '点击蓝色图标', 'What color is the icon?']) {
      expect(canUseTreeOnly({ ...input, tree: tree(...controls), userMessages: [message] })).toBe(false)
    }
  })
})
