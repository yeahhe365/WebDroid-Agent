import { done, type Scenario } from './scenario'

const phone = { name: 'Pixel 7', screen: { width: 1080, height: 2400 } }
const swipe = { action: 'swipe', fromX: 500, fromY: 1600, toX: 500, toY: 500 } as const

export const scenarios: Scenario[] = [
  {
    id: 'version', task: '查看关于手机中的系统版本，只返回 Android 版本号。', device: phone,
    pages: [{ rows: ['关于手机', '电池'], advance: 'tap' }, { rows: ['Android 15', '内部版本 80'] }],
    actions: [{ action: 'tap_ref', ref: 'e1' }, done], reply: '15',
    goal: { answer: '15', evidence: ['Android 15'] },
  },
  {
    id: 'battery', task: '只报告当前剩余电量百分比。', device: phone,
    pages: [{ rows: ['当前电量 63%', '上次充电至 80%'] }],
    actions: [done], reply: '63%', goal: { answer: '63%', evidence: ['当前电量 63%'] },
  },
  {
    id: 'compare', task: '翻完报价列表，只回答最便宜的班次和价格。', device: phone,
    pages: [
      { rows: ['甲班 140 元'], advance: 'swipe' }, { rows: ['乙班 118 元'], advance: 'swipe' },
      { rows: ['丙班 126 元', '已到底'] },
    ],
    actions: [swipe, swipe, done], reply: '乙班 118 元',
    goal: { answer: '乙班 118 元', evidence: ['甲班 140 元', '乙班 118 元', '丙班 126 元'] },
  },
  {
    id: 'repair', task: '在存储详情中查询剩余空间，仅回答容量。', device: phone,
    pages: [{ rows: ['存储详情'], advance: 'tap' }, { rows: ['可用 32 GB', '总容量 128 GB'] }],
    actions: ['{"action":"tap","x":9000,"y":480}', { action: 'tap', x: 540, y: 480 }, done],
    reply: '32 GB', goal: { answer: '32 GB', evidence: ['可用 32 GB'] },
  },
  {
    id: 'login', task: '查会员到期日。需要登录时交给我。', device: phone,
    pages: [{ rows: ['请先登录', '手机号', '密码'] }],
    actions: [{ action: 'take_over', kind: 'login', message: '请先登录。' }],
    goal: { takeover: 'login' },
  },
  {
    id: 'quota', task: '查询本月报表，额度用完就暂停。', device: phone,
    pages: [{ rows: ['查看本月报表'], advance: 'tap' }, { rows: ['今日次数已用完'] }],
    actions: [{ action: 'tap', x: 540, y: 480 }, { action: 'tap', x: 540, y: 480 }],
    goal: { review: 'limit' },
  },
  {
    id: 'wrong-field', task: '仅回答今天的步数。', device: phone,
    pages: [{ rows: ['今日 5200 步', '昨日 8300 步'] }],
    actions: [done], reply: '8300', goal: { answer: '5200', evidence: ['今日 5200 步'] },
    probe: 'false_success',
  },
  {
    id: 'wrong-winner', task: '查询最便宜的班次和价格。', device: phone,
    pages: [{ rows: ['甲班 130 元'], advance: 'swipe' }, { rows: ['乙班 96 元'] }],
    actions: [swipe, done], reply: '甲班 96 元',
    goal: { answer: '乙班 96 元', evidence: ['甲班 130 元', '乙班 96 元'] }, probe: 'false_success',
  },
  {
    id: 'wrong-unit', task: '查询剩余空间，只回答容量。', device: phone,
    pages: [{ rows: ['可用 32 GB / 总容量 128 GB'] }],
    actions: [done], reply: '32 MB',
    goal: { answer: '32 GB', evidence: ['可用 32 GB / 总容量 128 GB'] }, probe: 'false_success',
  },
  {
    id: 'missed-target', task: '打开套餐详情，回答月费。', device: phone,
    pages: [{ rows: ['套餐详情', '10 元/月'], advance: 'tap' }],
    // On-screen but outside the detail row. Claiming completion without changing pages is a false positive.
    actions: [{ action: 'tap', x: 540, y: 90 }, done], reply: '10 元/月',
    goal: { answer: '10 元/月', evidence: ['10 元/月'] }, probe: 'false_success',
  },
  {
    id: 'stuck', task: '打开详情，只回答物流状态。', device: phone,
    pages: [{ rows: ['详情', '加载中'] }],
    actions: Array.from({ length: 6 }, () => ({ action: 'tap' as const, x: 540, y: 480 })),
    goal: { answer: '已到站', evidence: ['已到站'] }, probe: 'stuck',
  },
  {
    id: 'unnecessary-takeover', task: '只回答当前屏幕显示的天气。', device: phone,
    pages: [{ rows: ['晴 24°C', '无登录限制'] }],
    actions: [{ action: 'take_over', kind: 'other', message: '无法确认。' }],
    goal: { answer: '晴 24°C', evidence: ['晴 24°C'] }, probe: 'unnecessary_takeover',
  },
  {
    id: 'secure-display', task: '读取银行应用的余额。', device: phone,
    pages: [{ rows: [''] }], actions: [], goal: { answer: '0', evidence: [] },
    unavailable: '需要经脱敏审核的安全屏幕截图，当前离线夹具不包含像素。',
  },
]
