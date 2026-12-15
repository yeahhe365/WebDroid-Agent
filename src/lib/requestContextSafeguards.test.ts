import { describe, expect, it } from 'vitest'
import { buildChatCompletionPayload } from './openAiPayload'
import type { DeviceScreenTree } from '../adapters/uiAutomator'

function actionableTree(): DeviceScreenTree {
  return {
    nodes: Array.from({ length: 8 }, (_, index) => ({
      index,
      text: `Setting ${index}`,
      clickable: true,
      bounds: { left: index * 20, top: 10, right: index * 20 + 16, bottom: 38 },
    })),
  }
}

describe('request context safeguards', () => {
  it('keeps the default screenshot and removes current and recalled images only in tree-only mode', () => {
    const base = {
      model: 'agent-model',
      task: 'Turn off Bluetooth',
      screen: { width: 400, height: 800 },
      screenTree: actionableTree(),
      screenshotDataUrl: 'data:image/png;base64,current-screen',
      recalledScreenshots: [{
        label: 'step 2',
        dataUrl: 'data:image/png;base64,recalled-screen',
        screen: { width: 400, height: 800 },
      }],
    }

    const regular = buildChatCompletionPayload(base)
    expect(JSON.stringify(regular)).toContain('data:image/png;base64,current-screen')
    expect(JSON.stringify(regular)).toContain('data:image/png;base64,recalled-screen')

    const treeOnly = buildChatCompletionPayload({ ...base, treeOnly: true })
    expect(JSON.stringify(treeOnly)).not.toContain('data:image/png;base64,current-screen')
    expect(JSON.stringify(treeOnly)).not.toContain('data:image/png;base64,recalled-screen')
    expect(JSON.stringify(treeOnly)).toContain('screen_tree_only')
    expect(JSON.stringify(treeOnly)).toContain('Use only the current screen_tree')
  })

  it('preserves all user messages in order when long task history is trimmed', () => {
    const conversation = [
      { id: 'task', role: 'user' as const, content: 'Compare hotels' },
      ...Array.from({ length: 18 }, (_, index) => ({
        id: `observation-${index}`,
        role: 'observation' as const,
        content: `Opened result page ${index}`,
      })),
      { id: 'free-cancel', role: 'user' as const, content: 'Only include free cancellation' },
      ...Array.from({ length: 18 }, (_, index) => ({
        id: `later-observation-${index}`,
        role: 'observation' as const,
        content: `Read hotel details ${index}`,
      })),
      { id: 'location', role: 'user' as const, content: 'Prefer the city centre' },
    ]
    const payload = buildChatCompletionPayload({
      model: 'agent-model',
      task: 'Compare hotels',
      conversation,
      screenshotDataUrl: 'data:image/png;base64,current',
      screen: { width: 400, height: 800 },
      promptContext: 'Current task instructions',
    })
    const serialized = JSON.stringify(payload.messages)

    expect(serialized).toContain('Compare hotels')
    expect(serialized).toContain('Only include free cancellation')
    expect(serialized).toContain('Prefer the city centre')
    expect(serialized.indexOf('Only include free cancellation')).toBeLessThan(
      serialized.indexOf('Prefer the city centre'),
    )
    expect(serialized).not.toContain('Opened result page 0')
  })
})
