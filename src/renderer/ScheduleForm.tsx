import { useState } from 'react'
import type { LibraryDoc } from '../shared/ipc'

/** Schedule-a-call dialog for the Call sessions section. */
export default function ScheduleForm(props: { jds: LibraryDoc[]; onClose: () => void; onSaved: () => void }) {
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  const [title, setTitle] = useState('')
  const [jdId, setJdId] = useState('')
  const [date, setDate] = useState(
    `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`,
  )
  const [time, setTime] = useState('10:00')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const submit = async () => {
    setError(null)
    const role = props.jds.find((j) => String(j.id) === jdId)
    const t = title.trim() || role?.title || ''
    if (!t) return setError('Add a title, or pick the role this call is for.')
    const at = new Date(`${date}T${time}`).getTime()
    if (!Number.isFinite(at)) return setError('Pick a valid date and time.')
    if (at < Date.now() - 60_000) return setError('That time is in the past — pick a future one.')
    setBusy(true)
    try {
      await window.api.scheduleAdd({
        title: t,
        jdId: role ? role.id : null,
        scheduledAt: at,
        note: note.trim() || undefined,
      })
      props.onSaved()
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
      <div className="modal no-drag" role="dialog" aria-modal="true" aria-label="Schedule a call">
        <div className="modal-head">
          <h2>Schedule a call</h2>
          <p>Meeting Notes will remind you while it is running, and the call will wait here until you start it.</p>
        </div>
        <div className="modal-fields">
          <div className="modal-field-row">
            <div>
              <label className="field-label" htmlFor="sch-role">
                Role (optional)
              </label>
              <select id="sch-role" className="select" value={jdId} onChange={(e) => setJdId(e.target.value)}>
                <option value="">No specific role</option>
                {props.jds.map((j) => (
                  <option key={j.id} value={String(j.id)}>
                    {j.title}
                    {j.company ? ` — ${j.company}` : ''}
                  </option>
                ))}
              </select>
              <div className="field-note">Starting from this entry makes the role active.</div>
            </div>
            <div>
              <label className="field-label" htmlFor="sch-title">
                Title
              </label>
              <input
                id="sch-title"
                className="input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="First-round interview"
              />
            </div>
          </div>
          <div className="modal-field-row">
            <div>
              <label className="field-label" htmlFor="sch-date">
                Date
              </label>
              <input
                id="sch-date"
                type="date"
                className="input"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </div>
            <div>
              <label className="field-label" htmlFor="sch-time">
                Time
              </label>
              <input
                id="sch-time"
                type="time"
                className="input"
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            </div>
          </div>
          <div>
            <label className="field-label" htmlFor="sch-note">
              Note (optional)
            </label>
            <input
              id="sch-note"
              className="input"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Panel: 3 people, 45 minutes"
            />
          </div>
        </div>
        {error && <div className="modal-err">{error}</div>}
        <div className="modal-foot">
          <span className="side-effect" />
          <button type="button" className="btn" onClick={props.onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? 'Saving…' : 'Schedule call'}
          </button>
        </div>
      </div>
    </div>
  )
}