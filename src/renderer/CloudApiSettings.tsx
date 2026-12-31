import { useEffect, useState } from 'react'
import type { Capability, CapabilityMode, CloudSettings, ProviderSummary } from '../shared/ipc'

/**
 * Settings — where each AI task runs (this device vs cloud API) and provider key
 * management. Task-first routing: each row leads with a plain verb and one
 * sentence; cloud fields appear only when a task uses cloud. Keys are stored via
 * Windows DPAPI in the main process and never returned to the renderer.
 */

const TASKS: { cap: Capability; name: string; desc: string; modelPlaceholder: string }[] = [
  {
    cap: 'stt',
    name: 'Speech to text',
    desc: 'Turns the interviewer’s speech into transcript text.',
    modelPlaceholder: 'whisper-large-v3',
  },
  {
    cap: 'embeddings',
    name: 'Embeddings',
    desc: 'Finds the most useful passages in your documents.',
    modelPlaceholder: 'all-MiniLM-L6-v2',
  },
  {
    cap: 'llm',
    name: 'Answers',
    desc: 'Writes the cue-card answers you read during a session.',
    modelPlaceholder: 'openai/gpt-oss-20b',
  },
]

function slugify(label: string): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return base || 'provider'
}

export default function CloudApiSettings() {
  const [providers, setProviders] = useState<ProviderSummary[]>([])
  const [cloud, setCloud] = useState<CloudSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [keyDrafts, setKeyDrafts] = useState<Record<string, string>>({})
  const [testResults, setTestResults] = useState<Record<string, string>>({})
  const [showAdd, setShowAdd] = useState(false)
  const [draft, setDraft] = useState({ label: '', baseUrl: '', defaultModel: '', key: '' })

  const refresh = async () => {
    try {
      const [p, c] = await Promise.all([window.api.providersList(), window.api.cloudSettingsGet()])
      setProviders(p)
      setCloud(c)
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  const run = async (fn: () => Promise<void>, okMsg?: string) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      await fn()
      if (okMsg) setNotice(okMsg)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const setCapMode = (cap: Capability, mode: 'local' | 'cloud') =>
    void run(async () => {
      await window.api.cloudSettingsSet({ [cap]: { mode } as Partial<CapabilityMode> })
    })

  const setCapProvider = (cap: Capability, providerId: string) => {
    const prov = providers.find((p) => p.id === providerId)
    void run(async () => {
      await window.api.cloudSettingsSet({
        [cap]: { mode: 'cloud', providerId, model: prov?.defaultModel } as Partial<CapabilityMode>,
      })
    })
  }

  const setCapModel = (cap: Capability, model: string) =>
    void run(async () => {
      await window.api.cloudSettingsSet({ [cap]: { model } as Partial<CapabilityMode> })
    })

  const saveKey = (id: string) =>
    void run(async () => {
      const key = (keyDrafts[id] || '').trim()
      if (!key) throw new Error('key is empty')
      await window.api.providersSetKey(id, key)
      setKeyDrafts((d) => ({ ...d, [id]: '' }))
    }, 'Key stored — encrypted on this device')

  const deleteKey = (id: string) =>
    void run(async () => {
      await window.api.providersDeleteKey(id)
    }, 'Key removed')

  const deleteProvider = (id: string) =>
    void run(async () => {
      await window.api.providersDelete(id)
    }, 'Provider removed')

  const testProvider = (id: string) =>
    void run(async () => {
      const r = await window.api.providersTest(id)
      setTestResults((t) => ({ ...t, [id]: r.ok ? `Works — ${r.detail}` : `Failed — ${r.detail}` }))
    })

  const addProvider = () =>
    void run(async () => {
      const label = draft.label.trim()
      const baseUrl = draft.baseUrl.trim()
      if (!label || !baseUrl) throw new Error('label and base URL are required')
      let id = slugify(label)
      if (providers.some((p) => p.id === id)) id = `${id}-${Date.now().toString(36)}`
      await window.api.providersSave({
        id,
        kind: 'openai-compatible',
        label,
        baseUrl,
        defaultModel: draft.defaultModel.trim() || undefined,
      })
      if (draft.key.trim()) await window.api.providersSetKey(id, draft.key.trim())
      setDraft({ label: '', baseUrl: '', defaultModel: '', key: '' })
      setShowAdd(false)
    }, 'Provider added')

  return (
    <div>
      {error && <div className="banner banner-error">{error}</div>}
      {notice && <div className="banner banner-busy">{notice}</div>}

      <div className="set-section">
        <div className="set-section-head">
          <h3>Where each task runs</h3>
          <p>Mix local and cloud tasks as you like. Each row saves as soon as you change it.</p>
        </div>
        {cloud &&
          TASKS.map((t) => {
            const m = cloud[t.cap]
            const prov = providers.find((p) => p.id === m.providerId)
            const needsKey = m.mode === 'cloud' && !(prov?.hasKey ?? false)
            return (
              <div className="task-row" key={t.cap}>
                <div className="task-main">
                  <div className="task-name">{t.name}</div>
                  <div className="task-desc">{t.desc}</div>
                  {m.mode === 'cloud' ? (
                    <div className="task-cloud-fields">
                      <div className="grow">
                        <label className="field-label">Provider</label>
                        <select
                          className="select"
                          value={m.providerId ?? ''}
                          disabled={busy}
                          onChange={(e) => setCapProvider(t.cap, e.target.value)}
                        >
                          <option value="">Choose a provider</option>
                          {providers.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.label}
                              {p.hasKey ? '' : ' (no key)'}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="grow">
                        <label className="field-label">Model</label>
                        <input
                          className="input"
                          value={m.model ?? ''}
                          placeholder={t.modelPlaceholder}
                          disabled={busy}
                          onChange={(e) => setCapModel(t.cap, e.target.value)}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="field-note">Runs on this device. No internet needed.</div>
                  )}
                  {needsKey && (
                    <div className="field-note" style={{ color: 'var(--warn)' }}>
                      Add this provider’s key below to finish connecting it.
                    </div>
                  )}
                </div>
                <div className="seg" role="group" aria-label={`${t.name} routing`}>
                  <button
                    type="button"
                    aria-pressed={m.mode === 'local'}
                    disabled={busy}
                    onClick={() => setCapMode(t.cap, 'local')}
                  >
                    On this device
                  </button>
                  <button
                    type="button"
                    aria-pressed={m.mode === 'cloud'}
                    disabled={busy}
                    onClick={() => setCapMode(t.cap, 'cloud')}
                  >
                    Cloud API
                  </button>
                </div>
              </div>
            )
          })}
      </div>

      <div className="set-section">
        <div className="set-section-head">
          <h3>Cloud API keys</h3>
          <p>Add a key only for the providers you use. Select Test after you save one.</p>
        </div>

        {providers.map((p) => (
          <div className="provider-card" key={p.id}>
            <div className="provider-top">
              <span className="provider-avatar">{p.label.slice(0, 1).toUpperCase()}</span>
              <div style={{ minWidth: 0 }}>
                <div className="provider-name">{p.label}</div>
                <div className="provider-base">{p.baseUrl}</div>
              </div>
              <span className={`tag ${p.hasKey ? 'tag-success' : ''}`}>{p.hasKey ? 'Connected' : 'No key'}</span>
            </div>
            <div className="provider-fields">
              <input
                className="input"
                type="password"
                placeholder={p.hasKey ? 'Paste a new key to replace it' : 'Paste API key'}
                value={keyDrafts[p.id] ?? ''}
                disabled={busy}
                onChange={(e) => setKeyDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
              />
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy || !(keyDrafts[p.id] || '').trim()}
                onClick={() => saveKey(p.id)}
              >
                Save key
              </button>
              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => testProvider(p.id)}>
                Test
              </button>
              {p.hasKey && (
                <button type="button" className="btn btn-sm btn-ghost" disabled={busy} onClick={() => deleteKey(p.id)}>
                  Remove
                </button>
              )}
              {!p.preset && (
                <button
                  type="button"
                  className="btn btn-sm btn-danger"
                  disabled={busy}
                  onClick={() => deleteProvider(p.id)}
                >
                  Delete
                </button>
              )}
            </div>
            {testResults[p.id] && <div className="field-note">{testResults[p.id]}</div>}
          </div>
        ))}

        <div className="list-toolbar" style={{ marginTop: 12 }}>
          <span className="spacer" />
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setShowAdd((s) => !s)}>
            {showAdd ? 'Cancel' : '+ Add custom provider'}
          </button>
        </div>

        {showAdd && (
          <div className="provider-card">
            <div className="task-cloud-fields">
              <div className="grow">
                <label className="field-label">Label</label>
                <input
                  className="input"
                  value={draft.label}
                  onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                  placeholder="My GPU server"
                />
              </div>
              <div className="grow">
                <label className="field-label">Base URL</label>
                  <input
                  className="input"
                  value={draft.baseUrl}
                  onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                  placeholder="https://api.openai.com/v1"
                />
              </div>
            </div>
            <div className="task-cloud-fields">
              <div className="grow">
                <label className="field-label">Default model</label>
                <input
                  className="input"
                  value={draft.defaultModel}
                  onChange={(e) => setDraft({ ...draft, defaultModel: e.target.value })}
                  placeholder="optional"
                />
              </div>
              <div className="grow">
                <label className="field-label">API key</label>
                <input
                  className="input"
                  type="password"
                  value={draft.key}
                  onChange={(e) => setDraft({ ...draft, key: e.target.value })}
                  placeholder="optional here"
                />
              </div>
            </div>
            <div className="modal-foot">
              <span className="side-effect" />
              <button type="button" className="btn btn-primary" disabled={busy} onClick={addProvider}>
                Save provider
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}