import { ChevronDown, Hand, MessageSquare, SlidersHorizontal, Usb, X } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import type { AppCopy } from '../lib/appCopy'
import { useOverlayLayer } from '../hooks/useOverlayLayer'
import '../styles/tutorial-panel.css'

type TutorialPanelProps = {
  copy: AppCopy
  onClose: () => void
}

const stepIcons = [Usb, SlidersHorizontal, MessageSquare, Hand]

export function TutorialPanel({ copy, onClose }: TutorialPanelProps) {
  const panelRef = useRef<HTMLElement | null>(null)
  function closeTutorial() {
    if (panelRef.current?.contains(document.activeElement)) {
      document.querySelector<HTMLButtonElement>('[aria-controls="tutorial-panel"]')?.focus({ preventScroll: true })
    }
    onClose()
  }
  useOverlayLayer(true, closeTutorial)

  // Scroll anchoring can otherwise leave the new inline panel above the viewport.
  useLayoutEffect(() => {
    document.documentElement.scrollTop = 0
    panelRef.current?.focus({ preventScroll: true })
  }, [])

  return (
    <section
      id="tutorial-panel"
      className="tutorial-panel"
      aria-label={copy.tutorial}
      ref={panelRef}
      tabIndex={-1}
    >
      <div className="tutorial-header">
        <div>
          <p className="eyebrow">{copy.tutorial}</p>
          <h2>{copy.tutorialTitle}</h2>
          <p>{copy.tutorialIntro}</p>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={copy.closeTutorial}
          title={copy.closeTutorial}
          onClick={closeTutorial}
        >
          <X size={16} />
        </button>
      </div>

      <ol className="tutorial-steps">
        {copy.tutorialSteps.map((step, index) => {
          const Icon = stepIcons[index] ?? MessageSquare
          return (
            <li key={step.title}>
              <h3>
                <Icon size={20} aria-hidden="true" />
                {step.title}
                <span className="tutorial-step-number" aria-hidden="true">
                  {String(index + 1).padStart(2, '0')}
                </span>
              </h3>
              <p>{step.body}</p>
            </li>
          )
        })}
      </ol>

      <div className="tutorial-notes">
        <h3>{copy.tutorialNotesTitle}</h3>
        <ul>
          {copy.tutorialNotes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      </div>

      <div className="tutorial-faq">
        <h3>{copy.tutorialFaqTitle}</h3>
        <div className="tutorial-faq-list">
          {copy.tutorialFaqItems.map((item, index) => (
            <details key={item.question} open={index === 0}>
              <summary>
                {item.question}
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <p>{item.answer}</p>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}
