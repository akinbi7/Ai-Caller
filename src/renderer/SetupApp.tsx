import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  CloudSettings,
  GapItem,
  GapsResult,
  LibraryDoc,
  ScheduledCall,
  SessionRecord,
  SettingsState,
} from '../shared/ipc'
import AddDocModal from './AddDocModal'
import CloudApiSettings from './CloudApiSettings'
import ScheduleForm from './ScheduleForm'

/**
 * Career workspace (setup window). A guided Resume -> Role -> Gaps flow with a
 * consistent shell: left sidebar (nav + current analysis), top bar (active-role
 * switcher), main content, and a right explanation rail. Rebuilt from the
 * wireframe; every screen says where you are and what to do next.
 */

type Section = 'gaps' | 'resumes' | 'roles' | 'calls' | 'settings'
type ModalKind = 'cv' | 'note' | 'jd'

const NAV: { id: Section; label: string; step?: string }[] = [
  { id: 'gaps', label: 'Skill gaps', step: '3' },
  { id: 'resumes', label: 'Resumes & notes', step: '1' },
  { id: 'roles', label: 'Job descriptions', step: '2' },
  { id: 'calls', label: 'Call sessions' },
  { id: 'settings', label: 'Settings' },
]

const PAGE: Record<Section, { title: string; sub: string }> = {
  gaps: {
    title: 'See how your resume fits the role',
    sub: 'Compare your primary resume with the active role. See what you already prove, the gaps worth closing, and what to add first.',
  },
  resumes: {
    title: 'Resumes & notes',
    sub: 'Keep the documents that show your experience. The primary resume is used in every analysis.',
  },
  roles: {
    title: 'Job descriptions',
    sub: 'Choose the role you want to target. The active role is compared with your primary resume.',
  },
  calls: {
    title: 'Call sessions',
    sub: 'Start your next call, schedule it ahead of time, and review past calls.',
  },
  settings: {
    title: 'Settings',
    sub: 'Choose where each AI task runs. Local models stay on this device. Cloud keys are encrypted and never shown again after you save them.',
  },
}

function fmtDate(ts: number): string {
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

function fmtWhen(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const tomorrow = new Date(now)
  tomorrow.setDate(now.getDate() + 1)
  if (d.toDateString() === now.toDateString()) return `Today ${time}`
  if (d.toDateString() === tomorrow.toDateString()) return `Tomorrow ${time}`
  return `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} ${time}`
}

function fmtRelative(ts: number): string {
  const ms = ts - Date.now()
  if (ms <= 0) return 'now'
  const mins = Math.round(ms / 60_000)
  if (mins < 60) return `in ${mins}m`
  const h = Math.floor(mins / 60)
  if (h < 24) return `in ${h}h${mins % 60 ? ` ${mins % 60}m` : ''}`
  return `in ${Math.floor(h / 24)}d`
}

function fmtDur(ms: number): string {
  const m = Math.floor(ms / 60_000)
  const s = Math.floor((ms % 60_000) / 1000)
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m ${s}s`
}

function verdictFor(pct: number): string {
  if (pct >= 75) return 'Strong match'
  if (pct >= 50) return 'Good foundation'
  if (pct >= 25) return 'Partial match'
  return 'Early days'
}

export default function SetupApp() {
  const [section, setSection] = useState<Section>('gaps')
  const [docs, setDocs] = useState<LibraryDoc[]>([])
  const [gaps, setGaps] = useState<GapsResult | null>(null)
  const [settings, setSettings] = useState<SettingsState | null>(null)
  const [cloud, setCloud] = useState<CloudSettings | null>(null)
  const [progress, setProgress] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [roleMenu, setRoleMenu] = useState(false)
  const [modal, setModal] = useState<ModalKind | null>(null)
  const [filter, setFilter] = useState<'all' | 'matched' | 'gaps'>('all')
  const [sessions, setSessions] = useState<SessionRecord[]>([])
  const [scheduled, setScheduled] = useState<ScheduledCall[]>([])
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const roleRef = useRef<HTMLDivElement>(null)

  const refresh = useMemo(
    () => async () => {
      try {
        const [list, g, s, cl, sess, sched] = await Promise.all([
          window.api.libList(),
          window.api.gapsGet(),
          window.api.settingsGet(),
          window.api.cloudSettingsGet(),
          window.api.sessionsList(),
          window.api.scheduleList(),
        ])
        setDocs(list)
        setGaps(g)
        setSettings(s)
        setCloud(cl)
        setSessions(sess)
        setScheduled(sched)
        setError(null)
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err))
      }
    },
    [],
  )

  useEffect(() => {
    void refresh()
    window.on('lib:progress', (p) =>
      setProgress(p.phase === 'done' || p.phase === 'error' ? null : p.message ? `${p.phase}: ${p.message}` : p.phase),
    )
    window.on('lib:changed', () => void refresh())
  }, [refresh])

  useEffect(() => {
    if (!roleMenu) return
    const onDown = (e: MouseEvent) => {
      if (roleRef.current && !roleRef.current.contains(e.target as Node)) setRoleMenu(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [roleMenu])

  const jds = docs.filter((d) => d.kind === 'jd')
  const resumes = docs.filter((d) => d.kind === 'cv')
  const notes = docs.filter((d) => d.kind === 'note' || d.kind === 'profile')
  const activeJd = jds.find((d) => d.active) ?? jds[0]
  const primaryResume = resumes[0]
  const hasResults = Boolean(gaps && gaps.rows.length > 0 && gaps.analyzedAt)

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const onModalDone = () => {
    const kind = modal
    setModal(null)
    void refresh()
    if (kind === 'jd') setSection('gaps')
  }

  const cloudTasks = cloud ? [cloud.stt, cloud.embeddings, cloud.llm].filter((m) => m.mode === 'cloud').length : 0

  // ---- skill-gap derived ----
  const total = gaps?.summary?.total ?? 0
  const matchedCount = gaps?.summary?.matched ?? 0
  const gapCount = (gaps?.summary?.missing ?? 0) + (gaps?.summary?.partial ?? 0)
  const pct = total ? Math.round((matchedCount / total) * 100) : 0
  const matchedRows = (gaps?.rows ?? []).filter((r) => r.status === 'matched')
  const gapRows = (gaps?.rows ?? []).filter((r) => r.status !== 'matched')
  const visibleGapRows = filter === 'matched' ? [] : filter === 'gaps' ? gapRows : gapRows
  const nextStep = gapRows.slice().sort((a, b) => rank(a) - rank(b))[0]

  function rank(r: GapItem): number {
    if (r.priority === 'high') return 0
    if (r.priority === 'medium') return 1
    return 2
  }

  return (
    <div className="ws">
      {/* ---- sidebar ---- */}
      <aside className="ws-side">
        <div className="ws-brand">
          <span className="ws-mark">MN</span>
          <span>
            <span className="ws-brand-name">Meeting Notes</span>
            <br />
            <span className="ws-brand-sub">Career workspace</span>
          </span>
        </div>

        <div className="ws-nav-label">Workspace</div>
        <nav className="ws-nav">
          {NAV.map((n) => (
            <button
              key={n.id}
              type="button"
              className="ws-navitem"
              aria-current={section === n.id ? 'page' : undefined}
              onClick={() => setSection(n.id)}
            >
              {n.label}
              {n.step && <span className="step-n">{n.step}</span>}
            </button>
          ))}
        </nav>

        <div className="ws-analysis">
          <div className="ws-analysis-title">Current analysis</div>
          <div className="ws-analysis-row">
            <span className="ws-analysis-k">Job description</span>
            <span className="ws-analysis-v">{activeJd ? activeJd.title : 'None yet'}</span>
          </div>
          <div className="ws-analysis-row">
            <span className="ws-analysis-k">Resume</span>
            <span className="ws-analysis-v">{primaryResume ? primaryResume.title : 'None yet'}</span>
          </div>
          <div className="ws-analysis-row">
            <span className="ws-analysis-k">Status</span>
            <span className="ws-analysis-v">
              {hasResults ? 'Analysis ready' : activeJd && primaryResume ? 'Ready to analyze' : 'Add a resume and role'}
            </span>
          </div>
        </div>

        <div className="ws-side-foot">
          <div className="ws-routing">
            <span className="dot" />
            {cloudTasks > 0 ? `Local + cloud · ${cloudTasks} task${cloudTasks > 1 ? 's' : ''}` : 'Local · no cloud'}
          </div>
          API keys stay on this device.
        </div>
      </aside>

      {/* ---- top bar ---- */}
      <header className="ws-top">
        <span className="ws-crumb">
          Career workspace <b>/ {PAGE[section].title}</b>
        </span>
        <span className="ws-top-spacer" />
        {jds.length > 0 && (
          <div className="role-switch" ref={roleRef}>
            <button type="button" className="role-switch-btn" onClick={() => setRoleMenu((v) => !v)} aria-expanded={roleMenu}>
              <span>
                <span className="role-switch-k">Active role</span>
                <br />
                <span className="role-switch-v">{activeJd?.title ?? 'Choose a role'}</span>
              </span>
              <span className="role-switch-caret">▾</span>
            </button>
            {roleMenu && (
              <div className="role-menu" role="menu">
                <div className="role-menu-title">Switch active role</div>
                {jds.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={d.active}
                    className="role-option"
                    onClick={() => {
                      setRoleMenu(false)
                      if (!d.active) void run(() => window.api.libSetActiveJd(d.id))
                    }}
                  >
                    <span className="role-radio" />
                    <span className="role-option-main">
                      <span className="role-option-title">
                        {d.title} {d.active && <span className="tag tag-accent">Active</span>}
                      </span>
                      <span className="role-option-src">
                        {d.company ? `${d.company} · ` : ''}
                        {d.chunks} chunks
                      </span>
                    </span>
                  </button>
                ))}
                <div className="role-menu-foot">
                  <button type="button" className="linkbtn" onClick={() => { setRoleMenu(false); setSection('roles') }}>
                    Manage job descriptions
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </header>

      {/* ---- main ---- */}
      <main className="ws-main">
        <div className="ws-page-head">
          <h1 className="ws-page-title">{PAGE[section].title}</h1>
          <p className="ws-page-sub">{PAGE[section].sub}</p>
        </div>

        {error && <div className="banner banner-error">{error}</div>}
        {progress && <div className="banner banner-busy">{progress}</div>}

        <div className="ws-body">
          <div className="ws-content">
            {section === 'gaps' && renderGaps()}
            {section === 'resumes' && renderResumes()}
            {section === 'roles' && renderRoles()}
            {section === 'calls' && renderCalls()}
            {section === 'settings' && <CloudApiSettings />}
          </div>
          <aside className="ws-rail">{renderRail()}</aside>
        </div>
      </main>

      {modal && <AddDocModal kind={modal} onClose={() => setModal(null)} onDone={onModalDone} />}
      {scheduleOpen && (
        <ScheduleForm
          jds={jds}
          onClose={() => setScheduleOpen(false)}
          onSaved={() => {
            setScheduleOpen(false)
            void refresh()
          }}
        />
      )}
    </div>
  )

  // ---- section: skill gaps ----
  function renderGaps() {
    if (!primaryResume || !activeJd) {
      return (
        <div className="empty-state">
          <h3>Add a resume and a role to begin</h3>
          <p>
            The analysis compares your primary resume with one active role. Add both and this screen will show your
            match score, the skills you already prove, and the gaps worth closing first.
          </p>
          <div className="setup-actions" style={{ marginTop: 16 }}>
            <button type="button" className="btn btn-primary" onClick={() => setModal('cv')} disabled={busy}>
              Add resume
            </button>
            <button type="button" className="btn" onClick={() => setModal('jd')} disabled={busy}>
              Add job description
            </button>
          </div>
        </div>
      )
    }

    const stepper = (
      <div className="stepper">
        <div className="step is-done">
          <span className="step-n">1</span>
          <span className="step-main">
            <span className="step-k">Resume</span>
            <span className="step-v">{primaryResume.title}</span>
          </span>
          <button type="button" className="linkbtn step-change" onClick={() => setSection('resumes')}>
            Change
          </button>
        </div>
        <div className="step is-done">
          <span className="step-n">2</span>
          <span className="step-main">
            <span className="step-k">Role</span>
            <span className="step-v">{activeJd.title}</span>
          </span>
          <button type="button" className="linkbtn step-change" onClick={() => setSection('roles')}>
            Change
          </button>
        </div>
        <div className={`step ${hasResults ? 'is-active' : ''}`}>
          <span className="step-n">3</span>
          <span className="step-main">
            <span className="step-k">Review</span>
            <span className="step-v">{hasResults ? 'Gaps' : 'Not run yet'}</span>
          </span>
        </div>
      </div>
    )

    if (!hasResults) {
      return (
        <div>
          {stepper}
          <div className="empty-state">
            <h3>Your documents are ready to compare</h3>
            <p>
              We will check <strong>{primaryResume.title}</strong> against <strong>{activeJd.title}</strong>. You will
              see what your resume already proves, what is missing, and what to add first.
            </p>
            <div className="empty-outcomes">
              <span className="empty-outcome">
                <b>Matched skills</b>
                <span>What your resume already proves.</span>
              </span>
              <span className="empty-outcome">
                <b>Gaps to address</b>
                <span>Requirements with little or no evidence.</span>
              </span>
              <span className="empty-outcome">
                <b>Next step</b>
                <span>The one change that helps most.</span>
              </span>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => void run(() => window.api.gapsAnalyze())} disabled={busy}>
              {busy ? 'Analyzing…' : 'Analyze now'}
            </button>
            <div className="field-note" style={{ marginTop: 8 }}>Runs in this app · about 10 seconds.</div>
          </div>
        </div>
      )
    }

    return (
      <div>
        {stepper}
        <div className="match-hero">
          <div className="match-ring" style={{ '--pct': pct } as React.CSSProperties}>
            <span>{pct}%</span>
          </div>
          <div className="match-copy">
            <div className="match-verdict">{verdictFor(pct)}</div>
            <div className="match-sub">
              Your resume shows {matchedCount} of {total} key requirements for {gaps?.jdTitle}. Based on{' '}
              {primaryResume.chunks} chunks from your resume and {activeJd.chunks} from the role.
            </div>
            <div className="match-counts">
              <span>{matchedCount} matched</span>
              <span>{gapCount} gaps</span>
              <span>{total} requirements</span>
            </div>
          </div>
          <div className="match-actions">
            <button type="button" className="btn btn-sm" onClick={() => void run(() => window.api.gapsAnalyze())} disabled={busy}>
              Re-analyze
            </button>
          </div>
        </div>

        <div className="filterbar" role="group" aria-label="Filter results">
          {(['all', 'matched', 'gaps'] as const).map((f) => (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}>
              {f === 'all' ? 'All' : f === 'matched' ? 'Matched' : 'Gaps'}
            </button>
          ))}
        </div>

        <div className="gap-cols">
          {filter !== 'gaps' && (
            <div>
              <div className="col-head">
                <h3>Matched skills</h3>
                <span className="count">{matchedRows.length}</span>
                <span className="sub">Evidence found in your resume</span>
              </div>
              <div className="skill-list">
                {matchedRows.map((r, i) => (
                  <div className="skill-item" key={i}>
                    <span className="tick">✓</span>
                    <span className="skill-item-main">
                      <span className="skill-item-name">{r.requirement}</span>
                      <span className="skill-item-meta">
                        {r.frequency ? `Mentioned ${r.frequency}× in the role` : 'Evidence found in your resume'}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {filter !== 'matched' && (
            <div>
              <div className="col-head">
                <h3>Gaps to address</h3>
                <span className="count">{gapRows.length}</span>
                <span className="sub">Little or no evidence yet</span>
              </div>
              <div className="gap-list">
                {visibleGapRows.map((r, i) => (
                  <div className="gap-item" key={i}>
                    <div className="gap-item-top">
                      {r.priority && (
                        <span className={`tag ${r.priority === 'high' ? 'tag-danger' : r.priority === 'medium' ? 'tag-warn' : ''}`}>
                          {r.priority[0].toUpperCase() + r.priority.slice(1)} priority
                        </span>
                      )}
                      <span className="gap-item-name">{r.requirement}</span>
                    </div>
                    {r.action && <div className="gap-item-action">{r.action}</div>}
                    <div className="gap-item-meta">
                      {r.frequency ? `Appears ${r.frequency}× in the role · ` : ''}
                      {r.status === 'missing' ? 'Not found in your resume' : 'Partly shown in your resume'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {nextStep && (
          <div className="next-step">
            <span className="next-step-k">Do this first</span>
            <span className="next-step-v">{nextStep.action ?? nextStep.requirement}</span>
          </div>
        )}
      </div>
    )
  }

  // ---- section: resumes & notes ----
  function renderResumes() {
    return (
      <div>
        <div className="list-toolbar">
          <button type="button" className="btn btn-primary" onClick={() => setModal('cv')} disabled={busy}>
            Add resume
          </button>
          <button type="button" className="btn" onClick={() => setModal('note')} disabled={busy}>
            Add notes
          </button>
        </div>

        <div className="doc-group">
          <div className="doc-group-head">
            <h3>Resumes</h3>
            <span className="count">{resumes.length}</span>
            <span className="sub">The primary resume is marked with a star. You can change it at any time.</span>
          </div>
          {resumes.length === 0 ? (
            <div className="empty-card">
              <h4>No resume yet</h4>
              <p>Add your main resume — it is the evidence compared against the active role.</p>
              <button type="button" className="btn btn-sm btn-primary" onClick={() => setModal('cv')} disabled={busy}>
                Add resume
              </button>
            </div>
          ) : (
            resumes.map((d, i) => (
              <div className={`doc-row ${i === 0 ? 'is-primary' : ''}`} key={d.id}>
                <span className="doc-radio" />
                <span className="doc-main">
                  <span className="doc-title">
                    {d.title} {i === 0 && <span className="tag tag-accent">Primary resume</span>}
                  </span>
                  <span className="doc-meta">
                    {d.chunks} chunks · Added {fmtDate(d.ingestedAt)}
                  </span>
                </span>
                <span className="doc-actions">
                  <button type="button" className="iconbtn" title="Re-ingest" onClick={() => void run(() => window.api.libReingest(d.id))} disabled={busy}>
                    ↻
                  </button>
                  <button type="button" className="iconbtn" title="Remove" onClick={() => void run(() => window.api.libRemove(d.id))} disabled={busy}>
                    ✕
                  </button>
                </span>
              </div>
            ))
          )}
          <div className="dropstrip">
            <span>Drop a resume here, or choose a file to index it on this device.</span>
            <span className="spacer" />
            <button type="button" className="btn btn-sm" onClick={() => setModal('cv')} disabled={busy}>
              Browse files
            </button>
          </div>
        </div>

        <div className="doc-group">
          <div className="doc-group-head">
            <h3>Supporting notes</h3>
            <span className="count">{notes.length}</span>
            <span className="sub">Optional. Add project notes, wins, or feedback to strengthen the evidence.</span>
          </div>
          {notes.length === 0 ? (
            <div className="empty-card">
              <h4>No supporting notes yet</h4>
              <p>Add optional context such as project notes, results, or feedback. Notes count as extra evidence.</p>
              <button type="button" className="btn btn-sm" onClick={() => setModal('note')} disabled={busy}>
                Add notes
              </button>
            </div>
          ) : (
            notes.map((d) => (
              <div className="doc-row" key={d.id}>
                <span className="doc-main">
                  <span className="doc-title">{d.title}</span>
                  <span className="doc-meta">
                    {d.chunks} chunks · Added {fmtDate(d.ingestedAt)}
                  </span>
                </span>
                <span className="doc-actions">
                  <button type="button" className="iconbtn" title="Re-ingest" onClick={() => void run(() => window.api.libReingest(d.id))} disabled={busy}>
                    ↻
                  </button>
                  <button type="button" className="iconbtn" title="Remove" onClick={() => void run(() => window.api.libRemove(d.id))} disabled={busy}>
                    ✕
                  </button>
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    )
  }

  // ---- section: job descriptions ----
  function renderRoles() {
    return (
      <div>
        <div className="list-toolbar">
          <span className="muted" style={{ fontSize: 'var(--t-sm)' }}>
            Select one role to compare with your resume. Only the active role is used.
          </span>
          <span className="spacer" />
          <button type="button" className="btn btn-primary" onClick={() => setModal('jd')} disabled={busy}>
            Add job description
          </button>
        </div>

        {jds.length === 0 ? (
          <div className="empty-card">
            <h4>No roles saved yet</h4>
            <p>Add a job description to target. The role you add becomes active so you can analyze it right away.</p>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => setModal('jd')} disabled={busy}>
              Add job description
            </button>
          </div>
        ) : (
          jds.map((d) => (
            <div className={`doc-row ${d.active ? 'is-active' : ''}`} key={d.id}>
              <span className="doc-radio" />
              <span className="doc-main">
                <span className="doc-title">
                  {d.title} {d.active && <span className="tag tag-accent">Active role</span>}
                </span>
                <span className="doc-meta">
                  {d.company ? `${d.company} · ` : ''}
                  {d.chunks} chunks · Added {fmtDate(d.ingestedAt)}
                </span>
              </span>
              <span className="doc-actions">
                {!d.active && (
                  <button type="button" className="btn btn-sm" onClick={() => void run(() => window.api.libSetActiveJd(d.id))} disabled={busy}>
                    Use this role
                  </button>
                )}
                <button type="button" className="iconbtn" title="Re-ingest" onClick={() => void run(() => window.api.libReingest(d.id))} disabled={busy}>
                  ↻
                </button>
                <button type="button" className="iconbtn" title="Remove" onClick={() => void run(() => window.api.libRemove(d.id))} disabled={busy}>
                  ✕
                </button>
              </span>
            </div>
          ))
        )}
        <div className="field-note" style={{ marginTop: 12 }}>
          Adding a role makes it active, so the next step is always a fresh analysis.
        </div>
      </div>
    )
  }

  function startScheduled(c: ScheduledCall) {
    void run(async () => {
      if (c.jdId) await window.api.libSetActiveJd(c.jdId)
      await window.api.startMeeting()
    })
  }

  // ---- section: call sessions ----
  function renderCalls() {
    return (
      <div>
        <div className="list-toolbar">
          <button type="button" className="btn btn-primary" onClick={() => void window.api.startMeeting()}>
            Start meeting
          </button>
          <button type="button" className="btn" onClick={() => setScheduleOpen(true)} disabled={busy}>
            Schedule a call
          </button>
        </div>

        <div className="doc-group">
          <div className="doc-group-head">
            <h3>Upcoming</h3>
            <span className="count">{scheduled.length}</span>
            <span className="sub">Scheduled calls — start them when the time comes.</span>
          </div>
          {scheduled.length === 0 ? (
            <div className="empty-card">
              <h4>Nothing scheduled</h4>
              <p>Schedule your next call ahead of time. Meeting Notes will remind you while it is running.</p>
              <button type="button" className="btn btn-sm" onClick={() => setScheduleOpen(true)}>
                Schedule a call
              </button>
            </div>
          ) : (
            scheduled.map((c) => (
              <div className="doc-row" key={c.id}>
                <span className="doc-main">
                  <span className="doc-title">
                    {c.title}
                    {c.scheduledAt > Date.now() && c.scheduledAt - Date.now() < 3_600_000 && (
                      <span className="tag tag-accent">Soon</span>
                    )}
                  </span>
                  <span className="doc-meta">
                    {fmtWhen(c.scheduledAt)} · {fmtRelative(c.scheduledAt)}
                    {c.note ? ` · ${c.note}` : ''}
                  </span>
                </span>
                <span className="doc-actions">
                  <button type="button" className="btn btn-sm" onClick={() => startScheduled(c)} disabled={busy}>
                    Start
                  </button>
                  <button
                    type="button"
                    className="iconbtn"
                    title="Remove"
                    onClick={() => void run(() => window.api.scheduleRemove(c.id))}
                    disabled={busy}
                  >
                    ✕
                  </button>
                </span>
              </div>
            ))
          )}
        </div>

        <div className="doc-group">
          <div className="doc-group-head">
            <h3>Past calls</h3>
            <span className="count">{sessions.length}</span>
            <span className="sub">Every session is recorded on this device — counts only, never audio.</span>
          </div>
          {sessions.length === 0 ? (
            <div className="empty-card">
              <h4>No calls yet</h4>
              <p>Start a meeting and it will appear here afterwards with its length and counts.</p>
            </div>
          ) : (
            sessions.map((s) => (
              <div className="doc-row" key={s.id}>
                <span className="doc-main">
                  <span className="doc-title">{s.jdTitle ?? 'Call'}</span>
                  <span className="doc-meta">
                    {new Date(s.startedAt).toLocaleString()} ·{' '}
                    {s.endedAt ? fmtDur(s.endedAt - s.startedAt) : 'in progress'} · {s.lines} lines · {s.answers}{' '}
                    answers
                  </span>
                </span>
                <span className="doc-actions">
                  <button
                    type="button"
                    className="iconbtn"
                    title="Remove"
                    onClick={() => void run(() => window.api.sessionsRemove(s.id))}
                    disabled={busy}
                  >
                    ✕
                  </button>
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    )
  }

  // ---- right rail (per section) ----
  function renderRail() {
    if (section === 'gaps') {
      return (
        <>
          <div className="rail-card">
            <div className="rail-title">Documents compared</div>
            <div className="rail-row">
              <span className="rail-k">Resume</span>
              <span className="rail-v">{primaryResume ? `${primaryResume.title} · ${primaryResume.chunks} chunks` : 'None'}</span>
            </div>
            <div className="rail-row">
              <span className="rail-k">Compared with</span>
              <span className="rail-v">{activeJd ? `${activeJd.title} · ${activeJd.chunks} chunks` : 'None'}</span>
            </div>
            <div className="rail-row">
              <span className="rail-k">Last analysis</span>
              <span className="rail-v">{gaps?.analyzedAt ? new Date(gaps.analyzedAt).toLocaleString() : 'Not run yet'}</span>
            </div>
            <div className="rail-row">
              <span className="rail-k">Embedding model</span>
              <span className="rail-v">{settings?.embeddingModelName ?? '—'}</span>
            </div>
          </div>
          <div className="rail-card">
            <div className="rail-title">How to read this</div>
            <ul className="rail-list">
              <li>
                <b>Matched</b> means your resume already shows evidence for the skill.
              </li>
              <li>
                <b>Gaps</b> are ideas to add. They are not failures.
              </li>
              <li>
                <b>Next step</b> is the first change that will help most.
              </li>
            </ul>
          </div>
        </>
      )
    }
    if (section === 'resumes') {
      return (
        <>
          <div className="rail-card">
            <div className="rail-title">What goes where</div>
            <ul className="rail-list">
              <li>
                <b>Resume</b> — your main evidence. The primary resume is compared with the active role.
              </li>
              <li>
                <b>Supporting notes</b> — extra proof: project details, results, or feedback.
              </li>
              <li>
                <b>Job descriptions</b> — what you want to be matched against. Keep one role active.
              </li>
            </ul>
          </div>
          <div className="rail-card">
            <div className="rail-title">Chunks, in plain words</div>
            <ul className="rail-list">
              <li>A chunk is a short passage from a document. The app searches chunks to find evidence.</li>
              <li>The count shows how much text the app can search.</li>
            </ul>
          </div>
        </>
      )
    }
    if (section === 'roles') {
      return (
        <>
          <div className="rail-card">
            <div className="rail-title">How active roles work</div>
            <ul className="rail-list">
              <li>
                <b>Add the role</b> — paste the job description or upload a file.
              </li>
              <li>
                <b>Make it active</b> — the filled circle marks the role used for your analysis.
              </li>
              <li>
                <b>Run the analysis</b> — compare the active role with your primary resume.
              </li>
            </ul>
          </div>
          <div className="rail-card">
            <div className="rail-title">One role at a time</div>
            <ul className="rail-list">
              <li>Switching the active role clears the last result, so you never read an old match by mistake.</li>
            </ul>
          </div>
        </>
      )
    }
    if (section === 'calls') {
      return (
        <>
          <div className="rail-card">
            <div className="rail-title">How this works</div>
            <ul className="rail-list">
              <li>
                <b>Start meeting</b> opens the live card. When you end it, the call is recorded here.
              </li>
              <li>
                <b>Schedule</b> a call ahead — you will get a reminder while the app is running.
              </li>
              <li>Starting a scheduled call makes its role active, so the analysis is ready for it.</li>
            </ul>
          </div>
          <div className="rail-card">
            <div className="rail-title">Private by design</div>
            <ul className="rail-list">
              <li>Past calls keep counts only — length, transcript lines, and answers — never audio.</li>
              <li>Everything stays on this device.</li>
            </ul>
          </div>
        </>
      )
    }
    // settings
    const label = (m: { mode: string }) => (m.mode === 'cloud' ? 'Cloud' : 'Local')
    return (
      <>
        <div className="rail-card">
          <div className="rail-title">Current setup</div>
          <div className="rail-row">
            <span className="rail-k">Speech to text</span>
            <span className="rail-v">{cloud ? label(cloud.stt) : '—'}</span>
          </div>
          <div className="rail-row">
            <span className="rail-k">Embeddings</span>
            <span className="rail-v">{cloud ? label(cloud.embeddings) : '—'}</span>
          </div>
          <div className="rail-row">
            <span className="rail-k">Answers</span>
            <span className="rail-v">{cloud ? label(cloud.llm) : '—'}</span>
          </div>
          <div className="field-note" style={{ marginTop: 8 }}>
            {cloudTasks} of 3 tasks use a cloud API. {3 - cloudTasks} run on this device.
          </div>
        </div>
        <div className="rail-card">
          <div className="rail-title">Private by design</div>
          <ul className="rail-list">
            <li>Keys are encrypted with Windows built-in protection (DPAPI).</li>
            <li>Keys are never stored in plain text or added to logs.</li>
            <li>If a cloud call fails, the app tries the local model.</li>
            <li>Local tasks never leave this device.</li>
          </ul>
        </div>
      </>
    )
  }
}
