import {
  BookOpen,
  CheckCircle2,
  LoaderCircle,
  LayoutGrid,
  Moon,
  Sun,
  Pause,
  ScrollText,
  Settings as SettingsIcon,
  SlidersHorizontal,
} from 'lucide-react'
import { IconStop } from './icons'
import { useAppCopy } from './AppContext'
import { Button, IconButton } from './primitives'

type AppTopbarProps = {
  toolsLabel?: string
  onTools?: () => void
  toolsOpen?: boolean
  deviceConnected: boolean
  hasModelConfig: boolean
  isAgentRunning?: boolean
  isConfigOpen?: boolean
  isInspectOpen?: boolean
  isSettingsOpen?: boolean
  isTutorialOpen: boolean
  latestLogTitle?: string | null
  modelLabel?: string | null
  runningStep?: number | null
  onOpenConfig: () => void
  onOpenInspect: () => void
  onOpenSettings: () => void
  onToggleTheme?: () => void
  onReopenSetup?: () => void
  onReadinessClick?: () => void
  onPauseRun?: () => void
  onStopRun?: () => void
  /** A pause has been requested; the in-flight step still has to finish. */
  runPausing?: boolean
  runStopping?: boolean
  onToggleTutorial: () => void
}

export function AppTopbar({
  toolsLabel, onTools, toolsOpen,
  deviceConnected,
  hasModelConfig,
  isAgentRunning = false,
  isConfigOpen = false,
  isInspectOpen = false,
  isSettingsOpen = false,
  isTutorialOpen,
  latestLogTitle = null,
  modelLabel = null,
  runningStep = null,
  onOpenConfig,
  onOpenInspect,
  onOpenSettings,
  onToggleTheme,
  onReopenSetup,
  onReadinessClick,
  onPauseRun,
  onStopRun,
  runPausing = false,
  runStopping = false,
  onToggleTutorial,
}: AppTopbarProps) {
  const copy = useAppCopy()
  const tutorialButtonLabel = isTutorialOpen ? copy.closeTutorial : copy.openTutorial
  const readinessReady = deviceConnected && hasModelConfig
  const readinessLabel = readinessReady
    ? copy.agentReady
    : !deviceConnected && !hasModelConfig
      ? copy.readinessNeedsBoth
      : !deviceConnected
        ? copy.readinessNeedsDevice
        : copy.readinessNeedsModel
  const runningLabel =
    runningStep && runningStep > 0
      ? copy.agentRunningStep(runningStep)
      : copy.agentRunningStatus
  const modelChip = modelLabel?.trim() || copy.noModel

  return (
    <header className={isAgentRunning ? 'topbar topbar-running' : 'topbar'}>
      <div className="topbar-brand">
        <img
          alt="WebDroid Agent logo"
          className="app-logo"
          src="/webdroid-agent-logo.svg"
        />
        <div className="topbar-brand-copy">
          <h1 aria-label="WebDroid Agent">WebDroid<span> Agent</span></h1>
          {onReopenSetup && (
            <button type="button" className="brand-setup-link" onClick={onReopenSetup} aria-label={copy.setupQuickStart} title={copy.reopenSetup} />
          )}
        </div>
        <span className="topbar-product-tag">v{__APP_VERSION__}</span>
      </div>

      <div className="command-center" aria-label={copy.readinessStatus}>
        {isAgentRunning ? (
          <div className="run-strip" role="status">
            <LoaderCircle size={15} className="spin" aria-hidden="true" />
            <span className="run-strip-label">{runStopping ? copy.stopRunPending : runPausing ? copy.pauseRunPending : runningLabel}</span>
            {onPauseRun ? (
              <Button
                variant="secondary"
                size="sm"
                className="run-strip-pause"
                disabled={runPausing || runStopping}
                title={runPausing ? copy.pauseRunPendingHint : undefined}
                aria-label={runPausing ? copy.pauseRunPending : copy.pauseRun}
                onClick={onPauseRun}
              >
                {runPausing ? (
                  <LoaderCircle size={12} className="spin" aria-hidden="true" />
                ) : (
                  <Pause size={12} aria-hidden="true" />
                )}
                <span>{runPausing ? copy.pauseRunPending : copy.pauseRun}</span>
              </Button>
            ) : null}
            {onStopRun ? (
              <Button
                variant="danger"
                size="sm"
                className="run-strip-stop"
                disabled={runStopping}
                aria-label={runStopping ? copy.stopRunPending : copy.stopRun}
                onClick={onStopRun}
              >
                <IconStop size={12} />
                <span>{runStopping ? copy.stopRunPending : copy.stopRun}</span>
              </Button>
            ) : null}
          </div>
        ) : readinessReady ? (
          <div className="command-meta">
            <span className="status ok readiness-pill" title={copy.agentReady}>
              <CheckCircle2 size={15} aria-hidden="true" />
              <span className="status-label">{copy.agentReady}</span>
            </span>
            <button
              type="button"
              className="model-chip"
              title={modelChip}
              onClick={onOpenConfig}
            >
              <span className="model-chip-label">{modelChip}</span>
            </button>
          </div>
        ) : onReadinessClick ? (
          <button
            type="button"
            className="status readiness-pill readiness-action"
            title={readinessLabel}
            onClick={onReadinessClick}
          >
            <span className="status-label">{readinessLabel}</span>
          </button>
        ) : null}
      </div>

      <div className="topbar-actions">
        {onTools && <Button variant="ghost" className="studio-trigger" aria-label={toolsLabel} title={toolsLabel}
          aria-haspopup="dialog" aria-expanded={toolsOpen} onClick={onTools}>
          <LayoutGrid size={18} aria-hidden="true"/><span className="topbar-button-label">{toolsLabel}</span>
        </Button>}
        <Button
          variant="ghost"
          aria-expanded={isInspectOpen}
          aria-haspopup="dialog"
          aria-label={isInspectOpen ? copy.closeInspect : copy.openInspect}
          title={latestLogTitle ? `${copy.inspect}: ${latestLogTitle}` : copy.inspect}
          onClick={onOpenInspect}
          className={isInspectOpen ? 'topbar-icon active' : 'topbar-icon'}
        >
          <ScrollText size={18} aria-hidden="true" />
          <span className="topbar-button-label">{copy.runLog}</span>
        </Button>
        <Button
          variant="ghost"
          aria-expanded={isConfigOpen}
          aria-haspopup="dialog"
          aria-label={isConfigOpen ? copy.closeConfigurationPanel : copy.openConfigurationPanel}
          title={copy.configurationPanel}
          onClick={onOpenConfig}
          className={isConfigOpen ? 'topbar-icon topbar-config active' : 'topbar-icon topbar-config'}
        >
          <SlidersHorizontal size={18} aria-hidden="true" />
          <span className="topbar-button-label">{copy.configurationPanel}</span>
        </Button>
        <Button
          variant={isTutorialOpen ? 'secondary' : 'ghost'}
          title={copy.tutorial}
          aria-controls="tutorial-panel"
          aria-expanded={isTutorialOpen}
          aria-label={tutorialButtonLabel}
          onClick={onToggleTutorial}
          className="topbar-tutorial topbar-button"
        >
          <BookOpen size={18} aria-hidden="true" />
          <span className="topbar-button-label">{copy.tutorial}</span>
        </Button>
        <span className="topbar-divider" aria-hidden="true" />
        {onToggleTheme && (
          <IconButton className="theme-switch" title={copy.toggleAppearance} aria-label={copy.toggleAppearance} onClick={onToggleTheme}>
            <Moon size={19} aria-hidden="true" />
            <Sun size={19} aria-hidden="true" />
          </IconButton>
        )}
        <IconButton
          size="md"
          aria-expanded={isSettingsOpen}
          aria-haspopup="dialog"
          aria-label={copy.settings}
          title={copy.settings}
          onClick={onOpenSettings}
          className="settings-button"
        >
          <SettingsIcon size={19} aria-hidden="true" />
        </IconButton>
      </div>
    </header>
  )
}
