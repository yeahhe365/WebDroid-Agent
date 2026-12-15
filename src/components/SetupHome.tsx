import { ArrowRight, Check, Loader2, MessageSquare, ShieldCheck, SlidersHorizontal, Usb, Wifi } from 'lucide-react'
import handset from '../assets/handset.svg'
import type { BusyTask } from '../lib/busyTask'
import { useAppCopy } from './AppContext'
import { Button } from './primitives'
import { isWebUsbSupported } from '../adapters/webUsbSupport'

export type SetupHomeProps = {
  busyTask: BusyTask | null
  deviceConnected: boolean
  hasModelConfig: boolean
  onConnectDevice?: () => void
  onConfigureModel: () => void
  onTryExample: () => void
  onSkipToWorkspace: () => void
}

export function SetupHome({
  busyTask,
  deviceConnected,
  hasModelConfig,
  onConnectDevice,
  onConfigureModel,
  onTryExample,
  onSkipToWorkspace,
}: SetupHomeProps) {
  const copy = useAppCopy()
  const webUsbSupported = isWebUsbSupported()
  const connecting = busyTask?.id === 'connect-device'

  const steps = [
    {
      id: 'device',
      done: deviceConnected,
      current: !deviceConnected && webUsbSupported,
      title: copy.setupStepDeviceTitle,
      body: copy.setupStepDeviceBody,
      icon: connecting ? Loader2 : Usb,
      actionLabel: deviceConnected ? copy.setupStepDeviceDone : connecting ? copy.connectingDevice : copy.setupStepDeviceAction,
      onAction: onConnectDevice,
      disabled: deviceConnected || Boolean(busyTask) || !webUsbSupported,
    },
    {
      id: 'model',
      done: hasModelConfig,
      current: (deviceConnected || !webUsbSupported) && !hasModelConfig,
      title: copy.setupStepModelTitle,
      body: copy.setupStepModelBody,
      icon: SlidersHorizontal,
      actionLabel: hasModelConfig ? copy.setupStepModelDone : copy.setupStepModelAction,
      onAction: onConfigureModel,
      disabled: hasModelConfig,
    },
    {
      id: 'task',
      done: false,
      current: false,
      title: copy.setupStepTaskTitle,
      body: copy.setupStepTaskBody,
      icon: MessageSquare,
      actionLabel: copy.setupStepTaskAction,
      onAction: onTryExample,
      disabled: Boolean(busyTask),
    },
  ] as const

  return (
    <section className="setup-home" aria-label={copy.setupHomeAria}>
      <header className="setup-home-head">
        <div className="setup-home-heading">
          <h2>{copy.setupHomeTitle}<span>Android</span>{copy.setupHomeTitleEnd}</h2>
          <p>{copy.setupHomeIntro}</p>
          <Button variant="ghost" className="setup-home-skip" onClick={onSkipToWorkspace}>
            {copy.setupSkipToWorkspace}
            <ArrowRight size={17} aria-hidden="true" />
          </Button>
        </div>
        <div className="setup-demo" aria-hidden="true">
          <img src={handset} alt="" width="214" height="412" />
          <span className="demo-request">{copy.quickStartPrompts[0]}</span>
          <span className="demo-result"><Wifi size={19}/> Wi-Fi <Check size={15}/></span>
        </div>
      </header>

      <div className="setup-guide">
        <div className="setup-section-heading">
          <h2>{copy.setupQuickStart}</h2>
          <span className={webUsbSupported ? 'usb-status' : 'usb-status unsupported'}>
            WebUSB {webUsbSupported ? copy.webUsbReady : copy.webUsbMissing}
          </span>
        </div>
        {!webUsbSupported ? (
          <div className="setup-home-banner" role="status">
            <Usb size={17} aria-hidden="true" />
            {copy.setupWebUsbMissing}
          </div>
        ) : null}

        <ol className="setup-home-steps">
          {steps.map((step, index) => {
            const Icon = step.done ? Check : step.icon
            return (
              <li key={step.id}>
                <button
                  type="button"
                  className={['setup-home-step', step.done && 'is-done', step.current && 'is-current'].filter(Boolean).join(' ')}
                  disabled={step.disabled}
                  aria-current={step.current ? 'step' : undefined}
                  aria-busy={step.id === 'device' && connecting ? true : undefined}
                  onClick={step.onAction}
                >
                  <span className="setup-step-index" aria-hidden="true">
                    {step.done ? <Check size={16}/> : index + 1}
                  </span>
                  <span className="setup-home-step-title">{step.title}</span>
                  <span className="setup-home-step-text">{step.body}</span>
                  <span className="setup-home-step-tail">
                    <Icon className={Icon === Loader2 ? 'spin' : undefined} size={17} aria-hidden="true" />
                    {step.actionLabel}
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
        <p className="setup-privacy">
          <ShieldCheck size={16} aria-hidden="true" />
          {copy.setupPrivacy}
        </p>
      </div>
    </section>
  )
}
