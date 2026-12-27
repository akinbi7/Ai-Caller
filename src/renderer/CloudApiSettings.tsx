import { useEffect, useState } from 'react'
import type { Capability, CapabilityMode, CloudSettings, ProviderSummary } from '../shared/ipc'

/**
 * Cloud / API settings (local+api foundation).
 *
 * Two parts:
 *  1. Per-capability routing — run STT and embeddings on local models (default,
 *     free) or a cloud provider. The LLM row arrives with M5.
 *  2. Provider management — built-in presets + custom OpenAI-compatible
 *     endpoints. API keys are entered here, stored via Windows DPAPI in the
 *     main process, and never returned to the renderer (only a hasKey flag).
 *
 * Any cloud failure falls back to local at runtime, so a missing/invalid key
 * degrades gracefully instead of breaking transcription.
 */

const CAP_LABELS: Record<Capability, string> = {
  stt: 'Speech-to-text',
  embeddings: 'Embeddings',
  llm: 'Answers',
}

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
    }, 'key stored (DPAPI)')

  const deleteKey = (id: string) =>
    void run(async () => {
      await window.api.providersDeleteKey(id)
    }, 'key removed')

  const deleteProvider = (id: string) =>
    void run(async () => {
      await window.api.providersDelete(id)
    }, 'provider removed')

  const testProvider = (id: string) =>
    void run(async () => {
      const r = await window.api.providersTest(id)
      setTestResults((t) => ({ ...t, [id]: r.ok ? `✓ ${r.detail}` : `✗ ${r.detail}` }))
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
    }, 'provider added')

  const modeSelect = (cap: Capability) => {
    if (!cloud) return null
    const m = cloud[cap]
    const prov = providers.find((p) => p.id === m.providerId)
    const ready = m.mode === 'local' || (prov?.hasKey ?? false)
    return (
      <div className="cloud-cap" key={cap}>
        <div className="cloud-cap-row">
          <span className="cloud-cap-label">{CAP_LABELS[cap]}</span>
          <select
            className="setup-select"
            value={m.mode}
            disabled={busy}
            onChange={(e) => setCapMode(cap, e.target.value as 'local' | 'cloud')}
          >
            <option value="local">Local (default)</option>
            <option value="cloud">Cloud API</option>
          </select>
        </div>
        {m.mode === 'cloud' && (
          <div className="cloud-cap-cloud">
            <select
              className="setup-select"
              value={m.providerId ?? ''}
              disabled={busy}
              onChange={(e) => setCapProvider(cap, e.target.value)}
            >
              <option value="">— choose provider —</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                  {p.hasKey ? '' : ' (no key)'}
                </option>
              ))}
            </select>
            <input
              className="setup-input"
              placeholder="model (e.g. whisper-large-v3)"
              value={m.model ?? ''}
              disabled={busy}
              onChange={(e) => setCapModel(cap, e.target.value)}
            />
            {!ready && <span className="cloud-warn">add this provider's key below</span>}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="cloud-settings">
      <p className="setup-hint">
        Run AI features on <strong>local models</strong> (default, free, offline) or a{' '}
        <strong>cloud API</strong>. Keys are encrypted with Windows DPAPI and never stored in
        plaintext. If a cloud call fails, the app falls back to local automatically.
      </p>

      {error && <div className="setup-error">{error}</div>}
      {notice && <div className="setup-notice">{notice}</div>}

      <div className="cloud-block">
        <div className="cloud-block-title">Capability routing</div>
        {modeSelect('stt')}
        {modeSelect('embeddings')}
        <div className="cloud-cap cloud-cap-disabled">
          <div className="cloud-cap-row">
            <span className="cloud-cap-label">{CAP_LABELS.llm}</span>
            <span className="cloud-soon">wired in M5</span>
          </div>
        </div>
      </div>

      <div className="cloud-block">
        <div className="cloud-block-title">
          Providers
          <button className="setup-btn small" disabled={busy} onClick={() => setShowAdd((s) => !s)}>
            {showAdd ? 'Cancel' : '+ Add provider'}
          </button>
        </div>

        {showAdd && (
          <div className="cloud-addform">
            <input
              className="setup-input"
              placeholder="Label (e.g. My GPU server)"
              value={draft.label}
              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
            />
            <input
              className="setup-input"
              placeholder="Base URL (e.g. https://api.openai.com/v1)"
              value={draft.baseUrl}
              onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
            />
            <input
              className="setup-input"
              placeholder="Default model (optional)"
              value={draft.defaultModel}
              onChange={(e) => setDraft({ ...draft, defaultModel: e.target.value })}
            />
            <input
              className="setup-input"
              type="password"
              placeholder="API key (optional here)"
              value={draft.key}
              onChange={(e) => setDraft({ ...draft, key: e.target.value })}
            />
            <button className="setup-btn primary" disabled={busy} onClick={addProvider}>
              Save provider
            </button>
          </div>
        )}

        <div className="cloud-providers">
          {providers.map((p) => (
            <div className="cloud-provider" key={p.id}>
              <div className="cloud-provider-head">
                <span className="cloud-provider-label">{p.label}</span>
                {p.preset && <span className="cloud-badge">built-in</span>}
                <span className={`cloud-keydot ${p.hasKey ? 'on' : ''}`}>
                  {p.hasKey ? 'key stored' : 'no key'}
                </span>
              </div>
              <div className="cloud-provider-url">{p.baseUrl}</div>
              <div className="cloud-provider-actions">
                <input
                  className="setup-input"
                  type="password"
                  placeholder={p.hasKey ? 'replace key…' : 'paste API key…'}
                  value={keyDrafts[p.id] ?? ''}
                  disabled={busy}
                  onChange={(e) => setKeyDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                />
                <button
                  className="setup-btn small"
                  disabled={busy || !(keyDrafts[p.id] || '').trim()}
                  onClick={() => saveKey(p.id)}
                >
                  Save key
                </button>
                {p.hasKey && (
                  <button className="setup-btn small" disabled={busy} onClick={() => deleteKey(p.id)}>
                    Remove key
                  </button>
                )}
                <button className="setup-btn small" disabled={busy} onClick={() => testProvider(p.id)}>
                  Test
                </button>
                {!p.preset && (
                  <button className="setup-btn small danger" disabled={busy} onClick={() => deleteProvider(p.id)}>
                    Delete
                  </button>
                )}
              </div>
              {testResults[p.id] && <div className="cloud-test">{testResults[p.id]}</div>}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}