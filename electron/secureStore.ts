import { safeStorage } from 'electron'
import type Database from 'better-sqlite3'

/**
 * DPAPI-backed credential store for cloud API keys.
 *
 * Keys are encrypted with Electron's `safeStorage` (Windows DPAPI / macOS
 * Keychain) before touching disk, so the SQLite file never contains plaintext
 * secrets. Only the main process can decrypt; the renderer sees masked
 * presence flags, never key material.
 *
 * `crypto` is injectable so the storage logic can be unit-tested without a
 * real DPAPI round-trip; production uses safeStorage.
 */

export interface SecretCipher {
  encrypt(plaintext: string): Buffer
  decrypt(ciphertext: Buffer): string
}

const safeStorageCipher: SecretCipher = {
  encrypt: (s) => safeStorage.encryptString(s),
  decrypt: (b) => safeStorage.decryptString(b),
}

export class SecureStore {
  constructor(
    private db: Database.Database,
    private crypto: SecretCipher = safeStorageCipher,
  ) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS credentials (
        id TEXT PRIMARY KEY,
        cipher BLOB NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `)
  }

  /** Store (or replace) a secret. `id` is a stable key name, e.g. "openai". */
  setKey(id: string, key: string): void {
    const cipher = this.crypto.encrypt(key)
    this.db
      .prepare('INSERT OR REPLACE INTO credentials (id, cipher, updated_at) VALUES (?, ?, ?)')
      .run(id, cipher, Date.now())
  }

  /** Decrypt a stored secret, or null if absent/undecryptable. */
  getKey(id: string): string | null {
    const row = this.db.prepare('SELECT cipher FROM credentials WHERE id = ?').get(id) as
      | { cipher: Buffer }
      | undefined
    if (!row) return null
    try {
      return this.crypto.decrypt(row.cipher)
    } catch {
      return null
    }
  }

  hasKey(id: string): boolean {
    return this.db.prepare('SELECT 1 FROM credentials WHERE id = ?').get(id) !== undefined
  }

  listIds(): string[] {
    const rows = this.db.prepare('SELECT id FROM credentials ORDER BY id').all() as { id: string }[]
    return rows.map((r) => r.id)
  }

  deleteKey(id: string): void {
    this.db.prepare('DELETE FROM credentials WHERE id = ?').run(id)
  }
}