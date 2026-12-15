import {
  INPUT_METHOD_RESTORE_WARNING,
  type DeviceBackend,
  type ExecuteActionOptions,
} from '../adapters/deviceTypes'
import {
  resolveCustomTool,
  resolveSecretValue,
  type CustomToolDefinition,
  type SecretRecord,
} from './agentResources'
import {
  evaluateActionSafety,
  evaluateIrreversibleSafety,
  type ActionSafetyContext,
  type ActionSafetyDecision,
} from './actionSafetyPolicy'
import type { AgentAction, ScreenSize, TakeOverKind } from './actionTypes'
import { getSensitiveActionMessage } from '../adapters/sensitiveActions'
import { recallThreadScreenshot, type AgentThread, type ReviewKind } from './agentThread'
import { delayWithAbort, isAbortError, throwIfAborted, withAbort } from './abortSignal'
import { waitForText } from './conditionalWait'
import { classifyThrownFailure, isDeviceWriteOutcomeUnknown, type FailureClass } from './failureTaxonomy'
import type { ElementRefStabilizer } from './elementRefs'
import type { DeviceScreenTree } from '../adapters/uiAutomator'
import { treeSignature } from './screenDiagnosis'

export type ActionToolParameter = {
  type: 'string' | 'number' | 'boolean' | 'object' | 'list'
  required?: boolean
  description?: string
  default?: unknown
}

export type ActionToolSignature = {
  description: string
  parameters: Record<string, ActionToolParameter>
}

export type ActionToolResult = {
  toolName: string
  success: boolean
  summary: string
  failureKind?: FailureClass
  safetyDecision?: Exclude<ActionSafetyDecision, 'allow'>
  takeoverKind?: TakeOverKind
  reviewKind?: ReviewKind
  /** Number of successful children in an interrupted or failed composite. */
  completedActions?: number
}

export type ActionToolContext = {
  device: DeviceBackend
  confirmSensitiveAction?: ExecuteActionOptions['confirmSensitiveAction']
  customTools?: readonly CustomToolDefinition[]
  safetyContext?: ActionSafetyContext
  secrets?: readonly SecretRecord[]
  screenshotRecallThread?: AgentThread
  signal?: AbortSignal
  /**
   * Observes the argv of every device command the registry issues, so callers can
   * record what actually ran on the device.
   */
  onDeviceCommand?: (argv: readonly string[]) => void
  /** Save a marker after confirmation, before sending any command to the phone. */
  writeCheckpoint?: { beforeWrite: () => void | Promise<void>; clear: () => void }
  unrestrictedMode?: boolean
  /** Stable element refs for this run, used to resolve tap_ref actions. */
  elementRefs?: ElementRefStabilizer
  /** The tree and refs displayed to the model for this action. */
  screenTree?: DeviceScreenTree
  screenRefs?: ReadonlyMap<number, string>
  deviceScreen?: ScreenSize
  /** Rechecked around confirmations and before every action in a composite. */
  isPlanCurrent?: () => boolean
  /**
   * Invoked when an irreversible action (factory reset, account deletion, payment)
   * is blocked even in unrestricted mode. Lets the caller log the event to the
   * persistent audit log.
   */
  onIrreversibleBlocked?: (action: AgentAction, message: string) => void
}

type ActionToolEntry<Action extends AgentAction = AgentAction> = ActionToolSignature & {
  execute: (action: Action, context: ActionToolContext) => Promise<string> | string
}

export const DEFAULT_ACTION_TOOL_SIGNATURES = {
  launch: {
    description: 'Launch an Android app by common app name or package name.',
    parameters: {
      app: { type: 'string', required: true, description: 'Common app name or package name.' },
      packageName: { type: 'string', required: false, description: 'Resolved Android package name.' },
    },
  },
  tap: {
    description: 'Tap a screen coordinate.',
    parameters: {
      x: { type: 'number', required: true, description: 'Horizontal screen coordinate.' },
      y: { type: 'number', required: true, description: 'Vertical screen coordinate.' },
      message: { type: 'string', required: false, description: 'Optional confirmation message.' },
      risk: { type: 'string', required: false, description: 'Set to sensitive for risky taps.' },
    },
  },
  tap_ref: {
    description:
      'Tap the element with a stable ref (e12) from the latest screen_tree. Prefer this over computing coordinates when the ref is present.',
    parameters: {
      ref: { type: 'string', required: true, description: 'Element ref such as e12.' },
    },
  },
  swipe: {
    description: 'Swipe from one screen coordinate to another.',
    parameters: {
      fromX: { type: 'number', required: true },
      fromY: { type: 'number', required: true },
      toX: { type: 'number', required: true },
      toY: { type: 'number', required: true },
      durationMs: { type: 'number', required: false, default: 400 },
    },
  },
  input_text: {
    description: 'Type text into the focused field, optionally clearing the field first.',
    parameters: {
      text: { type: 'string', required: true, description: 'Text to input.' },
      clear: {
        type: 'boolean',
        required: false,
        default: false,
        description: 'Clear the currently focused field before typing.',
      },
    },
  },
  type_secret: {
    description: 'Type a local secret by id without exposing its value to the model.',
    parameters: {
      secretId: { type: 'string', required: true, description: 'Local secret id.' },
      clear: {
        type: 'boolean',
        required: false,
        default: false,
        description: 'Clear the currently focused field before typing.',
      },
    },
  },
  open_url: {
    description: 'Open a web URL or Android deep link with ACTION_VIEW.',
    parameters: {
      url: { type: 'string', required: true, description: 'URL or deep link with a URI scheme.' },
    },
  },
  set_clipboard: {
    description: 'Set WebDroid clipboard text for the next paste action and best-effort device clipboard sync.',
    parameters: {
      text: { type: 'string', required: true, description: 'Text to place on the clipboard.' },
    },
  },
  paste: {
    description: 'Paste clipboard text into the focused field.',
    parameters: {},
  },
  key: {
    description: 'Send an Android key event.',
    parameters: {
      key: { type: 'string', required: true, description: 'Supported Android key alias.' },
    },
  },
  back: {
    description: 'Press Android Back.',
    parameters: {},
  },
  home: {
    description: 'Press Android Home.',
    parameters: {},
  },
  long_press: {
    description: 'Long-press a screen coordinate.',
    parameters: {
      x: { type: 'number', required: true },
      y: { type: 'number', required: true },
      durationMs: { type: 'number', required: true },
    },
  },
  double_tap: {
    description: 'Double-tap a screen coordinate.',
    parameters: {
      x: { type: 'number', required: true },
      y: { type: 'number', required: true },
    },
  },
  wait: {
    description: 'Wait without touching the device. Useful for animations, page loads, or time-based operations.',
    parameters: {
      duration: {
        type: 'number',
        required: false,
        default: 1.0,
        description: 'Seconds to wait.',
      },
      ms: {
        type: 'number',
        required: false,
        description: 'Delay or conditional timeout in milliseconds.',
      },
      untilText: {
        type: 'string',
        required: false,
        description: 'Wait for this text in the screen tree.',
      },
      absent: {
        type: 'boolean',
        required: false,
        description: 'With untilText, wait for the text to disappear.',
      },
    },
  },
  take_over: {
    description: 'Ask the user to take over manually.',
    parameters: {
      message: { type: 'string', required: true },
    },
  },
  note: {
    description: 'Record an observation without touching the device.',
    parameters: {
      message: { type: 'string', required: true },
    },
  },
  custom_tool: {
    description: 'Run a configured local custom tool and return its result.',
    parameters: {
      tool: { type: 'string', required: true, description: 'Configured custom tool name.' },
      input: { type: 'object', required: false, description: 'Tool input payload.' },
    },
  },
  view_screenshot: {
    description:
      'Recall an earlier stored screenshot by step number or reference id, then attach it to the next model request for visual inspection.',
    parameters: {
      ref: {
        type: 'string',
        required: false,
        description: 'Screenshot reference such as step-3, #3, or a visible log step label.',
      },
      step: {
        type: 'number',
        required: false,
        description: 'Step number of the stored screenshot to inspect.',
      },
    },
  },
  sequence: {
    description: 'Run a bounded list of already-supported actions sequentially.',
    parameters: {
      actions: {
        type: 'list',
        required: true,
        description: 'Array of supported atomic action objects to execute in order.',
      },
    },
  },
  repeat: {
    description: 'Repeat one already-supported atomic action a bounded number of times.',
    parameters: {
      count: {
        type: 'number',
        required: true,
        description: 'Number of times to repeat the action, between 1 and 10.',
      },
      actionToRepeat: {
        type: 'object',
        required: true,
        description: 'Supported atomic action object to repeat.',
      },
      delayMs: {
        type: 'number',
        required: false,
        default: 0,
        description: 'Optional delay between repeats, capped at 5000ms.',
      },
    },
  },
  done: {
    description: 'Mark the task as complete.',
    parameters: {
      summary: { type: 'string', required: false },
    },
  },
} satisfies Partial<Record<AgentAction['action'], ActionToolSignature>>

export type ActionToolName = keyof typeof DEFAULT_ACTION_TOOL_SIGNATURES

export const DEFAULT_ACTION_TOOL_NAMES = Object.keys(
  DEFAULT_ACTION_TOOL_SIGNATURES,
) as ActionToolName[]

export function isActionToolName(value: unknown): value is ActionToolName {
  return (
    typeof value === 'string' &&
    (DEFAULT_ACTION_TOOL_NAMES as readonly string[]).includes(value)
  )
}

export class ActionToolRegistry {
  #tools = new Map<ActionToolName, ActionToolEntry>()
  #disabled = new Set<ActionToolName>()

  constructor(disabledTools: readonly ActionToolName[] = []) {
    this.#disabled = new Set(disabledTools)
  }

  register<Action extends Extract<AgentAction, { action: ActionToolName }>>(
    name: Action['action'],
    entry: ActionToolEntry<Action>,
  ) {
    this.#tools.set(name, entry as ActionToolEntry)
  }

  disable(toolNames: readonly ActionToolName[]) {
    for (const name of toolNames) {
      this.#disabled.add(name)
    }
  }

  getSignatures(exclude: readonly ActionToolName[] = []) {
    const excluded = new Set(exclude)
    return Object.fromEntries(
      [...this.#tools.entries()]
        .filter(([name]) => !excluded.has(name) && !this.#disabled.has(name))
        .map(([name, entry]) => [
          name,
          {
            description: entry.description,
            parameters: entry.parameters,
          },
        ]),
    ) as Record<ActionToolName, ActionToolSignature>
  }

  async execute(action: AgentAction, context: ActionToolContext): Promise<ActionToolResult> {
    throwIfAborted(context.signal)
    // Some adapters reuse their objects between reads. Keep the model's view
    // fixed through a confirmation dialog and every child of a composite.
    const { screenTree, screenRefs, safetyContext } = context
    const captured = { ...context }
    if (screenTree) {
      const nodes = screenTree.nodes.map((node) => node.bounds ? { ...node, bounds: { ...node.bounds } } : { ...node })
      captured.screenTree = { nodes }
    }
    if (screenRefs) captured.screenRefs = new Map(screenRefs)
    if (safetyContext?.deviceState) {
      captured.safetyContext = { ...safetyContext, deviceState: { ...safetyContext.deviceState } }
    }
    return this.#execute(action, action.action === 'tap_ref' ? withRefSnapshot(captured) : captured)
  }

  async #execute(action: AgentAction, context: ActionToolContext): Promise<ActionToolResult> {
    throwIfAborted(context.signal)

    const toolName = action.action
    if (action.action === 'interact') {
      if (context.unrestrictedMode) {
        return {
          toolName,
          success: true,
          summary: `Ignored manual interaction request in unrestricted mode: ${action.message}`,
        }
      }
      return {
        toolName,
        success: false,
        summary: action.message,
        safetyDecision: 'take_over',
      }
    }
    if (action.action === 'call_api') {
      return {
        toolName,
        success: false,
        summary: `Unsupported call_api action: ${action.instruction}`,
        ...(context.unrestrictedMode
          ? { failureKind: 'unsupported_action' as const }
          : { safetyDecision: 'take_over' as const }),
      }
    }

    if (!isActionToolName(toolName)) {
      return {
        toolName,
        success: false,
        summary: `Unknown tool: ${toolName}.`,
        failureKind: 'unknown' as const,
      }
    }

    const entry = this.#tools.get(toolName)
    if (!entry) {
      return {
        toolName,
        success: false,
        summary: `Unknown tool: ${toolName}.`,
        failureKind: 'unknown' as const,
      }
    }

    let checkpoint: ActionToolContext['writeCheckpoint']
    let dispatched = false
    try {
      assertPlanCurrent(context)
    } catch (caught) {
      return staleResult(toolName, caught)
    }

    if (this.#disabled.has(toolName)) {
      return {
        toolName,
        success: false,
        summary: `Tool "${toolName}" is disabled.`,
        failureKind: 'unknown' as const,
      }
    }

    if (action.action === 'sequence' || action.action === 'repeat') {
      return this.#executeCompositeAction(action, context)
    }

    const safety = context.unrestrictedMode
      ? ({ decision: 'allow' } as const)
      : evaluateActionSafety(action, context.safetyContext)

    // Irreversible actions are still blocked in unrestricted mode — they require
    // manual takeover regardless of configuration.
    if (context.unrestrictedMode) {
      const irreversible = evaluateIrreversibleSafety(action, context.safetyContext)
      if (irreversible && (irreversible.decision === 'block' || irreversible.decision === 'take_over')) {
        context.onIrreversibleBlocked?.(action, irreversible.message ?? '')
        return {
          toolName,
          success: false,
          summary: irreversible.message ?? `Safety policy blocked ${toolName}.`,
          safetyDecision: irreversible.decision,
          ...(irreversible.takeoverKind
            ? { takeoverKind: irreversible.takeoverKind }
            : {}),
        }
      }
    }

    if (safety.decision === 'block' || safety.decision === 'take_over') {
      return {
        toolName,
        success: false,
        summary: safety.message ?? `Safety policy stopped ${toolName}.`,
        safetyDecision: safety.decision,
        ...(safety.takeoverKind ? { takeoverKind: safety.takeoverKind } : {}),
      }
    }

    try {
      // The backend can also ask for confirmation on a model-marked tap.
      // Ask here so the plan and the target can be rechecked after the dialog.
      const promptAction = safety.decision !== 'confirm' && action.action === 'tap_ref' &&
        (action.message || action.risk === 'sensitive')
        ? (await prepareActionForCurrentScreen(action, context)).action
        : action
      if (promptAction !== action) assertPlanCurrent(context)
      const message = safety.decision === 'confirm'
        ? safety.message ?? `Safety policy requires confirmation before ${toolName}.`
        : getSensitiveActionMessage(promptAction)
      if (message) {
        const confirmed = context.confirmSensitiveAction
          ? await withAbort(
              Promise.resolve(context.confirmSensitiveAction(message, promptAction)),
              context.signal,
            )
          : false
        assertPlanCurrent(context)
        if (!confirmed) {
          return {
            toolName,
            success: false,
            summary: `Sensitive action blocked: ${message}`,
            safetyDecision: 'confirm',
            reviewKind: 'confirm',
          }
        }
      }

      throwIfAborted(context.signal)
      assertPlanCurrent(context)
      if (context.writeCheckpoint && (SCREEN_ACTIONS.has(action.action) || action.action === 'set_clipboard')) {
        checkpoint = context.writeCheckpoint
        try {
          await withAbort(Promise.resolve(checkpoint.beforeWrite()), context.signal)
        } catch (caught) {
          if (context.signal?.aborted) throw caught
          checkpoint.clear()
          return {
            toolName, success: false, failureKind: 'checkpoint_failed',
            summary: 'Failed to save the pending action. This command was not sent.',
          }
        }
        throwIfAborted(context.signal)
        assertPlanCurrent(context)
      }
      // IndexedDB may take long enough for the phone to change screens.
      // Verify the target after saving and immediately before dispatch.
      const prepared = await prepareActionForCurrentScreen(action, context)
      throwIfAborted(context.signal)
      assertPlanCurrent(context)
      dispatched = true
      const summary = await withAbort(
        Promise.resolve(
          entry.execute(prepared.action, {
            ...context,
            confirmSensitiveAction: message ? () => true : context.confirmSensitiveAction,
          }),
        ),
        context.signal,
      )
      checkpoint?.clear()
      return {
        toolName,
        success: true,
        summary: [summary, prepared.note].filter(Boolean).join('\n'),
      }
    } catch (caught) {
      const failureKind = classifyThrownFailure(caught)
      if (!dispatched || (!isAbortError(caught) && !isDeviceWriteOutcomeUnknown({ toolName, success: false, failureKind }))) {
        checkpoint?.clear()
      }
      if (isAbortError(caught)) {
        throw caught
      }
      return caught instanceof StaleElementRefError
        ? staleResult(toolName, caught)
        : {
            toolName,
            success: false,
            summary: caught instanceof Error ? caught.message : String(caught),
            failureKind,
          }
    }
  }

  async #executeCompositeAction(
    action: Extract<AgentAction, { action: 'sequence' | 'repeat' }>,
    context: ActionToolContext,
  ): Promise<ActionToolResult> {
    const summaries: string[] = []
    const childActions =
      action.action === 'sequence'
        ? action.actions
        : Array.from({ length: action.count }, () => ({ ...action.actionToRepeat }))
    const refContext = withRefSnapshot(context)

    for (const [index, childAction] of childActions.entries()) {
      const stepLabel =
        action.action === 'repeat'
          ? `repeat ${index + 1}/${childActions.length}`
          : `action ${index + 1}/${childActions.length}`
      let result: ActionToolResult
      try {
        if (action.action === 'repeat' && index > 0 && action.delayMs) {
          await delayWithAbort(action.delayMs, context.signal)
        }
        result = await this.#execute(childAction, childAction.action === 'tap_ref' ? refContext : context)
      } catch (caught) {
        if (!isAbortError(caught)) throw caught
        // Preserve the already completed children even if the current write
        // was interrupted before the device acknowledged it.
        result = {
          toolName: childAction.action,
          success: false,
          failureKind: 'aborted',
          summary: 'Interrupted. Check the screen before repeating this action.',
        }
      }
      summaries.push(`${stepLabel} ${result.toolName}: ${result.summary}`)

      if (!result.success) {
        return {
          ...result,
          toolName: action.action,
          ...(index > 0 ? { completedActions: index } : {}),
          summary: [
            `${action.action} stopped at ${stepLabel}.`,
            ...(index > 0 ? [`${index} earlier action(s) completed. Do not repeat them.`] : []),
            ...summaries,
          ].join('\n'),
        }
      }
    }

    return {
      toolName: action.action,
      success: true,
      summary: [`${action.action} completed ${childActions.length} action(s).`, ...summaries].join(
        '\n',
      ),
    }
  }
}

export function createDefaultActionToolRegistry(disabledTools: readonly ActionToolName[] = []) {
  const registry = new ActionToolRegistry(disabledTools)

  for (const [name, signature] of Object.entries(DEFAULT_ACTION_TOOL_SIGNATURES)) {
    registry.register(name as ActionToolName, {
      ...signature,
      execute: (action, context) => executeDefaultAction(action, context),
    })
  }

  return registry
}

type PreparedAction = { action: AgentAction; note?: string }

// A stabilizer identifies issued refs only. Its last tree may predate the
// current plan, so it cannot establish the source of raw coordinates.
function withRefSnapshot(context: ActionToolContext): ActionToolContext {
  if (context.screenTree || context.screenRefs || !context.elementRefs) return context
  const snapshot = context.elementRefs.latestSnapshot()
  return snapshot ? { ...context, ...snapshot } : context
}

const POSITION_ACTIONS = new Set<AgentAction['action']>([
  'tap',
  'tap_ref',
  'long_press',
  'double_tap',
  'swipe',
])

const SCREEN_ACTIONS = new Set<AgentAction['action']>([
  ...POSITION_ACTIONS,
  'launch',
  'input_text',
  'type_secret',
  'open_url',
  'paste',
  'key',
  'back',
  'home',
])

function assertPlanCurrent(context: ActionToolContext) {
  if (!context.isPlanCurrent) return
  try {
    if (context.isPlanCurrent()) return
  } catch {
    // A failed freshness check is equivalent to an expired plan.
  }
  throw new StaleElementRefError('The action plan is stale. Read the current screen and plan again.')
}

async function prepareActionForCurrentScreen(
  action: AgentAction,
  context: ActionToolContext,
): Promise<PreparedAction> {
  if (!SCREEN_ACTIONS.has(action.action)) return { action }
  const before = context.screenTree
  if (!before) {
    if (action.action === 'tap_ref') {
      throw new StaleElementRefError('The screen snapshot for this element is unavailable. Read the current screen and plan again.')
    }
    if (POSITION_ACTIONS.has(action.action) && context.device.getScreenTree) {
      throw new StaleElementRefError('The screen snapshot for this positional action is unavailable. Read the current screen and plan again.')
    }
    return { action }
  }

  const current = await readCurrentScreen(context)
  assertSameAppAndOrientation(context, current.state, current.tree)
  if (action.action === 'tap_ref') {
    const refs = context.elementRefs
    const sourceRefs = context.screenRefs
    if (!refs || !sourceRefs) {
      throw new StaleElementRefError('Element refs for this screen are unavailable. Read the current screen and plan again.')
    }
    const known = refs.resolve(action.ref)
    if (known.status === 'stale') {
      throw new StaleElementRefError(`Ref ${action.ref} is stale (${known.cause}). Read the current screen and plan again.`)
    }
    const resolved = refs.resolveAgainst(action.ref, before, sourceRefs, current.tree)
    if (resolved.status === 'stale') {
      throw new StaleElementRefError(`Ref ${action.ref} is stale (${resolved.cause}). Read the current screen and plan again.`)
    }
    // A switch can keep its name, position and ref while an earlier tap or
    // another user has already moved it to the requested state.
    const source = before.nodes.find((node) => sourceRefs.get(node.index) === known.ref)
    if (!source || source.checked !== resolved.node.checked || source.checkable !== resolved.node.checkable ||
        source.selected !== resolved.node.selected || source.clickable !== resolved.node.clickable) {
      throw new StaleElementRefError(`Ref ${action.ref} changed state. Read the current screen and plan again.`)
    }
    const x = Math.round(resolved.center.x)
    const y = Math.round(resolved.center.y)
    ensureCenterOnScreen({ x, y }, context.deviceScreen, action.ref)
    return {
      action: {
        action: 'tap',
        x,
        y,
        ...(action.message ? { message: action.message } : {}),
        ...(action.risk ? { risk: action.risk } : {}),
        ...(action.reason ? { reason: action.reason } : {}),
      },
      note: `tap_ref ${action.ref} resolved against the current screen to (${x}, ${y}).`,
    }
  }

  if (POSITION_ACTIONS.has(action.action) && treeSignature(before) !== treeSignature(current.tree)) {
    throw new StaleElementRefError('The screen changed since this action was planned. Read the current screen and plan again.')
  }
  return { action }
}

type CurrentScreen = {
  state: Awaited<ReturnType<DeviceBackend['getDeviceState']>>
  tree: DeviceScreenTree
}

async function readCurrentScreen(context: ActionToolContext): Promise<CurrentScreen> {
  if (!context.device.getScreenTree) {
    throw new StaleElementRefError('The current screen tree is unavailable. Read the current screen and plan again.')
  }
  try {
    throwIfAborted(context.signal)
    const state = await withAbort(context.device.getDeviceState(), context.signal)
    const tree = await withAbort(context.device.getScreenTree(), context.signal)
    throwIfAborted(context.signal)
    return { state, tree }
  } catch (caught) {
    if (isAbortError(caught)) throw caught
    throw new StaleElementRefError('Could not verify the current screen. Read it again and plan the action again.')
  }
}

function assertSameAppAndOrientation(
  context: ActionToolContext,
  currentState: Awaited<ReturnType<DeviceBackend['getDeviceState']>>,
  currentTree: DeviceScreenTree,
) {
  const originalState = context.safetyContext?.deviceState
  const originalPackage = originalState?.packageName ?? screenPackage(context.screenTree)
  const currentPackage = currentState.packageName ?? screenPackage(currentTree)
  if (originalPackage && currentPackage && originalPackage !== currentPackage) {
    throw new StaleElementRefError('The active app changed since this action was planned. Read the current screen and plan again.')
  }
  if (!originalPackage || !currentPackage) {
    const originalApp = originalState?.app ?? context.safetyContext?.currentApp
    if (originalApp && currentState.app && originalApp !== 'Unknown' &&
        currentState.app !== 'Unknown' && originalApp !== currentState.app) {
      throw new StaleElementRefError('The active app changed since this action was planned. Read the current screen and plan again.')
    }
  }

  const originalOrientation = originalState?.orientation
  const currentOrientation = currentState.orientation
  if (originalOrientation && currentOrientation &&
      originalOrientation !== 'unknown' && currentOrientation !== 'unknown' &&
      originalOrientation !== currentOrientation) {
    throw new StaleElementRefError('The screen orientation changed since this action was planned. Read the current screen and plan again.')
  }
}

function screenPackage(tree?: DeviceScreenTree): string | undefined {
  return tree?.nodes.find((node) => node.packageName)?.packageName
}

function ensureCenterOnScreen(
  center: { x: number; y: number },
  screen: ScreenSize | undefined,
  ref: string,
) {
  if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || center.x < 0 || center.y < 0 ||
      (screen && (center.x >= screen.width || center.y >= screen.height))) {
    throw new StaleElementRefError(`Ref ${ref} has no valid tap point in this screen. Read the current screen and plan again.`)
  }
}

function staleResult(toolName: string, caught: unknown): ActionToolResult {
  return {
    toolName,
    success: false,
    summary: caught instanceof Error ? caught.message : String(caught),
    failureKind: 'action_stale',
  }
}

/**
 * A ref that no longer names anything is a normal turn of events, not a device
 * failure: the screen moved on. The run keeps going so the model can pick the
 * element again from the new dump.
 */
class StaleElementRefError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StaleElementRefError'
  }
}

async function executeDefaultAction(action: AgentAction, context: ActionToolContext) {
  if (action.action === 'type_secret') {
    const secret = resolveSecretValue(context.secrets ?? [], action.secretId)
    if (!secret) {
      throw new Error(`Secret "${action.secretId}" is not configured.`)
    }
    // `onDeviceCommand` is deliberately NOT forwarded here. Its argv *is* the
    // resolved secret, and the callback exists to record argv for trajectories
    // and fixtures, which must carry secret descriptor ids only. This branch is
    // the only place that knows the value is a secret, so it is the only place
    // that can drop it at the source; `threadStore` and the trajectory
    // projection keep shape-based guards for data an earlier version recorded.
    const result = await context.device.execute({
      action: 'input_text',
      text: secret,
      clear: action.clear,
      reason: action.reason,
    }, {
      signal: context.signal,
      sensitiveInput: true,
    })
    return [
      `Typed secret "${action.secretId}".`,
      result.includes(INPUT_METHOD_RESTORE_WARNING) ? INPUT_METHOD_RESTORE_WARNING : null,
    ].filter(Boolean).join('\n')
  }

  if (action.action === 'wait' && action.untilText) {
    return waitForText(action, context.device, context.signal)
  }

  if (action.action === 'custom_tool') {
    const tool = resolveCustomTool(context.customTools ?? [], action.tool)
    if (!tool) {
      throw new Error(`Custom tool "${action.tool}" is not configured.`)
    }
    return formatCustomToolResult(tool, action.input)
  }

  if (action.action === 'view_screenshot') {
    if (!context.screenshotRecallThread) {
      throw new Error('Screenshot recall is unavailable in this execution context.')
    }
    return recallThreadScreenshot(context.screenshotRecallThread, action)
  }

  return context.device.execute(action, {
    confirmSensitiveAction: context.confirmSensitiveAction,
    signal: context.signal,
    ...(context.onDeviceCommand ? { onDeviceCommand: context.onDeviceCommand } : {}),
  })
}

function formatCustomToolResult(tool: CustomToolDefinition, input: unknown) {
  if (input === undefined || input === null || input === '') {
    return tool.result
  }

  return [tool.result, `<tool_input>\n${JSON.stringify(input, null, 2)}\n</tool_input>`].join('\n')
}
