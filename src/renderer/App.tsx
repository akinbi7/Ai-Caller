import { useEffect, useRef, useState } from 'react'
import type { AnswerCard, Capabilities, ConnStatus, GapItem, PipelineStatus, SessionState, TranscriptLine, VadState } from '../shared/ipc'
import SetupApp from './SetupApp'

/**
 * Overlay card: status pill, live transcript, answer card, gap panel,
 * opacity slider, click-through pin. Dark theme, system font, 120 ms fade only.
 */
function OverlayApp() {
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [status, setStatus] = useState<ConnStatus>('standby')
  const [lines, setLines] = useState<TranscriptLine[]>([])
  const [answer, setAnswer] = useState<AnswerCard | null>(null)
  const [gap, setGap] = useState<GapItem[]>([])
  const [gapOpen, setGapOpen] = useState(false)
  const [clickThrough, setClickThrough] = useState(false)
  const [opacity, setOpacity] = useState(0.96)
  const [visible, setVisible] = useState(false)
  const [vad, setVad] = useState<VadState>({ them: false, me: false })
  const [pipeStatus, setPipeStatus] = useState<PipelineStatus>('stopped')
  const [session, setSession] = useState<SessionState>('idle')
  const transcriptRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.api.capabilities().then(setCaps)
    // 120 ms fade-in on first paint.
    const t = window.setTimeout(() => setVisible(true), 20)
    return () => window.clearTimeout(t)
  }, [])

  useEffect(() => {
    window.on('transcript:update', setLines)
    window.on('status:change', setStatus)
    window.on('answer:delta', setAnswer)
    window.on('answer:done', setAnswer)
    window.on('gap:update', setGap)
    window.on('overlay:clickthrough', setClickThrough)
    window.on('vad:state', setVad)
    window.on('pipeline:status', setPipeStatus)
    window.on('session:state', setSession)
    // Pull current state now that listeners are registered — main's
    // did-finish-load resync can fire before this effect subscribes, which
    // would otherwise leave the pipetag stuck on its default 'stopped'.
    void window.api.getState().then((s) => {
      setPipeStatus(s.pipelineStatus)
      setVad(s.vadState)
      if (s.transcript.length) setLines(s.transcript)
    })
    void window.api.sessionGet().then(setSession)
  }, [])

  // Auto-follow transcript.
  useEffect(() => {
    const el = transcriptRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines])

  const statusClass =
    status === 'live' ? 'pill live' : status === 'reconnecting' ? 'pill reconnecting' : status === 'offline' ? 'pill offline' : 'pill standby'

  return (
    <div className={`card ${visible ? 'shown' : ''} ${clickThrough ? 'passthrough' : ''}`} style={{ opacity }}>
      {/* Drag grip / title bar */}
      <div className="grip">
        <span className="title">{APP_TITLE_PLACEHOLDER}</span>
        <span className={statusClass}>{statusLabel(status)}</span>
        <button
          className="iconbtn"
          title="Open setup (library, skill gaps, settings)"
          onClick={() => void window.api.openSetup()}
        >
          ⚙
        </button>
        <button
          className="iconbtn"
          title={clickThrough ? 'Click-through ON (Ctrl+Shift+X)' : 'Click-through OFF (Ctrl+Shift+X)'}
          onClick={() => void window.api.setClickThrough(!clickThrough)}
        >
          {clickThrough ? '⇱' : '⇱'}
        </button>
      </div>

      {/* M6: session lifecycle — capture + answering only while LIVE */}
      <div className="sessionbar">
        <span className={`sessiondot ${session}`} />
        <span className="sessionlabel">{sessionLabel(session)}</span>
        <span className="sessionspacer" />
        {(session === 'idle' || session === 'ended') && (
          <button className="sessionbtn" onClick={() => void window.api.sessionStart()}>
            ▶ Start
          </button>
        )}
        {session === 'live' && (
          <>
            <button className="sessionbtn" onClick={() => void window.api.sessionPause()}>
              ⏸ Pause
            </button>
            <button className="sessionbtn" onClick={() => void window.api.sessionEnd()}>
              ■ End
          </button>
          </>
        )}
        {session === 'paused' && (
          <>
            <button className="sessionbtn" onClick={() => void window.api.sessionResume()}>
              ▶ Resume
            </button>
            <button className="sessionbtn" onClick={() => void window.api.sessionEnd()}>
              ■ End
            </button>
          </>
        )}
      </div>

      {/* M2: live voice-activity indicators */}
      <div className="vadbar">
        <span
          className={`vadind them ${vad.them ? 'on' : ''}`}
          title="Interviewer audio (loopback capture)"
        >
          <span className="dot" />
          THEM
        </span>
        {caps?.interviewerOnly === false && (
          <span
            className={`vadind me ${vad.me ? 'on' : ''}`}
            title="Your microphone"
          >
            <span className="dot" />
            YOU
          </span>
        )}
        <span className={`pipetag ${pipeStatus}`}>{pipelineLabel(pipeStatus)}</span>
      </div>

      {caps && !caps.sidecar.exists && (
        <div className="warn">
          AudioTap.exe not found at {caps.sidecar.exePath}. Run scripts\build-sidecar.ps1, then restart.
        </div>
      )}

      {caps && !caps.stt.available && (
        <div className="warn">Local speech-to-text unavailable: {caps.stt.reason}</div>
      )}

      {caps && !caps.contentProtectionSupported && (
        <div className="warn">
          Windows build {caps.osBuild} &lt; 19041: screen capture will show a black rectangle instead of
          full exclusion. Upgrade to Windows 10 2004+ for true invisibility.
        </div>
      )}

      {/* Live transcript */}
      <div className="transcript" ref={transcriptRef}>
        {lines.length === 0 && <div className="empty">Transcript appears here during a session.</div>}
        {lines.map((l) => (
          <div key={l.id} className={`line ${l.source} ${l.final ? 'final' : 'interim'}`}>
            <span className="who">{l.source === 'them' ? 'Interviewer' : 'You'}</span>
            <span className="text">{l.text}</span>
          </div>
        ))}
      </div>

      {/* Answer card */}
      {answer && (
        <div className="answer">
          <div className="answer-q">{answer.question}</div>
          <ul>
            {answer.bullets.map((b, i) => (
              <li key={i}>{b}</li>
            ))}
          </ul>
          {!answer.done && <span className="caret">▍</span>}
        </div>
      )}

      {/* Gap panel toggle */}
      {gap.length > 0 && (
        <>
          <button className="gaptoggle" onClick={() => setGapOpen(!gapOpen)}>
            {gapOpen ? '▾' : '▸'} JD gaps ({gap.filter((g) => g.status !== 'matched').length})
          </button>
          {gapOpen && (
            <div className="gappanel">
              {gap.map((g, i) => (
                <div key={i} className={`gapitem ${g.status}`}>
                  <span className="badge">{g.status}</span> {g.requirement}
                  {g.bridge && <div className="bridge">{g.bridge}</div>}
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* Footer: opacity */}
      <div className="footer">
        <label className="opacity">
          opacity
          <input
            type="range"
            min={20}
            max={100}
            value={Math.round(opacity * 100)}
            onChange={(e) => {
              const v = Number(e.target.value) / 100
              setOpacity(v)
              void window.api.setOpacity(v)
            }}
          />
        </label>
        <span className="hint">Ctrl+Shift+Space panic · Ctrl+Alt+P pause/resume</span>
      </div>
    </div>
  )
}

const APP_TITLE_PLACEHOLDER = 'Meeting Notes'

/** Route by window: the setup window loads the same bundle with ?win=setup. */
export default function App() {
  const isSetup = new URLSearchParams(window.location.search).get('win') === 'setup'
  return isSetup ? <SetupApp /> : <OverlayApp />
}

function sessionLabel(s: SessionState): string {
  switch (s) {
    case 'live':
      return 'LIVE — listening'
    case 'paused':
      return 'Paused'
    case 'ended':
      return 'Ended'
    default:
      return 'Idle — not listening'
  }
}

function pipelineLabel(s: PipelineStatus): string {
  switch (s) {
    case 'listening':
      return '● listening'
    case 'reconnecting':
      return '◌ reconnecting'
    case 'offline':
      return '○ offline'
    default:
      return '◌ stopped'
  }
}

function statusLabel(s: ConnStatus): string {
  switch (s) {
    case 'live':
      return '● live'
    case 'reconnecting':
      return '◌ reconnecting'
    case 'offline':
      return '○ offline'
    default:
      return '◌ standby'
  }
}
