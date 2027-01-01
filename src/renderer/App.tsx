import { useEffect, useRef, useState } from 'react'
import type {
  AnswerCard,
  Capabilities,
  PipelineStatus,
  SessionState,
  TranscriptLine,
  VadState,
} from '../shared/ipc'
import SetupApp from './SetupApp'
import SnipApp from './SnipApp'

/**
 * Live overlay (dark): two lanes — live transcript left, stacked cue-card answer
 * feed right — plus a close button that collapses the card into a dock. The dock
 * keeps the session running and retains the answers; reopen or end from there.
 * Hotkeys: Ctrl+Alt+A answer, Ctrl+Alt+P pause/resume, Ctrl+Shift+Space hide,
 * Ctrl+Shift+X click-through.
 */

function fmtClock(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function fmtElapsed(ms: number): string {
  const s = Math.floor(ms / 1000)
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(m)}:${p(sec)}` : `${p(m)}:${p(sec)}`
}

function OverlayApp() {
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [lines, setLines] = useState<TranscriptLine[]>([])
  const [answers, setAnswers] = useState<AnswerCard[]>([])
  const [sttWarn, setSttWarn] = useState('')
  const [clickThrough, setClickThrough] = useState(false)
  const [vad, setVad] = useState<VadState>({ them: false, me: false })
  const [pipeStatus, setPipeStatus] = useState<PipelineStatus>('stopped')
  const [session, setSession] = useState<SessionState>('idle')
  const [docked, setDocked] = useState(false)
  const [role, setRole] = useState<string | null>(null)
  const [elapsed, setElapsed] = useState(0)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const answersRef = useRef<HTMLDivElement>(null)
  const liveSinceRef = useRef<number | null>(null)

  // Stack Q&A blocks: a new question appends; re-answering the same question
  // (shorter/expand/cache) updates its block in place. Previous answers remain.
  const upsertAnswer = (card: AnswerCard) => {
    setAnswers((prev) => {
      const idx = prev.findIndex((a) => a.question === card.question)
      if (idx >= 0) {
        const next = prev.slice()
        next[idx] = card
        return next
      }
      return [...prev, card]
    })
  }

  const refreshRole = () => {
    void window.api.libList().then((list) => {
      const jd = list.find((d) => d.kind === 'jd' && d.active) ?? list.find((d) => d.kind === 'jd')
      setRole(jd ? jd.title : null)
    })
  }

  useEffect(() => {
    document.body.classList.add('ov-window')
    void window.api.capabilities().then(setCaps)
    refreshRole()
    return () => document.body.classList.remove('ov-window')
  }, [])

  useEffect(() => {
    window.on('transcript:update', setLines)
    window.on('answer:delta', upsertAnswer)
    window.on('answer:done', upsertAnswer)
    window.on('stt:warning', setSttWarn)
    window.on('overlay:clickthrough', setClickThrough)
    window.on('vad:state', setVad)
    window.on('pipeline:status', setPipeStatus)
    window.on('session:state', setSession)
    window.on('overlay:docked', setDocked)
    window.on('lib:changed', refreshRole)
    // Pull current state now that listeners are registered — main's
    // did-finish-load resync can fire before this effect subscribes, which
    // would otherwise leave the view stuck on its defaults.
    void window.api.getState().then((s) => {
      setPipeStatus(s.pipelineStatus)
      setVad(s.vadState)
      setDocked(s.overlayDocked)
      if (s.transcript.length) setLines(s.transcript)
    })
    void window.api.sessionGet().then(setSession)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Session clock: starts on first live; resets on ended/idle; keeps counting
  // across pauses (wall-clock session time).
  useEffect(() => {
    if (session === 'live' && liveSinceRef.current == null) liveSinceRef.current = Date.now()
    if (session === 'ended' || session === 'idle') {
      liveSinceRef.current = null
      setElapsed(0)
    }
  }, [session])
  useEffect(() => {
    const t = window.setInterval(() => {
      if (liveSinceRef.current != null) setElapsed(Date.now() - liveSinceRef.current)
    }, 1000)
    return () => window.clearInterval(t)
  }, [])

  // Auto-follow both lanes (also after undocking, when the lanes remount).
  useEffect(() => {
    const el = transcriptRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines, docked])
  useEffect(() => {
    const el = answersRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [answers, docked])

  const setDock = (v: boolean) => {
    setDocked(v)
    void window.api.setDocked(v)
  }

  const warn = sttWarn
    ? `Cloud transcription failed — using local (less accurate): ${sttWarn}`
    : caps && !caps.sidecar.exists
      ? `AudioTap.exe not found at ${caps.sidecar.exePath}. Run scripts\\build-sidecar.ps1, then restart.`
      : caps && !caps.stt.available
        ? `Local speech-to-text unavailable: ${caps.stt.reason ?? 'unknown reason'}`
        : caps && !caps.contentProtectionSupported
          ? `Windows build ${caps.osBuild} < 19041: screen capture will show a black rectangle instead of full exclusion.`
          : ''

  const statusMeta =
    session === 'live'
      ? { cls: 'is-live', label: 'Live' }
      : session === 'paused'
        ? { cls: 'is-paused', label: 'Paused' }
        : session === 'ended'
          ? { cls: '', label: 'Ended' }
          : { cls: '', label: 'Idle' }

  const pipeNote =
    pipeStatus === 'listening'
      ? vad.them || vad.me
        ? 'hearing audio'
        : 'listening'
      : pipeStatus === 'reconnecting'
        ? 'reconnecting…'
        : pipeStatus === 'offline'
          ? 'offline'
          : 'stopped'

  // ---- closed-state dock: still running, answers kept, reopen or end ----
  if (docked) {
    return (
      <div className="overlay-root">
        <div className="dock">
          <div className="dock-head">
            <span className="dock-title">Meeting Notes</span>
            {session === 'live' ? (
              <span className="dock-still">
                <span className="live-dot" /> Still listening
              </span>
            ) : (
              <span className="dock-still" style={{ color: 'var(--text-faint)' }}>
                {session === 'paused' ? 'Paused' : session === 'ended' ? 'Call ended' : 'Not running'}
              </span>
            )}
          </div>
          <div className="dock-lead">
            {session === 'live'
              ? 'The card is closed but the call keeps running. Answers stay here until you go back to it.'
              : session === 'paused'
                ? 'The call is paused. Go back to the card to resume, or end the call here.'
                : session === 'ended'
                  ? 'The call has ended. Go back to the card to review it.'
                  : 'No call is running. Go back to the card to start one.'}
          </div>
          <div className="dock-stats">
            <span className="dock-stat">
              <b>{lines.length}</b>
              <span>Lines kept</span>
            </span>
            <span className="dock-stat">
              <b>{answers.length}</b>
              <span>Answers kept</span>
            </span>
            <span className="dock-stat">
              <b>{fmtElapsed(elapsed)}</b>
              <span>Elapsed</span>
            </span>
          </div>
          {answers.length > 0 && (
            <div className="dock-kept">
              {answers.slice(-4).map((a, i) => (
                <div className="dock-kept-row" key={a.id || a.question}>
                  <span className="n">{Math.max(1, answers.length - 4) + i + 1}</span>
                  <span className="q">{a.question}</span>
                </div>
              ))}
            </div>
          )}
          <div className="dock-actions">
            <button type="button" className="btn btn-primary" onClick={() => setDock(false)}>
              Back to call
            </button>
            <button type="button" className="btn" onClick={() => void window.api.endSessionAndReturn()}>
              End call
            </button>
          </div>
        </div>
      </div>
    )
  }

  // ---- full card: two lanes ----
  return (
    <div className="overlay-root">
      <div className="ov">
        <div className="ov-top">
          <span className={`ov-status ${statusMeta.cls}`}>
            <span className="live-dot" />
            {statusMeta.label}
          </span>
          <span className="ov-timer">{fmtElapsed(elapsed)}</span>
          {role && <span className="ov-role">{role}</span>}
          <span className="ov-top-spacer" />
          <button
            type="button"
            className="ov-topbtn"
            title="Capture a screenshot and answer what it shows (Ctrl+Alt+S)"
            aria-label="Capture screenshot and answer"
            onClick={() => void window.api.answerScreenshot()}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
              <circle cx="12" cy="13" r="4" />
            </svg>
          </button>
          <button
            type="button"
            className="ov-topbtn"
            title={clickThrough ? 'Click-through ON (Ctrl+Shift+X)' : 'Click-through OFF (Ctrl+Shift+X)'}
            style={
              clickThrough
                ? { background: 'var(--accent-soft)', borderColor: 'var(--accent-line)', color: 'var(--accent)' }
                : undefined
            }
            onClick={() => void window.api.setClickThrough(!clickThrough)}
          >
            ⇱
          </button>
          {(session === 'idle' || session === 'ended') && (
            <button type="button" className="ov-topbtn" onClick={() => void window.api.sessionStart()}>
              Start
            </button>
          )}
          {session === 'live' && (
            <button
              type="button"
              className="ov-topbtn"
              title="Answer the latest question (Ctrl+Alt+A)"
              onClick={() => void window.api.answerNow()}
            >
              Answer
            </button>
          )}
          {session === 'live' && (
            <button
              type="button"
              className="ov-topbtn"
              title="Pause (Ctrl+Alt+P)"
              onClick={() => void window.api.sessionPause()}
            >
              Pause
            </button>
          )}
          {session === 'paused' && (
            <button
              type="button"
              className="ov-topbtn"
              title="Resume (Ctrl+Alt+P)"
              onClick={() => void window.api.sessionResume()}
            >
              Resume
            </button>
          )}
          {(session === 'live' || session === 'paused') && (
            <button type="button" className="ov-topbtn danger" onClick={() => void window.api.sessionEnd()}>
              End
            </button>
          )}
          <button
            type="button"
            className="ov-close"
            title="Close card — it docks and the session keeps running"
            onClick={() => setDock(true)}
          >
            ✕
          </button>
        </div>

        {warn && (
          <div
            className="no-drag"
            style={{
              padding: '6px 16px',
              fontSize: 'var(--t-xs)',
              lineHeight: 1.45,
              background: 'var(--danger-soft)',
              color: 'var(--danger)',
              borderBottom: '1px solid var(--danger-line)',
              flex: '0 0 auto',
            }}
          >
            {warn}
          </div>
        )}

        <div className="ov-lanes">
          <div className="ov-lane">
            <div className="ov-lane-head">
              <span className="ov-lane-title">Transcript</span>
              <span className="ov-lane-sub">{pipeNote}</span>
            </div>
            <div className="ov-lane-body no-drag" ref={transcriptRef}>
              {lines.length === 0 && (
                <div className="ov-feed-empty">
                  Transcript appears here while the session runs. Start the session and the interviewer’s
                  speech will be written here.
                </div>
              )}
              {lines.map((l) => (
                <div key={l.id} className={`ov-line ${l.final ? '' : 'interim'}`}>
                  <div className="ov-line-meta">
                    <span className={`ov-line-who ${l.source === 'me' ? 'me' : ''}`}>
                      {l.source === 'them' ? 'Interviewer' : 'You'}
                    </span>
                    <span className="ov-line-time">{fmtClock(l.ts)}</span>
                  </div>
                  <div className="ov-line-text">{l.text}</div>
                </div>
              ))}
              <div className="ov-listening">
                {session === 'live'
                  ? vad.them || vad.me
                    ? '● Audio detected'
                    : '○ Listening…'
                  : session === 'paused'
                    ? 'Session paused'
                    : 'Session not running'}
              </div>
            </div>
          </div>

          <div className="ov-lane">
            <div className="ov-lane-head">
              <span className="ov-lane-title">Answers</span>
              <span className="ov-lane-sub">{answers.length > 0 ? `${answers.length} kept` : 'cue cards'}</span>
            </div>
            <div className="ov-lane-body no-drag" ref={answersRef}>
              {answers.length === 0 ? (
                <div className="ov-feed-empty">
                  Cue-card answers appear here as questions come up. Press Ctrl+Alt+A to answer the latest
                  question now.
                </div>
              ) : (
                answers.map((a, i) => {
                  const latest = i === answers.length - 1
                  return (
                    <div className={`ov-answer ${latest ? 'is-latest' : ''}`} key={a.id || a.question}>
                      {a.image && <img className="ov-shot" src={a.image} alt="Captured screenshot" />}
                      <div className="ov-answer-head">
                        <span className="ov-answer-tag">{latest ? 'Latest' : `Answer ${i + 1}`}</span>
                        <button
                          type="button"
                          className="ov-copy"
                          title="Copy this answer"
                          onClick={() =>
                            void navigator.clipboard.writeText(
                              `Q: ${a.question}\n${a.bullets.map((b) => `• ${b}`).join('\n')}`,
                            )
                          }
                        >
                          Copy
                        </button>
                      </div>
                      <div className="ov-answer-q">“{a.question}”</div>
                      <ul>
                        {a.bullets.map((b, j) => (
                          <li key={j}>{b}</li>
                        ))}
                      </ul>
                      {!a.done && <span className="ov-caret">▍</span>}
                    </div>
                  )
                })
              )}
            </div>
          </div>
        </div>

        <div className="ov-foot">
          <button
            type="button"
            className="ov-topbtn"
            style={{ padding: '3px 9px' }}
            onClick={() => void window.api.openSetup()}
          >
            Setup
          </button>
          <span className="hk">
            <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>A</kbd> Answer
          </span>
          <span className="hk">
            <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>S</kbd> Shot
          </span>
          <span className="hk">
            <kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>P</kbd> Pause
          </span>
          <span className="hk">
            <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>Space</kbd> Hide
          </span>
        </div>
      </div>
    </div>
  )
}

/** Route by window: the setup window loads the same bundle with ?win=setup. */
export default function App() {
  const win = new URLSearchParams(window.location.search).get('win')
  if (win === 'setup') return <SetupApp />
  if (win === 'snip') return <SnipApp />
  return <OverlayApp />
}
