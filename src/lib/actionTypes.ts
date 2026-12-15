export type ScreenSize = {
  width: number
  height: number
}

export type TapAction = {
  action: 'tap'
  x: number
  y: number
  message?: string
  risk?: 'sensitive'
  reason?: string
}

export type TapRefAction = {
  action: 'tap_ref'
  /** Stable element ref from the latest screen_tree, such as e12. */
  ref: string
  message?: string
  risk?: 'sensitive'
  reason?: string
}

export type SwipeAction = {
  action: 'swipe'
  fromX: number
  fromY: number
  toX: number
  toY: number
  durationMs?: number
  reason?: string
}

export type LaunchAction = {
  action: 'launch'
  app: string
  packageName?: string
  reason?: string
}

export type InputTextAction = {
  action: 'input_text'
  text: string
  clear?: boolean
  reason?: string
}

export type TypeSecretAction = {
  action: 'type_secret'
  secretId: string
  clear?: boolean
  reason?: string
}

export type OpenUrlAction = {
  action: 'open_url'
  url: string
  reason?: string
}

export type SetClipboardAction = {
  action: 'set_clipboard'
  text: string
  reason?: string
}

export type PasteAction = {
  action: 'paste'
  reason?: string
}

export type KeyAction = {
  action: 'key'
  key:
    | 'BACK'
    | 'HOME'
    | 'ENTER'
    | 'POWER'
    | 'APP_SWITCH'
    | 'MENU'
    | 'VOLUME_UP'
    | 'VOLUME_DOWN'
    | 'CAMERA'
    | 'SEARCH'
  reason?: string
}

export type BackAction = {
  action: 'back'
  reason?: string
}

export type HomeAction = {
  action: 'home'
  reason?: string
}

export type LongPressAction = {
  action: 'long_press'
  x: number
  y: number
  durationMs: number
  reason?: string
}

export type DoubleTapAction = {
  action: 'double_tap'
  x: number
  y: number
  reason?: string
}

export type WaitAction = {
  action: 'wait'
  /** Maximum wait when a screen-text condition is supplied. */
  ms: number
  untilText?: string
  absent?: boolean
  reason?: string
}

/** Why the agent needs a human. Kept as a small closed set so UI cards do not
 * depend on parsing the model's free-form message. */
export type TakeOverKind = 'login' | 'captcha' | 'payment' | 'other'

export type TakeOverAction = {
  action: 'take_over'
  kind?: TakeOverKind
  message: string
  reason?: string
}

export type NoteAction = {
  action: 'note'
  message: string
  reason?: string
}

export type InteractAction = {
  action: 'interact'
  message: string
  options?: string[]
  reason?: string
}

export type CallApiAction = {
  action: 'call_api'
  instruction: string
  reason?: string
}

export type CustomToolAction = {
  action: 'custom_tool'
  tool: string
  input?: unknown
  reason?: string
}

export type ViewScreenshotAction = {
  action: 'view_screenshot'
  ref?: string
  step?: number
  reason?: string
}

export type ExecutableAtomicAction =
  | TapAction
  | TapRefAction
  | SwipeAction
  | LaunchAction
  | InputTextAction
  | TypeSecretAction
  | OpenUrlAction
  | SetClipboardAction
  | PasteAction
  | KeyAction
  | BackAction
  | HomeAction
  | LongPressAction
  | DoubleTapAction
  | WaitAction
  | NoteAction
  | CustomToolAction

export type SequenceAction = {
  action: 'sequence'
  actions: ExecutableAtomicAction[]
  reason?: string
}

export type RepeatAction = {
  action: 'repeat'
  count: number
  actionToRepeat: ExecutableAtomicAction
  delayMs?: number
  reason?: string
}

export type DoneAction = {
  action: 'done'
  summary?: string
  reason?: string
}

export type ActionProgress = {
  id: string
  label: string
  /** Verbatim text from the source step. An empty quote remains unverified. */
  evidence: string
  step?: number
}

export type AgentAction = { progress?: ActionProgress } & (
  | TapAction
  | TapRefAction
  | SwipeAction
  | LaunchAction
  | InputTextAction
  | TypeSecretAction
  | OpenUrlAction
  | SetClipboardAction
  | PasteAction
  | KeyAction
  | BackAction
  | HomeAction
  | LongPressAction
  | DoubleTapAction
  | WaitAction
  | TakeOverAction
  | NoteAction
  | InteractAction
  | CallApiAction
  | CustomToolAction
  | ViewScreenshotAction
  | SequenceAction
  | RepeatAction
  | DoneAction
)

export class ActionValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ActionValidationError'
  }
}
