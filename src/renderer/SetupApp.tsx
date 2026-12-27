import { useEffect, useMemo, useState } from 'react'
import type { Capabilities, CloudSettings, DocKind, GapsResult, LibProgress, LibraryDoc, SettingsState } from '../shared/ipc'
import CloudApiSettings from './CloudApiSettings'

/**
 * M4 setup window: library management (Add CV / Add job description),
 * skill-gap analysis, and settings. Rendered instead of the overlay when the
 * window is opened with ?win=setup. Normal (non-stealth) window - used during
 * prep, closed before interviews.
 */

type Section = 'start' | 'cv' | 'jd' | 'gaps' | 'settings'

const KIND_LABEL: Record<DocKind, string> = {
  cv: 'CV',
  jd: 'JD',
  note: 'NOTES',
  profile: 'PROFILE',
}

const LANGUAGES = ['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'pl', 'tr', 'zh', 'ja']

export default function SetupApp() {
  const [section, setSection] = useState<Section>('start')
  const [docs, setDocs] = useState<LibraryDoc[]>([])
  const [gaps, setGaps] = useState<GapsResult | null>(null)
  const [settings, setSettings] = useState<SettingsState | null>(null)
  const [caps, setCaps] = useState<Capabilities | null>(null)
  const [cloud, setCloud] = useState<CloudSettings | null>(null)
  const [progress, setProgress] = useState<LibProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useMemo(
    () => async () => {
      try {
        const [list, g, s, c, cl] = await Promise.all([
          window.api.libList(),
          window.api.gapsGet(),
          window.api.settingsGet(),
          window.api.capabilities(),
          window.api.cloudSettingsGet(),
        ])
        setDocs(list)
        setGaps(g)
        setSettings(s)
        setCaps(c)
        setCloud(cl)
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    },
    [],
  )

  useEffect(() => {
    void refresh()
    window.on('lib:progress', setProgress)
    window.on('lib:changed', () => void refresh())
  }, [refresh])

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
      await refresh()
    }
  }

  const jds = docs.filter((d) => d.kind === 'jd')
  const cvDocs = docs.filter((d) => d.kind === 'cv' || d.kind === 'note' || d.kind === 'profile')

  const navBtn = (s: Section, label: string) => (
    <button
      key={s}
      className={`setup-navbtn ${section === s ? 'active' : ''}`}
      onClick={() => setSection(s)}
    >
      {label}
    </button>
  )

  return (
    <div className="setup-root">
      <nav className="setup-nav">
        <div className="setup-nav-title">LIBRARY</div>
        {navBtn('start', '◉ Get started')}
        {navBtn('cv', '＋ Add CV')}
        {navBtn('jd', '＋ Add job description')}
        {navBtn('gaps', '◧ Skill gaps')}
        {navBtn('settings', '⚙ Settings')}
        <div className="setup-nav-divider" />
        <div className="setup-nav-title">DOCUMENTS</div>
        <div className="setup-nav-docs">
          {docs.length === 0 && <div className="setup-nav-empty">nothing indexed yet</div>}
          {docs.map((d) => (
            <div key={d.id} className="setup-nav-doc" title={d.title}>
              <span className={`setup-kind setup-kind-${d.kind}`}>{KIND_LABEL[d.kind]}</span>
              <span className="setup-nav-doc-title">{d.title}</span>
              <span className="setup-nav-doc-chunks">{d.chunks}c</span>
            </div>
          ))}
        </div>
        <div className="setup-nav-foot">
          <div className="setup-local">● local — no cloud</div>
          {settings && (
            <div className="setup-models">
              {settings.whisperModel.split('/').pop()} · {settings.embeddingModel}
            </div>
          )}
        </div>
      </nav>

      <main className="setup-main">
        <header className="setup-header">
          <h1>
            {section === 'start' && 'Get started'}
            {section === 'cv' && 'Add CV & documents'}
            {section === 'jd' && 'Add job description'}
            {section === 'gaps' && 'Skill gaps'}
            {section === 'settings' && 'Settings'}
          </h1>
          {busy && <span className="setup-busy">working…</span>}
        </header>

        {error && <div className="setup-error">{error}</div>}
        {progress && progress.phase !== 'done' && (
          <div className="setup-progress">
            {progress.phase}
            {progress.total != null ? ` ${progress.done ?? 0}/${progress.total}` : ''}
            {progress.message ? ` — ${progress.message}` : ''}
          </div>
        )}

        {section === 'start' && (
          <OnboardingView
            cvCount={cvDocs.length}
            jdCount={jds.length}
            settings={settings}
            caps={caps}
            cloud={cloud}
            onNav={setSection}
          />
        )}

        {section === 'cv' && (
          <>
            <p className="setup-hint">
              Add your CV/resume, supporting notes, and an optional profile card. Documents are
              indexed locally (chunks + embeddings) and used as evidence for skill-gap analysis.
              The profile card is always prepended to answer context in later milestones.
            </p>
            <div className="setup-actions">
              <button
                className="setup-btn primary"
                disabled={busy}
                onClick={() => void run(() => window.api.libAdd('cv'))}
              >
                ＋ Add CV
              </button>
              <button
                className="setup-btn"
                disabled={busy}
                onClick={() => void run(() => window.api.libAdd('note'))}
              >
                ＋ Add notes
              </button>
            </div>
            <DocList
              docs={cvDocs}
              onRemove={(id) => void run(() => window.api.libRemove(id))}
              onReingest={(id) => void run(() => window.api.libReingest(id))}
            />
          </>
        )}

        {section === 'jd' && (
          <>
            <p className="setup-hint">
              Job descriptions power the skill-gap analysis. Several JDs can be stored; the active
              one (◎) is analyzed. Adding a JD triggers analysis automatically.
            </p>
            <div className="setup-actions">
              <button
                className="setup-btn primary"
                disabled={busy}
                onClick={() => void run(() => window.api.libAdd('jd'))}
              >
                ＋ Add job description
              </button>
            </div>
            <DocList
              docs={jds}
              onRemove={(id) => void run(() => window.api.libRemove(id))}
              onReingest={(id) => void run(() => window.api.libReingest(id))}
              onActivate={(id) => void run(() => window.api.libSetActiveJd(id))}
            />
          </>
        )}

        {section === 'gaps' && (
          <GapsView
            gaps={gaps}
            jds={jds}
            busy={busy}
            onAnalyze={() => void run(() => window.api.gapsAnalyze())}
            onSetJd={(id) => void run(() => window.api.libSetActiveJd(id))}
          />
        )}

        {section === 'settings' && settings && (
          <SettingsView settings={settings} onChange={(patch) => void run(() => window.api.settingsSet(patch))} />
        )}
      </main>
    </div>
  )
}

function OnboardingView(props: {
  cvCount: number
  jdCount: number
  settings: SettingsState | null
  caps: Capabilities | null
  cloud: CloudSettings | null
  onNav: (s: Section) => void
}) {
  const { cvCount, jdCount, settings, caps, cloud, onNav } = props
  const cloudDone = cloud ? [cloud.stt, cloud.embeddings, cloud.llm].some((c) => c.mode === 'cloud') : false
  const embedReady = (settings?.embeddingModels.length ?? 0) > 0
  const checks = caps
    ? [
        { label: 'Audio capture (sidecar)', ok: caps.sidecar.running },
        { label: 'Voice detection (VAD)', ok: caps.vadReady },
        { label: 'Speech-to-text (Whisper)', ok: caps.stt.available },
        { label: 'Embeddings model', ok: embedReady },
        { label: 'Interviewer audio device', ok: caps.loopbackDevicePresent },
      ]
    : []
  const ready = checks.length > 0 && checks.every((c) => c.ok)
  return (
    <div className="onboard">
      <div className="onboard-welcome">
        <h2>Private interview copilot</h2>
        <p className="setup-hint">
          Listens only to the <strong>interviewer</strong>, detects their questions, and streams{' '}
          <strong>cue-card answers</strong> grounded in your CV — in an overlay invisible to
          screen share. Runs on-device by default; cloud APIs are optional. Your panic hotkey
          (Ctrl+Shift+Space) hides everything instantly.
        </p>
      </div>

      <div className="onboard-block">
        <div className="onboard-block-title">Get set up</div>
        <ChecklistItem
          done={cvCount > 0}
          label="Add your CV (plus optional notes / profile card)"
          actionLabel="Add CV"
          onClick={() => onNav('cv')}
        />
        <ChecklistItem
          done={jdCount > 0}
          label="Add a job description (drives gap analysis)"
          actionLabel="Add JD"
          onClick={() => onNav('jd')}
        />
        <ChecklistItem
          done={cloudDone}
          label="Connect a cloud provider (Groq, OpenAI, …)"
          actionLabel="Settings"
          onClick={() => onNav('settings')}
          optional
        />
      </div>

      <div className="onboard-block">
        <div className="onboard-block-title">
          System check
          {caps && (
            <span className={ready ? 'onboard-ready' : 'onboard-warn'}>
              {ready ? '✓ ready' : 'incomplete'}
            </span>
          )}
        </div>
        {checks.length === 0 && <div className="setup-hint">Checking…</div>}
        {checks.map((c) => (
          <div className="onboard-check" key={c.label}>
            <span className={c.ok ? 'onboard-ok' : 'onboard-bad'}>{c.ok ? '✓' : '✗'}</span>
            <span>{c.label}</span>
          </div>
        ))}
        {caps && !caps.stt.available && (
          <div className="setup-hint">
            Whisper unavailable: {caps.stt.reason ?? 'unknown'}. Run scripts\fetch-whisper.ps1.
          </div>
        )}
        {caps && !embedReady && (
          <div className="setup-hint">Embedding model missing — run scripts\fetch-embedder.ps1.</div>
        )}
      </div>

      <div className="onboard-block">
        <div className="onboard-block-title">How it works</div>
        <p className="setup-hint">
          Start a session from the overlay. The <strong>THEM</strong> dot lights up when the
          interviewer speaks; when they ask a real question, a cue-card answer streams in.
          Pause/resume with Ctrl+Alt+P.
        </p>
      </div>
    </div>
  )
}

function ChecklistItem(props: {
  done: boolean
  label: string
  actionLabel: string
  onClick: () => void
  optional?: boolean
}) {
  const { done, label, actionLabel, onClick, optional } = props
  return (
    <div className="onboard-item">
      <span className={done ? 'onboard-ok' : 'onboard-todo'}>{done ? '✓' : '○'}</span>
      <span className="onboard-item-label">
        {label}
        {optional && <em className="onboard-optional">optional</em>}
      </span>
      {!done && (
        <button className="setup-btn small" onClick={onClick}>
          {actionLabel}
        </button>
      )}
    </div>
  )
}

function DocList(props: {
  docs: LibraryDoc[]
  onRemove: (id: number) => void
  onReingest: (id: number) => void
  onActivate?: (id: number) => void
}) {
  const { docs, onRemove, onReingest, onActivate } = props
  if (!docs.length) return <div className="setup-empty">No documents indexed yet.</div>
  return (
    <div className="setup-doclist">
      {docs.map((d) => (
        <div key={d.id} className="setup-docrow">
          <span className={`setup-kind setup-kind-${d.kind}`}>{KIND_LABEL[d.kind]}</span>
          <span className="setup-doc-title">{d.title}</span>
          {d.kind === 'jd' && d.active && <span className="setup-active-badge">active</span>}
          <span className="setup-doc-meta">
            {d.chunks} chunks · {new Date(d.ingestedAt).toLocaleDateString()}
          </span>
          <span className="setup-doc-actions">
            {d.kind === 'jd' && !d.active && onActivate && (
              <button className="iconbtn" title="Use for gap analysis" onClick={() => onActivate(d.id)}>
                ◎
              </button>
            )}
            <button className="iconbtn" title="Re-ingest" onClick={() => onReingest(d.id)}>
              ↻
            </button>
            <button className="iconbtn" title="Remove" onClick={() => onRemove(d.id)}>
              ✕
            </button>
          </span>
        </div>
      ))}
    </div>
  )
}

function GapsView(props: {
  gaps: GapsResult | null
  jds: LibraryDoc[]
  busy: boolean
  onAnalyze: () => void
  onSetJd: (id: number) => void
}) {
  const { gaps, jds, busy, onAnalyze, onSetJd } = props
  if (!jds.length) {
    return (
      <div className="setup-empty">
        Add a job description first — gap analysis matches its requirements against your CV and
        notes.
      </div>
    )
  }
  const summary = gaps?.summary ?? null
  const pct = (n: number) => (summary && summary.total ? `${(n / summary.total) * 100}%` : '0%')
  return (
    <>
      <div className="setup-gaps-toolbar">
        <select
          className="setup-select"
          value={gaps?.jdId ?? ''}
          onChange={(e) => onSetJd(Number(e.target.value))}
          disabled={busy}
        >
          {jds.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
              {d.active ? ' (active)' : ''}
            </option>
          ))}
        </select>
        <button className="setup-btn primary" disabled={busy} onClick={onAnalyze}>
          ↻ Re-analyze
        </button>
        {gaps?.analyzedAt && (
          <span className="setup-gaps-time">analyzed {new Date(gaps.analyzedAt).toLocaleTimeString()}</span>
        )}
      </div>

      {summary ? (
        <>
          <div className="setup-coverage-bar">
            <div className="seg matched" style={{ width: pct(summary.matched) }} />
            <div className="seg partial" style={{ width: pct(summary.partial) }} />
            <div className="seg missing" style={{ width: pct(summary.missing) }} />
          </div>
          <div className="setup-coverage-labels">
            <span className="matched">{summary.matched} matched</span>
            <span className="partial">{summary.partial} partial</span>
            <span className="missing">{summary.missing} missing</span>
            <span className="total">{summary.total} requirements</span>
          </div>
          <div className="setup-gaprows">
            {gaps!.rows.map((r, i) => (
              <div key={i} className={`setup-gaprow ${r.status}`}>
                <span className={`setup-gapbadge ${r.status}`}>{r.status.toUpperCase()}</span>
                <div className="setup-gaptext">
                  <div className="setup-gapreq">{r.requirement}</div>
                  {r.bridge && <div className="setup-gapbridge">{r.bridge}</div>}
                </div>
              </div>
            ))}
          </div>
          <p className="setup-hint">
            Similarity-based (local MiniLM embeddings) — a starting point, not gospel. M5 will
            upgrade bridges to generated talking points.
          </p>
        </>
      ) : (
        <div className="setup-empty">
          {gaps && gaps.jdId != null
            ? 'No requirements extracted from this JD yet — press Re-analyze.'
            : 'Press Re-analyze to run gap analysis.'}
        </div>
      )}
    </>
  )
}

function SettingsView(props: {
  settings: SettingsState
  onChange: (patch: Partial<Pick<SettingsState, 'whisperModel' | 'embeddingModel' | 'language' | 'overlayOpacity'>>) => void
}) {
  const { settings, onChange } = props
  const whisperCurrent = settings.whisperModel.replace(/^models\//, '')
  return (
    <div className="setup-settings">
      <CloudApiSettings />
      <div className="setup-field">
        <label>Whisper STT model</label>
        {settings.whisperModels.length ? (
          <select
            className="setup-select"
            value={whisperCurrent}
            onChange={(e) => onChange({ whisperModel: `models/${e.target.value}` })}
          >
            {settings.whisperModels.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        ) : (
          <div className="setup-hint">
            No models found — run <code>scripts\fetch-whisper.ps1</code>.
          </div>
        )}
        <div className="setup-field-note">
          tiny.en is fast; small/medium are more accurate but slower. Takes effect on the next
          utterance.
        </div>
      </div>

      <div className="setup-field">
        <label>Embedding model</label>
        {settings.embeddingModels.length ? (
          <select
            className="setup-select"
            value={settings.embeddingModel}
            onChange={(e) => onChange({ embeddingModel: e.target.value })}
          >
            {settings.embeddingModels.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        ) : (
          <div className="setup-hint">
            Not fetched — run <code>scripts\fetch-embedder.ps1</code>.
          </div>
        )}
        <div className="setup-field-note">{settings.embeddingModelName}</div>
      </div>

      <div className="setup-field">
        <label>Transcription language</label>
        <select
          className="setup-select"
          value={settings.language}
          onChange={(e) => onChange({ language: e.target.value })}
        >
          {LANGUAGES.map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </select>
        <div className="setup-field-note">*.en models only transcribe English.</div>
      </div>

      <div className="setup-field">
        <label>Overlay opacity</label>
        <input
          type="range"
          min={20}
          max={100}
          value={Math.round(settings.overlayOpacity * 100)}
          onChange={(e) => onChange({ overlayOpacity: Number(e.target.value) / 100 })}
        />
      </div>

      <div className="setup-field">
        <label>Library folder</label>
        <div className="setup-path">{settings.libraryPath}</div>
      </div>

      <div className="setup-field">
        <label>Privacy & version</label>
        <div className="setup-field-note">
          Everything runs locally: no API keys, no telemetry, documents never leave this machine.
          v{settings.version}
        </div>
      </div>
    </div>
  )
}
