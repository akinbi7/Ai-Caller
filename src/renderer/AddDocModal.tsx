import { useEffect, useRef, useState } from 'react'

/**
 * The one shared "add a document" dialog from the wireframe: resumes, notes, and
 * job descriptions use the same shell — only the title, helper text, fields, and
 * submit label change. Two input modes (upload / paste); a new role becomes
 * active so the next step is a fresh analysis.
 */

type Kind = 'cv' | 'note' | 'jd'

const KIND_META: Record<
  Kind,
  { title: string; blurb: string; defaultMode: 'upload' | 'paste'; submit: string; sideEffect: string; pastePlaceholder: string }
> = {
  cv: {
    title: 'Add a resume',
    blurb: 'Upload a file or paste the text. Your primary resume is compared against the active role.',
    defaultMode: 'upload',
    submit: 'Add resume',
    sideEffect: 'Mark one resume as primary in the library at any time.',
    pastePlaceholder: 'Paste your resume text…',
  },
  note: {
    title: 'Add supporting notes',
    blurb: 'Project notes, wins, or feedback. Notes count as extra evidence in your analysis.',
    defaultMode: 'paste',
    submit: 'Add notes',
    sideEffect: 'Notes are optional — add them when they strengthen the evidence.',
    pastePlaceholder: 'Paste project notes, results, or feedback…',
  },
  jd: {
    title: 'Add a job description',
    blurb: 'Paste the role details or upload a file. The new role becomes active so you can analyze it next.',
    defaultMode: 'paste',
    submit: 'Add role & continue',
    sideEffect: 'New roles become active so you can analyze them right away.',
    pastePlaceholder:
      'Paste the job description…\n\nWe are looking for a Product Designer to lead discovery, build reusable patterns, and improve activation across our onboarding flow.',
  },
}

const ACCEPT = '.md,.markdown,.txt,.pdf'
const MAX_BYTES = 10 * 1024 * 1024

export default function AddDocModal(props: { kind: Kind; onClose: () => void; onDone: () => void }) {
  const meta = KIND_META[props.kind]
  const [mode, setMode] = useState<'upload' | 'paste'>(meta.defaultMode)
  const [title, setTitle] = useState('')
  const [company, setCompany] = useState('')
  const [text, setText] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const onCloseRef = useRef(props.onClose)
  onCloseRef.current = props.onClose

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const pickFile = (f: File | null) => {
    setError(null)
    if (!f) {
      setFile(null)
      return
    }
    if (f.size > MAX_BYTES) {
      setFile(null)
      setError('That file is over 10 MB. Try a smaller export, or paste the text instead.')
      return
    }
    setFile(f)
    if (!title.trim()) setTitle(f.name.replace(/\.[^.]+$/, ''))
  }

  const submit = async () => {
    setError(null)
    const t = title.trim()
    if (mode === 'paste') {
      if (!t) return setError('Add a short title so you can find this later.')
      if (!text.trim()) return setError('Paste the text to index.')
    } else if (!file) {
      return setError('Choose a file to upload.')
    }
    setBusy(true)
    try {
      if (mode === 'upload' && file) {
        const buf = await file.arrayBuffer()
        await window.api.libAddFile(
          props.kind,
          { title: t || undefined, company: company.trim() || undefined },
          file.name,
          buf,
        )
      } else {
        await window.api.libAddText(props.kind, { title: t, company: company.trim() || undefined, text })
      }
      props.onDone()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
      setBusy(false)
    }
  }

  return (
    <div
      className="modal-scrim"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose()
      }}
    >
      <div className="modal no-drag" role="dialog" aria-modal="true" aria-label={meta.title}>
        <div className="modal-head">
          <h2>{meta.title}</h2>
          <p>{meta.blurb}</p>
        </div>

        <div className="mode-seg" role="group" aria-label="Input mode">
          <button type="button" aria-pressed={mode === 'upload'} onClick={() => setMode('upload')}>
            Upload file
          </button>
          <button type="button" aria-pressed={mode === 'paste'} onClick={() => setMode('paste')}>
            Paste text
          </button>
        </div>

        <div className="modal-fields">
          {mode === 'upload' ? (
            <div
              className="upload-zone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                pickFile(e.dataTransfer.files?.[0] ?? null)
              }}
            >
              <p>Markdown, TXT, or PDF up to 10 MB. Drag a file here, or choose one.</p>
              <input
                ref={fileRef}
                type="file"
                accept={ACCEPT}
                hidden
                onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
              />
              <button type="button" className="btn" onClick={() => fileRef.current?.click()}>
                {file ? 'Choose a different file' : 'Browse files'}
              </button>
              {file && (
                <p className="field-note" style={{ marginTop: 10 }}>
                  Selected: {file.name}
                </p>
              )}
            </div>
          ) : (
            <div>
              <label className="field-label" htmlFor="doc-text">
                Paste the text
              </label>
              <textarea
                id="doc-text"
                className="textarea"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={meta.pastePlaceholder}
              />
              <div className="field-note">Text is split into passages and indexed on this device.</div>
            </div>
          )}

          <div className="modal-field-row">
            <div>
              <label className="field-label" htmlFor="doc-title">
                Title {mode === 'paste' ? '(required)' : '(optional)'}
              </label>
              <input
                id="doc-title"
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={mode === 'upload' ? 'Filled from the file name' : 'Senior Product Designer'}
              />
            </div>
            {props.kind === 'jd' && (
              <div>
                <label className="field-label" htmlFor="doc-company">
                  Company (optional)
                </label>
                <input
                  id="doc-company"
                  className="input"
                  value={company}
                  onChange={(e) => setCompany(e.target.value)}
                  placeholder="Northstar Labs"
                />
              </div>
            )}
          </div>
        </div>

        {error && <div className="modal-err">{error}</div>}

        <div className="modal-foot">
          <span className="side-effect">{meta.sideEffect}</span>
          <button type="button" className="btn" onClick={props.onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? 'Adding…' : meta.submit}
          </button>
        </div>
      </div>
    </div>
  )
}