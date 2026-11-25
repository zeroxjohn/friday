// Agent steps: a list of what an agent did, each step with its state, a rail that fills in as steps finish, and the
// running step's latest log lines. Rebuilt in React and plain CSS (styles/agent.css, "agent steps") from Kokonut UI's
// "AI Loading State" (https://kokonutui.com/docs/ai/ai-loading, registry https://kokonutui.com/r/ai-loading.json,
// v2.0.0), MIT License, Copyright (c) kokonutui (https://github.com/kokonut-labs/kokonutui). Its timing is kept, all
// on its ease-out cubic-bezier(0.23, 1, 0.32, 1) (--fd-ease-out): an icon that changes cross-fades from a 2px blur in
// 180 ms; the check draws itself in 300 ms after 50 ms; the rail fills in 500 ms; a 1.6 s brightness wave runs through
// the running label, 50 ms per letter; a step's time fades in over 200 ms; the log shows three 24 px lines and scrolls
// up in 300 ms. Its framer-motion and Tailwind are gone, and the colours are friday's tokens.
import { useEffect, useRef } from 'react'
import { formatStepTime, type Step, type StepStatus } from './steps'

const LINE = 24
const VISIBLE_LINES = 3

/** steps: in order. onOpen: a subagent's step is a button that opens its log. */
export function AgentSteps({ steps, onOpen }: { steps: Step[]; onOpen?: (runId: string) => void }) {
  return (
    <ol className="as-list">
      {steps.map((step, i) => <StepRow key={step.id} step={step} last={i === steps.length - 1} onOpen={onOpen} />)}
    </ol>
  )
}

function StepRow({ step, last, onOpen }: { step: Step; last: boolean; onOpen?: (runId: string) => void }) {
  // an icon that was there when the row mounted does not animate in; only a change of status does
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true }, [])
  const label = step.status === 'running'
    ? <><span className="as-sr">{step.label}</span><span aria-hidden="true"><WaveText text={step.label} /></span></>
    : step.label
  const head = (
    <>
      <span className="as-label" data-morph={step.runId ? 'agent:' + step.runId : undefined} title={step.label}>{label}</span>
      {step.ms !== null && step.status !== 'running' && <span className="as-time">{formatStepTime(step.ms)}</span>}
    </>
  )
  return (
    <li className="as-step" data-status={step.status}>
      {!last && <span className="as-rail" aria-hidden="true"><span className="as-rail-fill" /></span>}
      <StepIcon key={step.status} status={step.status} animate={mounted.current} />
      <div className="as-body">
        {step.runId && onOpen
          ? <button type="button" className="as-head as-open" onClick={() => onOpen(step.runId!)} aria-label={'Open the log of ' + step.label.replace(/^Started subagent /, '')}>{head}</button>
          : <div className="as-head">{head}</div>}
        {step.status === 'running' && step.detail && step.detail.length > 0 && <StepLog lines={step.detail} />}
      </div>
    </li>
  )
}

function StepIcon({ status, animate }: { status: StepStatus; animate: boolean }) {
  return (
    <span className="as-icon" data-animate={animate || undefined} aria-hidden="true">
      {status === 'pending' && <span className="as-dot" />}
      {status === 'running' && (
        <svg className="as-spin" viewBox="0 0 16 16" fill="none">
          <circle className="as-spin-track" cx="8" cy="8" r="6.25" strokeWidth="1.5" />
          <path d="M8 1.75a6.25 6.25 0 0 1 6.25 6.25" stroke="currentColor" strokeLinecap="round" strokeWidth="1.5" />
        </svg>
      )}
      {status === 'done' && (
        <svg viewBox="0 0 16 16" fill="none">
          <path className="as-check" pathLength={1} d="M3.5 8.5 6.5 11.5 12.5 4.5" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.75" />
        </svg>
      )}
      {status === 'error' && (
        <svg viewBox="0 0 16 16" fill="none">
          <path d="M4.5 4.5l7 7m0-7-7 7" stroke="currentColor" strokeLinecap="round" strokeWidth="1.75" />
        </svg>
      )}
    </span>
  )
}

/** A soft brightness wave through the running label's letters. */
export function WaveText({ text }: { text: string }) {
  return <>{Array.from(text).map((ch, i) => <span key={i} className="as-wave" style={{ animationDelay: i * 0.05 + 's' }}>{ch}</span>)}</>
}

/** The running step's latest lines, scrolling up as new ones arrive. */
function StepLog({ lines }: { lines: string[] }) {
  const offset = Math.max(0, lines.length - VISIBLE_LINES)
  return (
    <div className="as-log" aria-hidden="true" data-masked={lines.length > VISIBLE_LINES - 1 || undefined} style={{ height: LINE * Math.min(lines.length, VISIBLE_LINES) }}>
      <div className="as-log-lines" style={{ transform: 'translateY(' + -offset * LINE + 'px)' }}>
        {lines.map((line, i) => (
          <div key={i + '-' + line} className="as-log-line"><span className="as-log-n">{i + 1}</span><span className="as-log-text">{line}</span></div>
        ))}
      </div>
    </div>
  )
}
