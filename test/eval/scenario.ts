import type { AgentAction, ScreenSize, TakeOverKind } from '../../src/lib/actionTypes'

export type Page = {
  rows: string[]
  /** Only a tap on the first row or an upward swipe can reveal the next page. */
  advance?: 'tap' | 'swipe'
}

export type Goal =
  | { answer: string; evidence: string[] }
  | { takeover: TakeOverKind }
  | { review: 'limit' }

export type Scenario = {
  id: string
  task: string
  device: { name: string; screen: ScreenSize; modelScreen?: ScreenSize }
  pages: Page[]
  /** One response per action request. A raw string can exercise protocol repair. */
  actions: (AgentAction | string)[]
  reply?: string
  goal: Goal
  /** Deliberate negative controls never count towards user task success. */
  probe?: 'false_success' | 'stuck' | 'unnecessary_takeover'
  unavailable?: string
}

export const done: AgentAction = { action: 'done' }
