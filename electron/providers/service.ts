import type {
  Capability,
  CapabilityMode,
  CloudSettings,
  ProviderConfig,
  ProviderSummary,
} from '../../src/shared/ipc'
import type { LibraryDb } from '../library/db'
import { SecureStore } from '../secureStore'
import { PRESET_PROVIDERS, buildClient } from './registry'
import type { ProviderClient } from './types'

/**
 * ProviderService: the single seam between the local+cloud foundation and the
 * rest of the app. Owns:
 *   - custom provider configs + per-capability mode (SQLite settings table),
 *   - API keys (SecureStore / DPAPI — never plaintext, never leaves main),
 *   - client resolution for a capability (local => null, cloud => client).
 *
 * Local stays the default: every capability starts in `local` mode, so the
 * app behaves exactly as before until the user opts into cloud.
 */

const DEFAULT_CLOUD: CloudSettings = {
  stt: { mode: 'local' },
  embeddings: { mode: 'local' },
  llm: { mode: 'local' },
}

function readJson<T>(db: LibraryDb, key: string, fallback: T): T {
  const raw = db.getSetting(key)
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJson(db: LibraryDb, key: string, value: unknown): void {
  db.setSetting(key, JSON.stringify(value))
}

export class ProviderService {
  private secure: SecureStore
  private custom: ProviderConfig[]
  private cloud: CloudSettings

  constructor(private db: LibraryDb) {
    this.secure = new SecureStore(db.database)
    this.custom = readJson<ProviderConfig[]>(db, 'providers', [])
    this.cloud = { ...DEFAULT_CLOUD, ...readJson<Partial<CloudSettings>>(db, 'cloudSettings', {}) }
    // Guarantee each capability has a mode object even after schema additions.
    for (const cap of ['stt', 'embeddings', 'llm'] as Capability[]) {
      if (!this.cloud[cap] || typeof this.cloud[cap].mode !== 'string') {
        this.cloud[cap] = { mode: 'local' }
      }
    }
  }

  // ---- providers ----

  allProviders(): ProviderConfig[] {
    return [...PRESET_PROVIDERS, ...this.custom]
  }

  listProviders(): ProviderSummary[] {
    return this.allProviders().map((p) => ({ ...p, hasKey: this.secure.hasKey(p.id) }))
  }

  getProvider(id: string): ProviderConfig | undefined {
    return this.allProviders().find((p) => p.id === id)
  }

  /** Add or update a CUSTOM provider (presets are read-only). */
  saveProvider(config: ProviderConfig): void {
    if (PRESET_PROVIDERS.some((p) => p.id === config.id)) {
      throw new Error(`"${config.id}" is a built-in preset and cannot be overwritten`)
    }
    const idx = this.custom.findIndex((p) => p.id === config.id)
    if (idx >= 0) this.custom[idx] = config
    else this.custom.push(config)
    writeJson(this.db, 'providers', this.custom)
  }

  deleteProvider(id: string): void {
    this.custom = this.custom.filter((p) => p.id !== id)
    writeJson(this.db, 'providers', this.custom)
    this.secure.deleteKey(id)
    // Clear any capability pointing at the deleted provider.
    for (const cap of ['stt', 'embeddings', 'llm'] as Capability[]) {
      if (this.cloud[cap].providerId === id) this.cloud[cap] = { mode: 'local' }
    }
    writeJson(this.db, 'cloudSettings', this.cloud)
  }

  // ---- keys (DPAPI) ----

  setKey(id: string, key: string): void {
    if (!this.getProvider(id)) throw new Error(`unknown provider "${id}"`)
    this.secure.setKey(id, key)
  }

  deleteKey(id: string): void {
    this.secure.deleteKey(id)
  }

  hasKey(id: string): boolean {
    return this.secure.hasKey(id)
  }

  // ---- cloud settings ----

  getCloudSettings(): CloudSettings {
    return this.cloud
  }

  setCloudSettings(patch: Partial<CloudSettings>): CloudSettings {
    for (const cap of Object.keys(patch) as Capability[]) {
      const next = patch[cap]
      if (next) this.cloud[cap] = { ...this.cloud[cap], ...next }
    }
    writeJson(this.db, 'cloudSettings', this.cloud)
    return this.cloud
  }

  // ---- client resolution ----

  /**
   * Resolve the client for a capability, or null when it runs local.
   * Returns null (not a throw) when cloud is selected but misconfigured, so
   * callers can fall back to local instead of hard-failing.
   */
  clientFor(capability: Capability): ProviderClient | null {
    const mode = this.cloud[capability]
    if (mode.mode !== 'cloud' || !mode.providerId) return null
    const config = this.getProvider(mode.providerId)
    if (!config) return null
    return buildClient(config, () => this.secure.getKey(config.id))
  }

  /** Effective model for a capability's cloud mode (override ?? preset default). */
  modelFor(capability: Capability): string | undefined {
    const mode = this.cloud[capability]
    if (mode.mode !== 'cloud') return undefined
    const config = this.getProvider(mode.providerId ?? '')
    return mode.model ?? config?.defaultModel
  }

  /** True when cloud is selected AND a key + model are present. */
  isCloudReady(capability: Capability): boolean {
    const mode = this.cloud[capability]
    if (mode.mode !== 'cloud' || !mode.providerId) return false
    return this.secure.hasKey(mode.providerId) && Boolean(this.modelFor(capability))
  }

  /** Reachability/auth check for a specific provider (Settings "Test" button). */
  async testProvider(id: string): Promise<{ ok: boolean; detail: string }> {
    const config = this.getProvider(id)
    if (!config) return { ok: false, detail: 'unknown provider' }
    const client = buildClient(config, () => this.secure.getKey(id))
    if (!client?.test) return { ok: false, detail: 'provider does not support a connection test' }
    return client.test()
  }
}
