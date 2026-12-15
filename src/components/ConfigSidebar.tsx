import { X } from 'lucide-react'
import { useRef } from 'react'
import { useConfigTargetScroll } from '../hooks/useConfigTargetScroll'
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap'
import { useOverlayLayer } from '../hooks/useOverlayLayer'
import { useAppCopy } from './AppContext'
import { IconButton } from './primitives'
import type { ActionProtocol } from '../lib/actionProtocol'
import type { ModelConfig } from '../lib/openAiTypes'
import type { ModelConnectionTestResult } from '../lib/modelConnectionTest'
import { CONFIG_TARGET_IDS, type ConfigTarget } from './configTargets'
import { DeviceHomeOptionsSection } from './DeviceHomeOptionsSection'
import { DevicePanel } from './DevicePanel'
import { DeviceToolsSection } from './DeviceToolsSection'
import type {
  DeviceControlActions,
  DeviceControlOptions,
  DeviceControlState,
} from '../lib/deviceControlTypes'
import { ModelPanel } from './ModelPanel'
import '../styles/installed-apps.css'
import '../styles/device-doctor.css'
import '../styles/config-panel.css'
import '../styles/model-panel.css'
import '../styles/device-panel.css'
import '../styles/device-options.css'

export type ConfigSidebarProps = {
  deviceActions: DeviceControlActions
  deviceOptions: DeviceControlOptions
  deviceState: DeviceControlState
  target: ConfigTarget | null
  memoryEnabled: boolean
  modelConfig: ModelConfig
  actionProtocol: ActionProtocol
  onActionProtocolChange: (value: ActionProtocol) => void
  onModelConfigChange: <Key extends keyof ModelConfig>(
    key: Key,
    value: ModelConfig[Key],
  ) => void
  onMemoryEnabledChange: (value: boolean) => void
  onScreenBlackoutDuringAutoControlChange: (value: boolean) => void
  onStreamResponsesChange: (value: boolean) => void
  onTestConnection?: (signal?: AbortSignal) => Promise<ModelConnectionTestResult>
  onClose: () => void
  screenBlackoutDuringAutoControl: boolean
  streamResponses: boolean
}

export function ConfigSidebar({
  deviceActions,
  deviceOptions,
  deviceState,
  target,
  memoryEnabled,
  modelConfig,
  actionProtocol,
  onActionProtocolChange,
  onModelConfigChange,
  onMemoryEnabledChange,
  onScreenBlackoutDuringAutoControlChange,
  onStreamResponsesChange,
  onTestConnection,
  onClose,
  screenBlackoutDuringAutoControl,
  streamResponses,
}: ConfigSidebarProps) {
  const copy = useAppCopy()
  const panelRef = useRef<HTMLElement | null>(null)
  const closeButtonRef = useRef<HTMLButtonElement | null>(null)

  useOverlayLayer(true, onClose)
  useDialogFocusTrap({
    active: true,
    containerRef: panelRef,
    initialFocusRef: closeButtonRef,
  })

  useConfigTargetScroll(target)

  return (
    <div className="config-drawer-root">
      <button
        type="button"
        className="config-drawer-backdrop"
        aria-hidden="true"
        onClick={onClose}
        tabIndex={-1}
      />
      <aside
        aria-label={copy.configurationPanel}
        className="panel config-panel config-panel-expanded config-drawer"
        role="dialog"
        aria-modal="true"
        ref={panelRef}
      >
        <div className="config-sidebar-header">
          <span className="config-sidebar-title">{copy.configurationPanel}</span>
          <IconButton
            size="md"
            aria-label={copy.closeConfigurationPanel}
            title={copy.closeConfigurationPanel}
            onClick={onClose}
            className="config-sidebar-toggle"
            ref={closeButtonRef}
          >
            <X size={17} />
          </IconButton>
        </div>

        <div className="config-panel-content">
          <section
            className="config-panel-group"
            id={CONFIG_TARGET_IDS.model}
            aria-label={copy.model}
          >
            <ModelPanel
              copy={copy}
              actionProtocol={actionProtocol}
              modelConfig={modelConfig}
              onActionProtocolChange={onActionProtocolChange}
              onModelConfigChange={onModelConfigChange}
              onStreamResponsesChange={onStreamResponsesChange}
              onTestConnection={onTestConnection}
              streamResponses={streamResponses}
            />
          </section>

          <DevicePanel
            actions={deviceActions}
            copy={copy}
            sectionId={CONFIG_TARGET_IDS.device}
            state={deviceState}
          />

          <DeviceToolsSection
            actions={deviceActions}
            copy={copy}
            sectionId={CONFIG_TARGET_IDS.tools}
            state={deviceState}
          />

          <DeviceHomeOptionsSection
            actions={deviceActions}
            copy={copy}
            memoryEnabled={memoryEnabled}
            onMemoryEnabledChange={onMemoryEnabledChange}
            onScreenBlackoutDuringAutoControlChange={onScreenBlackoutDuringAutoControlChange}
            options={deviceOptions}
            sectionId={CONFIG_TARGET_IDS.options}
            screenBlackoutDuringAutoControl={screenBlackoutDuringAutoControl}
          />
        </div>
      </aside>
    </div>
  )
}
