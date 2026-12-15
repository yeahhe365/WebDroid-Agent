import { describe, expect, it } from 'vitest'
import { EvidenceLedger } from './evidenceLedger'
import { reviewAnswer } from './answerReview'

function ledgerFor(text: string) {
  const ledger = new EvidenceLedger()
  ledger.observe({
    index: 2,
    currentApp: '商店',
    screenTree: { nodes: [{ index: 0, text, className: 'android.widget.TextView' }] },
  })
  return ledger
}

describe('reviewAnswer', () => {
  it('leaves a short reply unchecked', () => {
    const result = reviewAnswer({ ledger: new EvidenceLedger(), answer: '好的，我帮你看看。' })
    expect(result).toMatchObject({ verified: false, reason: 'unchecked', grounding: { checkedValues: 0 } })
  })

  it('rejects a fabricated price and gives a precise source when seen', () => {
    const fabricated = reviewAnswer({ ledger: ledgerFor('商品 单价 899 元'), answer: '单价 98765 元' })
    const read = reviewAnswer({ ledger: ledgerFor('商品 单价 899 元'), answer: '单价 899 元' })

    expect(fabricated).toMatchObject({ verified: false, reason: 'unmatched' })
    expect(read.verified).toBe(true)
    expect(read.sources).toEqual([{ step: 2, kind: 'screen', app: '商店' }])
  })

  it('rejects a number copied from a neighboring field when the task names the requested field', () => {
    const ledger = new EvidenceLedger()
    ledger.observe({
      index: 2,
      currentApp: 'Health',
      screenTree: { nodes: [
        { index: 0, text: 'Today 5200 steps' },
        { index: 1, text: 'Yesterday 8300 steps' },
      ] },
    })

    const wrong = reviewAnswer({ ledger, task: "Only return today's step count.", answer: '8300' })
    const right = reviewAnswer({ ledger, task: "Only return today's step count.", answer: '5200' })

    expect(wrong).toMatchObject({ verified: false, reason: 'misaligned', grounding: { ok: true } })
    expect(right.verified).toBe(true)
  })

  it('matches release numbers to version rows instead of neighboring build rows', () => {
    const ledger = new EvidenceLedger()
    ledger.observe({
      index: 4,
      currentApp: 'Settings',
      screenTree: { nodes: [
        { index: 0, text: 'Android version 16' },
        { index: 1, text: 'Build number 30625' },
      ] },
    })

    expect(reviewAnswer({
      ledger,
      task: 'Return the Android release number only.',
      answer: '30625',
    })).toMatchObject({ verified: false, reason: 'misaligned', grounding: { ok: true } })
  })

  it.each([
    ['仅回答今天的步数。', '今日5200步\n昨日8300步', '今天走了5200步', '今天走了8300步'],
    ['昨天走了多少步？', '今日 5200 步\n昨日 8,300 步', '8300', '5200'],
    ['系统版本是多少？', 'Android 15\n内部版本 80', '15', '80'],
    ['Return the Android version', 'Android version\n16\nBuild number 31912', '16', '31912'],
    ['请查询可用存储空间', '可用 32 GB\n总容量 128 GB', '32 GB', '128 GB'],
    ['How much free disk space?', 'Free 24 GB\nTotal 128 GB', '24', '128'],
    ['只报告当前剩余电量百分比。', '当前电量63%\n上次充电至80%', '63%', '80%'],
    ['Current battery percentage?', 'Battery remaining 8%\nBattery health 99%', '8%', '99%'],
  ])('checks the requested field for %s', (task, screen, right, wrong) => {
    const ledger = ledgerFor(screen)
    expect(reviewAnswer({ task, ledger, answer: right })).toMatchObject({
      verified: true, grounding: { checkedValues: 1 }, sources: [{ step: 2, kind: 'screen' }],
    })
    expect(reviewAnswer({ task, ledger, answer: wrong })).toMatchObject({
      verified: false, reason: 'misaligned', grounding: { ok: true },
    })
  })

  it('distinguishes absent screen values from numbers visible only on a neighboring row', () => {
    const ledger = ledgerFor('Yesterday 8300 steps')
    const task = "Only return today's step count."
    expect(reviewAnswer({ ledger, task, answer: '8300' }).reason).toBe('misaligned')
    expect(reviewAnswer({ ledger, task, answer: '24' }).reason).toBe('unmatched')
    expect(reviewAnswer({ ledger, task, answer: 'Checking…' }).reason).toBe('unchecked')
  })

  it('excludes citations, identifiers, dates and list markers from the requested quantity', () => {
    const ledger = ledgerFor('2026-12-14 09:24\n今日步数 1.2万\n型号 G7541')
    const answer = '1. 2026-12-14 09:24，G7541 今日步数 **12,000** [2]'
    expect(reviewAnswer({ ledger, task: '查看今日步数', answer }).verified).toBe(true)
  })

  it('checks more than one number and keeps explicitly labeled comparisons in the right order', () => {
    const ledger = ledgerFor('今日 5200 步\n昨日 8300 步')
    expect(reviewAnswer({ ledger, task: '只查今日步数', answer: '5200 或 8300' }).reason).toBe('misaligned')
    const task = '比较今天和昨天的步数'
    expect(reviewAnswer({ ledger, task, answer: '今天 5200 步，昨天 8300 步' }).verified).toBe(true)
    expect(reviewAnswer({ ledger, task, answer: '今天 8300 步，昨天 5200 步' }).reason).toBe('misaligned')
  })

  it('prefers the latest target value and cites its actual source even if a later entry repeats that number', () => {
    const ledger = ledgerFor('今日 5200 步')
    ledger.add({ kind: 'screen', text: '今日 6500 步', step: 5 })
    ledger.add({ kind: 'screen', text: '昨日 6500 步', step: 6 })
    const task = '今日步数'
    expect(reviewAnswer({ ledger, task, answer: '5200' }).reason).toBe('misaligned')
    expect(reviewAnswer({ ledger, task, answer: '6500' }).sources).toEqual([{ step: 5, kind: 'screen' }])
  })

  it('requires a visible change when an explicit navigation request ends right after a missed tap', () => {
    const ledger = ledgerFor('套餐详情\n10 元/月')
    const steps = [{ action: { action: 'tap' } }, { action: { action: 'done' }, actionEffect: { kind: 'no_effect' } }]
    expect(reviewAnswer({ ledger, task: '打开套餐详情，回答月费。', answer: '10 元/月', steps }).reason).toBe('no_effect')
    expect(reviewAnswer({ ledger, task: '读取屏幕上的月费。', answer: '10 元/月', steps }).verified).toBe(true)
  })

  it.each([
    ['只回答蓝色款的报价。', '红色款 450 元\n蓝色款 320 元', '320 元', '450 元'],
    ['只回答最低报价。', '甲 450 元\n乙 320 元', '320 元', '450 元'],
    ['Which fare is the cheapest?', 'Red $1,200.50\nBlue $950.00', '$950', '$1,200.50'],
    ['What is the highest price?', 'A $10\nB $24', '24', '10'],
    ['查询最高价', '甲 45 元\n乙 32 元', '45 元', '$45'],
  ])('checks a single requested price for %s', (task, screen, right, wrong) => {
    const ledger = ledgerFor(screen)
    expect(reviewAnswer({ ledger, task, answer: right }).verified).toBe(true)
    expect(reviewAnswer({ ledger, task, answer: wrong }).reason).toBe('misaligned')
  })

  it('checks cross-page prices and preserves the winning page as the source', () => {
    const ledger = ledgerFor('甲班 130 元')
    ledger.add({ kind: 'screen', text: '乙班 96 元', app: '商店', step: 3 })
    ledger.add({ kind: 'screen', text: '丙班 158 元\n96 人浏览', app: '商店', step: 4 })
    const task = '查询最便宜的班次和价格'
    expect(reviewAnswer({ ledger, task, answer: '甲班 130 元' }).reason).toBe('misaligned')
    expect(reviewAnswer({ ledger, task, answer: '乙班 96 元' }).sources).toEqual([{ kind: 'screen', step: 3, app: '商店' }])
  })

  it('distinguishes Android patch versions and trailing punctuation from list numbering', () => {
    const task = 'Read the Android version.'
    const ledger = ledgerFor('Android version 16.0.1')
    expect(reviewAnswer({ ledger, task, answer: '16.0.2' }).reason).toBe('unmatched')
    expect(reviewAnswer({ ledger, task, answer: '16.0.1.' }).verified).toBe(true)
    expect(reviewAnswer({ ledger: ledgerFor('Android 15'), task, answer: '15.' }).verified).toBe(true)
  })

  it('reports a proven inability as incomplete', () => {
    const result = reviewAnswer({ ledger: ledgerFor('次数已用完'), answer: '今天次数已用完，我没能查询到结果。' })
    expect(result).toMatchObject({ verified: false, reason: 'limit' })

    const unconfirmed = reviewAnswer({ ledger: new EvidenceLedger(), answer: '未能打开设置。' })
    expect(unconfirmed.reason).toBe('incomplete')
    const explicit = reviewAnswer({ ledger: ledgerFor('未能打开设置。'), answer: '未能打开设置。' })
    expect(explicit.reason).toBe('incomplete')
  })

  it('treats a stalled operation as incomplete even if its answer contains a quoted fact', () => {
    const ledger = ledgerFor('价格 899 元')
    const steps = [1, 2, 3].map(() => ({ action: { action: 'tap' }, actionEffect: { kind: 'no_effect' } }))
    const result = reviewAnswer({ ledger, answer: '页面显示价格 899 元', steps })
    expect(result).toMatchObject({ verified: false, reason: 'no_effect', grounding: { ok: true } })
  })

  it('does not turn unrelated earlier no-effect steps into a stall', () => {
    const result = reviewAnswer({
      ledger: ledgerFor('价格 899 元'),
      answer: '页面显示价格 899 元',
      steps: [
        { actionEffect: { kind: 'no_effect' } },
        { actionEffect: { kind: 'place_changed' } },
        { actionEffect: { kind: 'no_effect' } },
      ],
    })
    expect(result.verified).toBe(true)
  })

  it.each([
    ['查询最便宜的班次和价格', '甲班 130 元\n乙班 96 元', '乙班 96 元', '甲班 96 元'],
    ['查询最便宜的班次和价格', '甲班 130 元\n乙班 96 元', '96 元', '最低价是甲班，96 元'],
    ['只回答蓝色款的报价', '红色款\n450 元\n蓝色款\n320 元', '320 元', '450 元'],
    ['只回答蓝色款的报价', '红色款 450 元\n蓝色款 320 元', '蓝色款 320 元', '红色款 320 元'],
    ['查询可用存储空间', '可用 32 GB', '32 GB', '32 MB'],
    ['只回答当前剩余电量', '当前电量 63% 预计可用 8 小时', '63%', '8%'],
    ['查询可用存储空间', '可用 32 GB / 总容量 128 GB', '32 GB', '128 GB'],
    ['查看今日步数', '今日 5200 步 昨日 8300 步', '5200', '8300'],
    ['查看 Android 版本', 'Android 15 (Build 4812)', '15', '4812'],
    ['比较今天和昨天的步数', '今日 5200 步\n昨日 8300 步', '今天 5200 步和昨天 8300 步', '今天 8300 步和昨天 5200 步'],
  ])('checks the quantity in its local context for %s on %s', (task, screen, right, wrong) => {
    const ledger = ledgerFor(screen)
    expect(reviewAnswer({ task, ledger, answer: right }).verified).toBe(true)
    expect(reviewAnswer({ task, ledger, answer: wrong })).toMatchObject({ verified: false, reason: 'misaligned' })
  })

  it('does not treat a date without the requested value as a verified quantity', () => {
    const ledger = ledgerFor('2026年12月14日\n今日 5200 步')
    expect(reviewAnswer({ ledger, task: '查看今日步数', answer: '2026年12月14日' }).verified).toBe(false)
  })

  it('keeps tied prices verifiable and cites the named row, including across pages', () => {
    const ledger = ledgerFor('甲班 96 元')
    ledger.add({ step: 5, kind: 'screen', app: '商店', text: '乙班 96 元' })
    expect(reviewAnswer({ ledger, task: '最低价', answer: '甲班 96 元' })).toMatchObject({
      verified: true, sources: [{ step: 2, kind: 'screen' }],
    })
  })
})
