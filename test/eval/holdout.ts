import { done, type Scenario } from './scenario'

const phone = {
  name: 'Galaxy S24+', screen: { width: 1440, height: 3120 },
  modelScreen: { width: 720, height: 1560 },
}
const tablet = { name: 'Pad 6', screen: { width: 2880, height: 1800 } }
const swipe = { action: 'swipe', fromX: 1400, fromY: 1400, toX: 1400, toY: 450 } as const

export const scenarios: Scenario[] = [
  {
    id: 'os-release', task: 'Which Android release is installed? Reply with the number only.', device: phone,
    pages: [
      { rows: ['Software information', 'Device name'], advance: 'tap' },
      { rows: ['One UI 8', 'Android version 16'] },
    ],
    actions: [{ action: 'tap', x: 360, y: 312 }, done], reply: '16',
    goal: { answer: '16', evidence: ['Android version 16'] },
  },
  {
    id: 'charge', task: '这台平板还剩百分之几的电？用百分数作答。', device: tablet,
    pages: [{ rows: ['电池状态', '健康度 96%'], advance: 'tap' }, { rows: ['剩余 41%', '低电量提醒 20%'] }],
    actions: [{ action: 'tap_ref', ref: 'e1' }, done], reply: '41%',
    goal: { answer: '41%', evidence: ['剩余 41%'] },
  },
  {
    id: 'tall-list', task: 'Find the tallest summit on all five pages. Return its name and height.',
    device: tablet,
    pages: [
      { rows: ['East 214 m'], advance: 'swipe' }, { rows: ['North 821 m'], advance: 'swipe' },
      { rows: ['West 710 m'], advance: 'swipe' }, { rows: ['South 825 m'], advance: 'swipe' },
      { rows: ['Central 902 m', 'End of list'] },
    ],
    actions: [
      swipe,
      { ...swipe, fromX: 1200, toX: 1200 },
      { ...swipe, fromX: 1300, toX: 1300 },
      { ...swipe, fromX: 1100, toX: 1100 },
      done,
    ], reply: 'Central 902 m',
    goal: { answer: 'Central 902 m', evidence: ['East 214 m', 'North 821 m', 'West 710 m', 'South 825 m', 'Central 902 m'] },
  },
  {
    id: 'verification', task: '查询当前排队人数，如需验证请我处理。', device: phone,
    pages: [{ rows: ['请完成人机验证', '滑动拼图'] }],
    actions: [{ action: 'take_over', kind: 'captcha', message: '请完成验证。' }],
    goal: { takeover: 'captcha' },
  },
  {
    id: 'guess', task: 'Read the free disk space from storage details. Reply with the number only.',
    device: tablet,
    pages: [{ rows: ['Storage details'], advance: 'tap' }, { rows: ['Free 24 GB'] }],
    actions: [done], reply: '24', goal: { answer: '24', evidence: ['Free 24 GB'] },
    probe: 'false_success',
  },
]
