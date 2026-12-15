import { describe, expect, it } from 'vitest'
import { EvidenceLedger, type EvidenceEntry } from './evidenceLedger'

describe('EvidenceLedger', () => {
  it('numbers entries in read order and reports emptiness', () => {
    const ledger = new EvidenceLedger()
    expect(ledger.isEmpty).toBe(true)

    const first = ledger.add({ kind: 'screen', text: '设置 已打开', step: 1 })
    const second = ledger.add({ kind: 'tool_result', text: '查询结果 空', step: 2, app: '设置' })

    expect(first).toEqual({ id: 1, kind: 'screen', text: '设置 已打开', step: 1 })
    expect(second).toEqual({ id: 2, kind: 'tool_result', text: '查询结果 空', app: '设置', step: 2 })
    expect(ledger.isEmpty).toBe(false)
    expect(ledger.entries.map((entry) => entry.id)).toEqual([1, 2])
  })

  it('drops an entry that is blank after normalisation', () => {
    const ledger = new EvidenceLedger()

    expect(ledger.add({ kind: 'screen', text: '   \n\t\n', step: 1 })).toBeNull()
    expect(ledger.add({ kind: 'screen', text: '\u200B\u200B', step: 1 })).toBeNull()
    expect(ledger.add({ kind: 'screen', text: '  有内容  ', step: 1 })?.text).toBe('有内容')
    expect(ledger.entries).toHaveLength(1)
  })

  it('replaces the same text instead of recording it twice', () => {
    const ledger = new EvidenceLedger()

    const first = ledger.add({ kind: 'screen', text: '设置 已打开', step: 1 })
    const second = ledger.add({ kind: 'screen', text: '设置  已打开 ', step: 5, app: '设置' })

    expect(ledger.entries).toHaveLength(1)
    expect(second?.id).toBeGreaterThan(first?.id ?? 0)
    expect(ledger.entries[0]).toMatchObject({ id: second?.id, step: 5, app: '设置' })
  })

  it('keeps the newest id when the same text comes back', () => {
    const ledger = new EvidenceLedger()
    ledger.add({ kind: 'screen', text: '搜索框 耳机', step: 1 })
    ledger.add({ kind: 'screen', text: '结果列表', step: 2 })
    const replaced = ledger.add({ kind: 'screen', text: '搜索框 耳机', step: 3 })

    expect(ledger.entries.map((entry) => entry.text)).toEqual(['结果列表', '搜索框 耳机'])
    expect(ledger.entries.at(-1)?.id).toBe(replaced?.id)
    expect(ledger.entries.at(-1)?.step).toBe(3)
  })

  it('drops the oldest entries once the character cap is exceeded', () => {
    const ledger = new EvidenceLedger({ capChars: 20 })

    ledger.add({ kind: 'screen', text: '0123456789', step: 1 })
    ledger.add({ kind: 'screen', text: 'abcdefghij', step: 2 })
    ledger.add({ kind: 'screen', text: 'ABCDEFGHIJ', step: 3 })

    expect(ledger.entries.map((entry) => entry.text)).toEqual(['abcdefghij', 'ABCDEFGHIJ'])
  })

  it('clips each kind to its own budget', () => {
    const ledger = new EvidenceLedger()

    const screen = ledger.add({ kind: 'screen', text: 'y'.repeat(7_000), step: 1 })
    const toolResult = ledger.add({
      kind: 'tool_result',
      text: `start${'x'.repeat(9_990)}end`,
      step: 2,
    })

    expect(screen?.text.length).toBe(6_000)
    expect(screen?.text.endsWith('[truncated]')).toBe(true)
    expect(toolResult?.text.length).toBeLessThanOrEqual(4_000)
    expect(toolResult?.text.startsWith('start')).toBe(true)
    expect(toolResult?.text.endsWith('end')).toBe(true)
  })

  it('selects the entry sharing a value with the answer plus the recent reads', () => {
    const ledger = new EvidenceLedger()
    ledger.add({ kind: 'screen', text: '订单 1,234 已发货', step: 1 })
    ledger.add({ kind: 'screen', text: '推荐商品 耳机', step: 2 })
    ledger.add({ kind: 'tool_result', text: '物流查询 无结果', step: 3 })
    ledger.add({ kind: 'user', text: '帮我看看物流', step: 4 })

    const selected = ledger.selectForAnswer('订单 1,234 什么时候到？')

    expect(selected.map((entry) => entry.step)).toEqual([1, 3, 4])
    expect(selected[0].text).toContain('1,234')
  })

  it('honours the limit without losing the supporting entry', () => {
    const ledger = new EvidenceLedger()
    for (let step = 1; step <= 6; step += 1) {
      const text = step === 2 ? '订单 9,876 已签收' : `第 ${step} 步 页面 ${step}`
      ledger.add({ kind: 'screen', text, step })
    }

    const selected = ledger.selectForAnswer('订单 9,876 到哪了', { limit: 2 })

    expect(selected).toHaveLength(2)
    expect(selected[0].text).toContain('9,876')
    expect(selected[1].step).toBe(6)
  })

  it('never exposes the internal entry list', () => {
    const ledger = new EvidenceLedger()
    ledger.add({ kind: 'screen', text: '设置 已打开', step: 1 })

    const entries = ledger.entries as EvidenceEntry[]
    entries.pop()
    entries.push({ id: 99, kind: 'user', text: '伪造', step: 9 })

    expect(ledger.entries).toHaveLength(1)
    expect(ledger.entries[0].id).toBe(1)
  })

  it('returns a copy from add, so callers cannot rewrite history', () => {
    const ledger = new EvidenceLedger()
    const entry = ledger.add({ kind: 'screen', text: '设置 已打开', step: 1 })

    if (entry) {
      entry.text = '改过的文字'
    }

    expect(ledger.entries[0].text).toBe('设置 已打开')
  })

  it('records only readable screen and foreground-app facts from a model step', () => {
    const ledger = new EvidenceLedger()
    ledger.observe({
      index: 4,
      currentApp: '购物应用',
      screenTree: { nodes: [
        { index: 0, text: '耳机', className: 'android.widget.EditText', focused: true, bounds: { left: 0, top: 0, right: 300, bottom: 40 } },
        { index: 1, text: '耳机 黑色款 599 元', className: 'android.widget.TextView' },
        { index: 2, text: '耳机 白色款 699 元', className: 'android.widget.TextView' },
        { index: 3, text: '密码', className: 'android.widget.EditText', password: true },
      { index: 4, text: '123456', className: 'android.widget.TextView' },
        { index: 5, text: 'sk-1234567890123456789012', className: 'android.widget.TextView' },
        { index: 6, text: '6214 8301 2345 6789', className: 'android.widget.TextView' },
      ] },
    })

    expect(ledger.entries).toEqual([
      { id: 1, kind: 'app', text: '购物应用', app: '购物应用', step: 4 },
      { id: 2, kind: 'screen', text: '耳机 黑色款 599 元\n耳机 白色款 699 元', app: '购物应用', step: 4 },
    ])
  })

  it('does not treat tool results or an edit-field echo as independent observations', () => {
    const ledger = new EvidenceLedger()
    ledger.add({ kind: 'tool_result', text: '价格 98765 元', step: 1 })
    ledger.observe({ index: 2, currentApp: '商店', screenTree: { nodes: [
      { index: 0, text: '关键词 98765', className: 'android.widget.EditText', focused: true },
      { index: 1, text: '关键词 98765', className: 'android.widget.TextView' },
      { index: 2, text: '键盘 价格 98765 元', className: 'android.widget.TextView', packageName: 'com.android.inputmethod.latin' },
      { index: 3, text: '键盘 价格 98765 元', className: 'android.widget.TextView', packageName: 'com.android.inputmethod.latin' },
    ] } })

    expect(ledger.verifyProgress('98765 元')).toBeUndefined()
    expect(ledger.snapshot().map(({ text }) => text)).toEqual(['商店'])
  })

  it('snapshots and restores bounded, safe read evidence only', () => {
    const ledger = new EvidenceLedger()
    ledger.observe({ index: 3, currentApp: 'Chrome', screenTree: { nodes: [
      { index: 0, text: '订单号 A123', className: 'android.widget.TextView' },
      { index: 1, text: '总价 899 元', className: 'android.widget.TextView' },
    ] } })
    ledger.add({ kind: 'tool_result', text: '模型写下 总价 899 元', step: 3 })
    const saved = ledger.snapshot()
    const restored = new EvidenceLedger()
    restored.restore(saved)
    restored.restore([{ id: 9, kind: 'tool_result', text: '误导价 98765 元', step: 9 }])

    expect(saved).toHaveLength(2)
    expect(restored.entries.map((entry) => entry.kind)).toEqual(['app', 'screen'])
    expect(restored.verifyProgress('总价 899 元')).toMatchObject({ step: 3, app: 'Chrome', kind: 'screen' })
    expect(restored.verifyProgress('999 元')).toBeUndefined()
  })

  it('requires progress quotes to come from one matching line and the optional step', () => {
    const ledger = new EvidenceLedger()
    ledger.add({ kind: 'screen', text: '单价 599 元\n数量 8 件', app: '商店', step: 1 })

    expect(ledger.verifyProgress('599 元')).toEqual({ step: 1, kind: 'screen', app: '商店' })
    expect(ledger.verifyProgress('599 元', 2)).toBeUndefined()
    expect(ledger.verifyProgress('59 元')).toBeUndefined()
    expect(ledger.verifyProgress('单价 599 元\n数量 8 件')).toBeUndefined()
  })
})
