import { describe, expect, it, vi } from 'vitest'
import {
  DeviceBackendError,
  INPUT_METHOD_RESTORE_WARNING,
  type DeviceBackend,
} from '../adapters/deviceTypes'
import { createAgentThread, recordThreadScreenshot } from './agentThread'
import { ElementRefStabilizer } from './elementRefs'
import { createDefaultActionToolRegistry } from './toolRegistry'

function fakeDevice(execute?: DeviceBackend['execute']): DeviceBackend & { executed: string[] } {
  const executed: string[] = []
  return {
    executed,
    connect: vi.fn(),
    disconnect: vi.fn(),
    getCurrentApp: vi.fn(async () => 'Chrome'),
    getDeviceState: vi.fn(async () => ({ app: 'Chrome' })),
    screenshot: vi.fn(async () => ({
      bytes: new Uint8Array(),
      dataUrl: 'data:image/png;base64,abc',
      screen: { width: 1080, height: 2400 },
    })),
    execute: execute ?? vi.fn(async (action) => {
      executed.push(action.action)
      return `${action.action} executed`
    }),
  }
}

describe('ActionToolRegistry', () => {
  it('exposes action signatures from one registry', () => {
    const registry = createDefaultActionToolRegistry()
    const signatures = registry.getSignatures()

    expect(signatures.tap.description).toContain('Tap')
    expect(signatures.tap.parameters.x).toEqual(
      expect.objectContaining({ required: true, type: 'number' }),
    )
    expect(signatures.input_text.parameters.text).toEqual(
      expect.objectContaining({ required: true, type: 'string' }),
    )
    expect(signatures.input_text.parameters.clear).toEqual(
      expect.objectContaining({ required: false, type: 'boolean', default: false }),
    )
    expect(signatures.type_secret.parameters.secretId).toEqual(
      expect.objectContaining({ required: true, type: 'string' }),
    )
    expect(signatures.open_url.parameters.url).toEqual(
      expect.objectContaining({ required: true, type: 'string' }),
    )
    expect(signatures.set_clipboard.parameters.text).toEqual(
      expect.objectContaining({ required: true, type: 'string' }),
    )
    expect(signatures.paste.parameters).toEqual({})
    expect(signatures.custom_tool.parameters.tool).toEqual(
      expect.objectContaining({ required: true, type: 'string' }),
    )
    expect(signatures.view_screenshot.parameters.step).toEqual(
      expect.objectContaining({ required: false, type: 'number' }),
    )
    expect(signatures.sequence.parameters.actions).toEqual(
      expect.objectContaining({ required: true, type: 'list' }),
    )
    expect(signatures.repeat.parameters.count).toEqual(
      expect.objectContaining({ required: true, type: 'number' }),
    )
    expect(signatures.repeat.parameters.actionToRepeat).toEqual(
      expect.objectContaining({ required: true, type: 'object' }),
    )
    expect(signatures.wait.parameters.duration).toEqual(
      expect.objectContaining({ required: false, type: 'number', default: 1.0 }),
    )
    expect(signatures.wait.parameters.untilText).toMatchObject({ required: false, type: 'string' })
    expect(signatures.wait.parameters.absent).toMatchObject({ required: false, type: 'boolean' })
    expect(signatures).not.toHaveProperty('interact')
    expect(signatures).not.toHaveProperty('call_api')
  })

  it('checks the target after persisting a pending write that outlasts the original page', async () => {
    const registry = createDefaultActionToolRegistry()
    const device = fakeDevice()
    let text = 'Next'
    const getScreenTree = async () => ({ nodes: [{ index: 0, text, clickable: true }] })
    const clear = vi.fn()
    const result = await registry.execute({ action: 'tap', x: 100, y: 200 }, {
      screenTree: await getScreenTree(), device: { ...device, getScreenTree },
      writeCheckpoint: { beforeWrite: async () => { text = 'Another screen' }, clear },
    })
    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(device.execute).not.toHaveBeenCalled()
    expect(clear).toHaveBeenCalledOnce()
  })

  it('executes device actions through one normalized result shape', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'tap', x: 100, y: 200 },
      { device },
    )

    expect(result).toEqual({
      success: true,
      summary: 'tap executed',
      toolName: 'tap',
    })
    expect(device.executed).toEqual(['tap'])
  })

  it('normalizes disabled tools without touching the device', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry(['tap'])

    expect(registry.getSignatures()).not.toHaveProperty('tap')

    const result = await registry.execute(
      { action: 'tap', x: 100, y: 200 },
      { device },
    )

    expect(result.success).toBe(false)
    expect(result.summary).toContain('disabled')
    expect(device.executed).toEqual([])
  })

  it('executes sequence actions through the same action registry', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      {
        action: 'sequence',
        actions: [
          { action: 'tap', x: 100, y: 200 },
          { action: 'input_text', text: 'hello' },
        ],
      },
      { device },
    )

    expect(result.success).toBe(true)
    expect(result.toolName).toBe('sequence')
    expect(result.summary).toContain('sequence completed 2 action(s).')
    expect(result.summary).toContain('action 1/2 tap: tap executed')
    expect(result.summary).toContain('action 2/2 input_text: input_text executed')
    expect(device.executed).toEqual(['tap', 'input_text'])
  })

  it('executes repeat actions the requested number of times', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      {
        action: 'repeat',
        count: 3,
        actionToRepeat: { action: 'back' },
      },
      { device },
    )

    expect(result.success).toBe(true)
    expect(result.toolName).toBe('repeat')
    expect(result.summary).toContain('repeat completed 3 action(s).')
    expect(result.summary).toContain('repeat 3/3 back: back executed')
    expect(device.executed).toEqual(['back', 'back', 'back'])
  })

  it('stops composite actions when a child action fails safety checks', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      {
        action: 'sequence',
        actions: [
          { action: 'tap', x: 100, y: 200 },
          { action: 'tap', x: 300, y: 400 },
        ],
      },
      { device, safetyContext: { task: 'Pay now and place order' } },
    )

    expect(result).toEqual({
      success: false,
      safetyDecision: 'take_over',
      takeoverKind: 'payment',
      summary: [
        'sequence stopped at action 1/2.',
        'action 1/2 tap: Payments, transfers and checkouts are completed by you, never by the agent. Finish it on the phone, then continue.',
      ].join('\n'),
      toolName: 'sequence',
    })
    expect(device.executed).toEqual([])
  })

  it('applies local safety policy before executing device actions', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'tap', x: 100, y: 200 },
      { device, safetyContext: { task: 'Pay now and place order' } },
    )

    expect(result).toEqual({
      success: false,
      summary:
        'Payments, transfers and checkouts are completed by you, never by the agent. Finish it on the phone, then continue.',
      toolName: 'tap',
      safetyDecision: 'take_over',
      takeoverKind: 'payment',
    })
    expect(device.executed).toEqual([])
  })

  it('propagates a structured takeover kind from local safety policy', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'input_text', text: 'hunter2' },
      { device, safetyContext: { task: 'Sign in with the account password' } },
    )

    expect(result).toEqual({
      success: false,
      summary:
        'Safety policy requires manual takeover for login, password, captcha, or verification-code steps.',
      toolName: 'input_text',
      safetyDecision: 'take_over',
      takeoverKind: 'login',
    })
    expect(device.executed).toEqual([])
  })

  it('bypasses local safety policy in unrestricted mode for non-irreversible actions', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()
    const confirmSensitiveAction = vi.fn(async () => false)

    const result = await registry.execute(
      { action: 'tap', x: 100, y: 200 },
      {
        device,
        confirmSensitiveAction,
        safetyContext: { task: 'Open the settings app' },
        unrestrictedMode: true,
      },
    )

    expect(result).toEqual({
      success: true,
      summary: 'tap executed',
      toolName: 'tap',
    })
    expect(confirmSensitiveAction).not.toHaveBeenCalled()
    expect(device.executed).toEqual(['tap'])
  })

  it('blocks irreversible payment actions even in unrestricted mode', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()
    const confirmSensitiveAction = vi.fn(async () => true)

    const result = await registry.execute(
      { action: 'tap', x: 100, y: 200 },
      {
        device,
        confirmSensitiveAction,
        safetyContext: { task: 'Pay now and place order' },
        unrestrictedMode: true,
      },
    )

    expect(result).toEqual({
      success: false,
      summary:
        'Payment action blocked by safety policy. Payments, transfers, and checkouts always require manual takeover — even in unrestricted mode.',
      toolName: 'tap',
      safetyDecision: 'take_over',
      takeoverKind: 'payment',
    })
    expect(confirmSensitiveAction).not.toHaveBeenCalled()
    expect(device.executed).toEqual([])
  })

  it('asks for local safety confirmation without relying on model risk metadata', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()
    const confirmSensitiveAction = vi.fn(async () => true)

    const result = await registry.execute(
      { action: 'tap', x: 100, y: 200 },
      {
        device,
        confirmSensitiveAction,
        safetyContext: { task: 'Allow Contacts permission' },
      },
    )

    expect(result).toEqual({
      success: true,
      summary: 'tap executed',
      toolName: 'tap',
    })
    expect(confirmSensitiveAction).toHaveBeenCalledWith(
      'Safety policy requires confirmation before authorization, permission, or account-setting changes.',
      { action: 'tap', x: 100, y: 200 },
    )
    expect(device.executed).toEqual(['tap'])
  })

  it('turns legacy fake actions into takeover results without touching the device', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()

    await expect(
      registry.execute({ action: 'interact', message: 'choose an account' }, { device }),
    ).resolves.toEqual({
      success: false,
      summary: 'choose an account',
      toolName: 'interact',
      safetyDecision: 'take_over',
    })
    await expect(
      registry.execute({ action: 'call_api', instruction: 'summarize notes' }, { device }),
    ).resolves.toEqual({
      success: false,
      summary: 'Unsupported call_api action: summarize notes',
      toolName: 'call_api',
      safetyDecision: 'take_over',
    })
    expect(device.executed).toEqual([])
  })

  it('types configured secrets without leaking the value in the result', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'type_secret', secretId: 'gmail_password', clear: true },
      {
        device,
        secrets: [{ id: 'gmail_password', label: 'Gmail password', value: 'super-secret' }],
      },
    )

    expect(result).toEqual({
      success: true,
      summary: 'Typed secret "gmail_password".',
      toolName: 'type_secret',
    })
    expect(device.execute).toHaveBeenCalledWith({
      action: 'input_text',
      text: 'super-secret',
      clear: true,
      reason: undefined,
    }, {
      signal: undefined,
      sensitiveInput: true,
    })
    expect(result.summary).not.toContain('super-secret')
  })

  it('surfaces only the fixed input-method warning when typing a secret', async () => {
    const device = fakeDevice(async () => `${INPUT_METHOD_RESTORE_WARNING} private backend detail`)
    const result = await createDefaultActionToolRegistry().execute(
      { action: 'type_secret', secretId: 'gmail_password' },
      {
        device,
        secrets: [{ id: 'gmail_password', label: 'Gmail password', value: 'super-secret' }],
      },
    )

    expect(result.success).toBe(true)
    expect(result.summary).toContain(INPUT_METHOD_RESTORE_WARNING)
    expect(result.summary).not.toContain('private backend detail')
    expect(result.summary).not.toContain('super-secret')
  })

  it('runs configured local custom tools', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'custom_tool', tool: 'lookup_order', input: { id: '123' } },
      {
        device,
        customTools: [
          {
            name: 'lookup_order',
            description: 'Lookup a local order fixture.',
            result: 'Order 123 is ready.',
          },
        ],
      },
    )

    expect(result.success).toBe(true)
    expect(result.toolName).toBe('custom_tool')
    expect(result.summary).toContain('Order 123 is ready.')
    expect(result.summary).toContain('"id": "123"')
    expect(device.executed).toEqual([])
  })

  it('recalls stored screenshots without touching the device', async () => {
    const device = fakeDevice()
    const session = createAgentThread('Compare old screen')
    recordThreadScreenshot(session, {
      step: 3,
      currentApp: 'Chrome',
      deviceState: { app: 'Chrome', packageName: 'com.android.chrome' },
      screenshot: {
        dataUrl: 'data:image/png;base64,old',
        modelDataUrl: 'data:image/png;base64,old-model',
        modelScreen: { width: 540, height: 1200 },
        screen: { width: 1080, height: 2400 },
      },
      now: 1000,
    })
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'view_screenshot', step: 3 },
      { device, screenshotRecallThread: session },
    )

    expect(result.success).toBe(true)
    expect(result.toolName).toBe('view_screenshot')
    expect(result.summary).toContain('Recalled screenshot step-3')
    expect(session.activeScreenshotRecall).toEqual(
      expect.objectContaining({
        id: 'step-3',
        screenshot: expect.objectContaining({ dataUrl: 'data:image/png;base64,old-model' }),
      }),
    )
    expect(device.executed).toEqual([])
  })

  it('blocks screenshot recall when that action tool is disabled', async () => {
    const device = fakeDevice()
    const session = createAgentThread('Compare old screen')
    recordThreadScreenshot(session, {
      step: 1,
      currentApp: 'Chrome',
      deviceState: { app: 'Chrome' },
      screenshot: {
        dataUrl: 'data:image/png;base64,old',
        screen: { width: 1080, height: 2400 },
      },
      now: 1000,
    })
    const registry = createDefaultActionToolRegistry(['view_screenshot'])

    expect(registry.getSignatures()).not.toHaveProperty('view_screenshot')

    const result = await registry.execute(
      { action: 'view_screenshot', step: 1 },
      { device, screenshotRecallThread: session },
    )

    expect(result.success).toBe(false)
    expect(result.summary).toContain('disabled')
    expect(session.activeScreenshotRecall).toBeUndefined()
    expect(device.executed).toEqual([])
  })

  it('does not request takeover for legacy interact actions in unrestricted mode', async () => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()

    await expect(
      registry.execute(
        { action: 'interact', message: 'choose an account' },
        { device, unrestrictedMode: true },
      ),
    ).resolves.toEqual({
      success: true,
      summary: 'Ignored manual interaction request in unrestricted mode: choose an account',
      toolName: 'interact',
    })
    expect(device.executed).toEqual([])
  })
})

describe('ActionToolResult.failureKind', () => {
  it('marks an unsupported action instead of leaving the caller to guess', async () => {
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'call_api', instruction: 'summarise' },
      { device: fakeDevice(), unrestrictedMode: true },
    )

    expect(result.success).toBe(false)
    expect(result.failureKind).toBe('unsupported_action')
  })

  it('classifies a thrown device timeout as device_timeout', async () => {
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'tap', x: 1, y: 2 },
      {
        device: fakeDevice(async () => {
          throw new DeviceBackendError('device command timed out after 30000ms.', 'timeout')
        }),
      },
    )

    expect(result.success).toBe(false)
    expect(result.failureKind).toBe('device_timeout')
  })

  it('classifies a thrown device I/O error as device_io', async () => {
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'tap', x: 1, y: 2 },
      {
        device: fakeDevice(async () => {
          throw new DeviceBackendError('device command failed.', 'io')
        }),
      },
    )

    expect(result.success).toBe(false)
    expect(result.failureKind).toBe('device_io')
  })

  it('leaves safety refusals without a failure kind, because they are not failures', async () => {
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'interact', message: 'choose an account' },
      { device: fakeDevice() },
    )

    expect(result.success).toBe(false)
    expect(result.safetyDecision).toBe('take_over')
    expect(result.failureKind).toBeUndefined()
  })

  it('propagates a child failure kind through composite actions', async () => {
    const registry = createDefaultActionToolRegistry()

    const result = await registry.execute(
      { action: 'sequence', actions: [{ action: 'tap', x: 1, y: 2 }] },
      {
        device: fakeDevice(async () => {
          throw new DeviceBackendError('device command failed.', 'io')
        }),
      },
    )

    expect(result.success).toBe(false)
    expect(result.failureKind).toBe('device_io')
    expect(result.safetyDecision).toBeUndefined()
  })

  it.each(['repeat', 'sequence'] as const)(
    'reports the completed child when a new instruction invalidates a %s',
    async (kind) => {
      let current = true
      const device = fakeDevice(async (action) => {
        device.executed.push(action.action)
        current = false
        return 'back executed'
      })
      const child = { action: 'back' } as const
      const result = await createDefaultActionToolRegistry().execute(
        kind === 'repeat'
          ? { action: 'repeat', count: 3, actionToRepeat: child }
          : { action: 'sequence', actions: [child, child, child] },
        { device, isPlanCurrent: () => current },
      )

      expect(result).toMatchObject({ success: false, failureKind: 'action_stale', completedActions: 1 })
      expect(result.summary).toContain('Do not repeat them.')
      expect(result.summary).toContain('back executed')
      expect(device.executed).toEqual(['back'])
    },
  )

  it('retains completed child outcomes if a composite is aborted mid-action', async () => {
    const controller = new AbortController()
    const device = fakeDevice(async (action) => {
      device.executed.push(action.action)
      if (action.action === 'home') controller.abort()
      return 'ok'
    })

    const result = await createDefaultActionToolRegistry().execute(
      { action: 'sequence', actions: [{ action: 'back' }, { action: 'home' }, { action: 'back' }] },
      { device, signal: controller.signal },
    )

    expect(result).toMatchObject({ success: false, failureKind: 'aborted' })
    expect(result.completedActions).toBe(1)
    expect(result.summary).toContain('Interrupted. Check the screen')
    expect(result.summary).toContain('action 1/3 back: ok')
    expect(device.executed).toEqual(['back', 'home'])
  })

  it('taps the element a stable ref names', async () => {
    const registry = createDefaultActionToolRegistry()
    const device = fakeDevice()
    const elementRefs = new ElementRefStabilizer()
    const tree = {
      nodes: [
        {
          index: 0,
          text: 'Wi-Fi',
          clickable: true,
          bounds: { left: 100, top: 200, right: 300, bottom: 400 },
        },
      ],
    }
    const screenRefs = elementRefs.next(tree)
    device.getScreenTree = vi.fn(async () => tree)

    const result = await registry.execute(
      { action: 'tap_ref', ref: 'e1' },
      {
        device,
        elementRefs,
        screenTree: tree,
        screenRefs,
        deviceScreen: { width: 1080, height: 2400 },
        safetyContext: { deviceState: { app: 'Chrome' } },
      },
    )

    expect(result.success).toBe(true)
    expect(device.execute).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'tap', x: 200, y: 300 }),
      expect.anything(),
    )
    expect(result.summary).toContain('resolved against the current screen to (200, 300)')
  })

  it('supports a direct tap_ref call with only the device and its stabilizer', async () => {
    const registry = createDefaultActionToolRegistry()
    const device = fakeDevice()
    const elementRefs = new ElementRefStabilizer()
    const tree = {
      nodes: [
        { index: 0, text: 'Wi-Fi', clickable: true, bounds: { left: 100, top: 200, right: 300, bottom: 400 } },
      ],
    }
    const ref = elementRefs.next(tree).get(0)!
    device.getScreenTree = vi.fn(async () => tree)

    const result = await registry.execute(
      { action: 'tap_ref', ref },
      { device, elementRefs },
    )

    expect(result).toMatchObject({ success: true })
    expect(device.execute).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'tap', x: 200, y: 300 }),
      expect.anything(),
    )
  })

  it.each([
    ['disappeared', { nodes: [] }],
    ['unplaced', { nodes: [{ index: 0, text: 'Wi-Fi', clickable: true }] }],
  ])('rejects a direct tap_ref call if its captured target is %s', async (_name, current) => {
    const device = fakeDevice()
    const elementRefs = new ElementRefStabilizer()
    const source = {
      nodes: [
        { index: 0, text: 'Wi-Fi', clickable: true, bounds: { left: 100, top: 200, right: 300, bottom: 400 } },
      ],
    }
    const ref = elementRefs.next(source).get(0)!
    device.getScreenTree = vi.fn(async () => current)

    const result = await createDefaultActionToolRegistry().execute(
      { action: 'tap_ref', ref },
      { device, elementRefs },
    )

    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(device.execute).not.toHaveBeenCalled()
  })

  it('reports a stale ref as recoverable instead of tapping the wrong place', async () => {
    const registry = createDefaultActionToolRegistry()
    const device = fakeDevice()
    const elementRefs = new ElementRefStabilizer()

    const result = await registry.execute(
      { action: 'tap_ref', ref: 'e9' },
      { device, elementRefs },
    )

    expect(result.success).toBe(false)
    expect(result.failureKind).toBe('action_stale')
    expect(device.execute).not.toHaveBeenCalled()
  })

  it.each([
    { action: 'tap', x: 20, y: 20 },
    { action: 'double_tap', x: 20, y: 20 },
    { action: 'long_press', x: 20, y: 20, durationMs: 500 },
    { action: 'swipe', fromX: 20, fromY: 20, toX: 30, toY: 40 },
  ] as const)('requires the original snapshot for $action only on tree-capable devices', async (action) => {
    const device = fakeDevice()
    const registry = createDefaultActionToolRegistry()
    expect(await registry.execute(action, { device })).toMatchObject({ success: true })
    device.getScreenTree = vi.fn(async () => ({ nodes: [{ index: 0, text: 'Current screen' }] }))

    const result = await registry.execute(action, { device })

    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(result.summary).toContain('snapshot')
    expect(device.getScreenTree).not.toHaveBeenCalled()
    expect(device.executed).toEqual([action.action])
  })

  it.each(['sequence', 'repeat'] as const)('does not borrow a ref snapshot for raw coordinates in a %s', async (kind) => {
    const device = fakeDevice()
    const elementRefs = new ElementRefStabilizer()
    const tree = { nodes: [{ index: 0, text: 'Previous screen' }] }
    elementRefs.next(tree)
    device.getScreenTree = vi.fn(async () => tree)
    const tap = { action: 'tap', x: 20, y: 20 } as const

    const result = await createDefaultActionToolRegistry().execute(
      kind === 'sequence' ? { action: 'sequence', actions: [tap] } : { action: 'repeat', actionToRepeat: tap, count: 2 },
      { device, elementRefs },
    )

    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(device.execute).not.toHaveBeenCalled()
  })

  it('never adopts a ref first issued after a sequence started', async () => {
    const elementRefs = new ElementRefStabilizer()
    const tree = { nodes: [{ index: 0, text: 'Open', bounds: { left: 10, top: 10, right: 40, bottom: 40 } }] }
    const device = fakeDevice(vi.fn(async () => {
      elementRefs.next(tree)
      return 'executed'
    }))
    device.getScreenTree = vi.fn(async () => tree)
    const result = await createDefaultActionToolRegistry().execute(
      { action: 'sequence', actions: [{ action: 'back' }, { action: 'tap_ref', ref: 'e1' }] },
      { device, elementRefs },
    )
    expect(result).toMatchObject({ success: false, failureKind: 'action_stale', completedActions: 1 })
    expect(device.execute).toHaveBeenCalledOnce()
  })

  it('keeps a captured ref usable in a sequence when only the stabilizer was supplied', async () => {
    const device = fakeDevice()
    const elementRefs = new ElementRefStabilizer()
    const tree = { nodes: [{ index: 0, text: 'Open', bounds: { left: 10, top: 10, right: 40, bottom: 40 } }] }
    const ref = elementRefs.next(tree).get(0)!
    device.getScreenTree = vi.fn(async () => tree)
    const result = await createDefaultActionToolRegistry().execute(
      { action: 'sequence', actions: [{ action: 'tap_ref', ref }] },
      { device, elementRefs },
    )
    expect(result.success).toBe(true)
    expect(device.execute).toHaveBeenCalledWith({ action: 'tap', x: 25, y: 25 }, expect.anything())
  })

  it('keeps the original coordinates when an adapter updates the same tree object in place', async () => {
    const tree = { nodes: [{ index: 0, text: 'Open', bounds: { left: 10, top: 10, right: 40, bottom: 40 } }] }
    const device = fakeDevice(vi.fn(async () => {
      tree.nodes[0].bounds.left = 30
      return 'tap executed'
    }))
    device.getScreenTree = vi.fn(async () => tree)
    const tap = { action: 'tap', x: 20, y: 20 } as const
    const result = await createDefaultActionToolRegistry().execute(
      { action: 'repeat', count: 2, actionToRepeat: tap },
      { device, screenTree: tree },
    )
    expect(result).toMatchObject({ success: false, failureKind: 'action_stale', completedActions: 1 })
    expect(device.execute).toHaveBeenCalledOnce()
  })

  it('pins the captured tree before waiting for sensitive confirmation', async () => {
    const device = fakeDevice()
    const tree = { nodes: [{ index: 0, text: 'Open' }] }
    device.getScreenTree = vi.fn(async () => tree)
    const result = await createDefaultActionToolRegistry().execute(
      { action: 'tap', x: 20, y: 20, risk: 'sensitive' },
      {
        device,
        screenTree: tree,
        confirmSensitiveAction: () => {
          tree.nodes[0].text = 'Other'
          return true
        },
      },
    )
    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(device.execute).not.toHaveBeenCalled()
  })

  it('does not tap a switch that changed state after the ref was captured', async () => {
    const device = fakeDevice()
    const elementRefs = new ElementRefStabilizer()
    const node = {
      index: 0, text: 'Wi-Fi', checkable: true, checked: false,
      bounds: { left: 10, top: 10, right: 40, bottom: 40 },
    }
    const ref = elementRefs.next({ nodes: [node] }).get(0)!
    device.getScreenTree = vi.fn(async () => ({ nodes: [{ ...node, checked: true }] }))

    const result = await createDefaultActionToolRegistry().execute({ action: 'tap_ref', ref }, { device, elementRefs })

    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(device.execute).not.toHaveBeenCalled()
  })

  it('does not tap a coordinate after the source screen changed', async () => {
    const device = fakeDevice()
    const source = { nodes: [{ index: 0, text: 'Open', bounds: { left: 10, top: 10, right: 40, bottom: 40 } }] }
    device.getScreenTree = vi.fn(async () => ({ nodes: [{ index: 0, text: 'Different page', bounds: { left: 10, top: 10, right: 40, bottom: 40 } }] }))

    const result = await createDefaultActionToolRegistry().execute(
      { action: 'tap', x: 20, y: 20 },
      { device, screenTree: source, safetyContext: { deviceState: { app: 'Chrome' } } },
    )

    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(device.execute).not.toHaveBeenCalled()
  })

  it.each([
    ['a different app', { app: 'Settings', packageName: 'com.android.settings', orientation: 'portrait' as const }],
    ['a rotated screen', { app: 'Chrome', packageName: 'com.android.chrome', orientation: 'landscape' as const }],
  ])('does not dispatch after %s', async (_name, currentState) => {
    const device = fakeDevice()
    const source = { nodes: [{ index: 0, text: 'Open', bounds: { left: 10, top: 10, right: 40, bottom: 40 } }] }
    device.getDeviceState = vi.fn(async () => currentState)
    device.getScreenTree = vi.fn(async () => source)

    const result = await createDefaultActionToolRegistry().execute(
      { action: 'tap', x: 20, y: 20 },
      {
        device,
        screenTree: source,
        safetyContext: {
          deviceState: { app: 'Chrome', packageName: 'com.android.chrome', orientation: 'portrait' },
        },
      },
    )

    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(device.execute).not.toHaveBeenCalled()
  })

  it('stops a sequence before its second tap when the first tap changes the screen', async () => {
    const device = fakeDevice()
    let current = { nodes: [{ index: 0, text: 'Page one', bounds: { left: 10, top: 10, right: 40, bottom: 40 } }] }
    device.getScreenTree = vi.fn(async () => current)
    device.execute = vi.fn(async (action) => {
      device.executed.push(action.action)
      current = { nodes: [{ index: 0, text: 'Page two', bounds: { left: 10, top: 10, right: 40, bottom: 40 } }] }
      return 'tap executed'
    })

    const result = await createDefaultActionToolRegistry().execute(
      { action: 'sequence', actions: [{ action: 'tap', x: 20, y: 20 }, { action: 'tap', x: 30, y: 30 }] },
      { device, screenTree: current, safetyContext: { deviceState: { app: 'Chrome' } } },
    )

    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(device.executed).toEqual(['tap'])
  })

  it('rechecks the same freshness gate after sensitive confirmation', async () => {
    const device = fakeDevice()
    let current = true
    const isPlanCurrent = vi.fn(() => current)
    const confirmSensitiveAction = vi.fn(async () => {
      current = false
      return true
    })

    const result = await createDefaultActionToolRegistry().execute(
      { action: 'tap', x: 20, y: 20 },
      {
        device,
        isPlanCurrent,
        confirmSensitiveAction,
        safetyContext: { task: 'Allow Contacts permission' },
      },
    )

    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(isPlanCurrent).toHaveBeenCalledTimes(2)
    expect(confirmSensitiveAction).toHaveBeenCalledOnce()
    expect(device.execute).not.toHaveBeenCalled()
  })

  it('rechecks plan freshness after a model-marked sensitive action is confirmed', async () => {
    const device = fakeDevice()
    let current = true
    const isPlanCurrent = vi.fn(() => current)
    const confirmSensitiveAction = vi.fn(async () => {
      current = false
      return true
    })

    const result = await createDefaultActionToolRegistry().execute(
      { action: 'tap', x: 20, y: 20, risk: 'sensitive' },
      { device, isPlanCurrent, confirmSensitiveAction },
    )

    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(isPlanCurrent).toHaveBeenCalledTimes(2)
    expect(confirmSensitiveAction).toHaveBeenCalledOnce()
    expect(device.execute).not.toHaveBeenCalled()
  })

  it('re-reads a sensitive ref when its target disappears while confirmation is open', async () => {
    const device = fakeDevice()
    const elementRefs = new ElementRefStabilizer()
    const tree = {
      nodes: [{ index: 0, text: 'Open', bounds: { left: 100, top: 200, right: 300, bottom: 400 } }],
    }
    const ref = elementRefs.next(tree).get(0)!
    device.getScreenTree = vi.fn(async () => tree)
    const confirmSensitiveAction = vi.fn(async () => {
      tree.nodes.length = 0
      return true
    })

    const result = await createDefaultActionToolRegistry().execute(
      { action: 'tap_ref', ref, risk: 'sensitive' },
      { device, elementRefs, confirmSensitiveAction },
    )

    expect(confirmSensitiveAction).toHaveBeenCalledOnce()
    expect(device.getScreenTree).toHaveBeenCalledTimes(2)
    expect(result).toMatchObject({ success: false, failureKind: 'action_stale' })
    expect(device.execute).not.toHaveBeenCalled()
  })
})
