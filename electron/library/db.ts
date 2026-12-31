import Database from 'better-sqlite3'
import type { DocKind } from '../../src/shared/ipc'

/**
 * SQLite library store for M4 (documents / chunks / embeddings / gaps /
 * settings). better-sqlite3 is synchronous; all methods are safe to call
 * from the main process directly.
 *
 * Embeddings are cached by chunk-text sha256 (hash PK): re-ingesting the
 * same content never re-embeds. Deleting a document cascades to its chunks
 * and then to embeddings no other chunk references (FK ON DELETE CASCADE).
 *
 * NOTE: better-sqlite3 is a native module - see scripts/fix-sqlite-electron.ps1
 * for the Electron-ABI binding fix this project relies on.
 */

export interface DocRow {
  id: number
  kind: DocKind
  title: string
  source_path: string | null
  library_path: string | null
  sha: string | null
  ingested_at: number
  active: number
  company: string | null
}

export interface GapRow {
  id: number
  jd_id: number
  requirement: string
  status: string
  bridge: string | null
  score: number
  priority: string | null
  frequency: number | null
  action: string | null
  analyzed_at: number
}

export interface ChunkVecRow {
  doc_id: number
  idx: number
  kind: string
  title: string
  section: string
  text: string
  hash: string
  vec: Float32Array
}

export interface NewChunk {
  idx: number
  section: string
  text: string
  hash: string
}

export interface SessionRow {
  id: number
  started_at: number
  ended_at: number | null
  jd_title: string | null
  lines: number
  answers: number
}

export interface ScheduledRow {
  id: number
  title: string
  jd_id: number | null
  scheduled_at: number
  note: string | null
  notified: number
  created_at: number
}

export class LibraryDb {
  private db: Database.Database

  /** Underlying handle (for sibling stores like SecureStore sharing the file). */
  get database(): Database.Database {
    return this.db
  }

  constructor(file: string) {
    this.db = new Database(file)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.migrate()
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        source_path TEXT,
        library_path TEXT,
        sha TEXT,
        ingested_at INTEGER NOT NULL,
        active INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        idx INTEGER NOT NULL,
        section TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL,
        hash TEXT NOT NULL REFERENCES embeddings(hash) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS embeddings (
        hash TEXT PRIMARY KEY,
        dim INTEGER NOT NULL,
        vec BLOB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS gaps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        jd_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        requirement TEXT NOT NULL,
        status TEXT NOT NULL,
        bridge TEXT,
        score REAL NOT NULL,
        analyzed_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS answers (
        hash TEXT PRIMARY KEY,
        provider TEXT,
        model TEXT,
        question TEXT NOT NULL,
        bullets_json TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at INTEGER NOT NULL,
        ended_at INTEGER,
        jd_title TEXT,
        lines INTEGER NOT NULL DEFAULT 0,
        answers INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS scheduled_calls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        jd_id INTEGER,
        scheduled_at INTEGER NOT NULL,
        note TEXT,
        notified INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chunks_doc ON chunks(doc_id);
      CREATE INDEX IF NOT EXISTS idx_gaps_jd ON gaps(jd_id, analyzed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_docs_kind ON documents(kind);
      CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at DESC);
      CREATE INDEX IF NOT EXISTS idx_sched_at ON scheduled_calls(scheduled_at);
    `)
    // Additive columns for the career-workspace wireframe (company metadata +
    // richer gap fields). Idempotent: skipped when already present.
    this.addColumn('documents', 'company', 'TEXT')
    this.addColumn('gaps', 'priority', 'TEXT')
    this.addColumn('gaps', 'frequency', 'INTEGER')
    this.addColumn('gaps', 'action', 'TEXT')
  }

  private addColumn(table: string, column: string, def: string): void {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]
    if (!cols.some((c) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`)
    }
  }

  // ---- documents ----

  insertDocument(
    kind: DocKind,
    title: string,
    sourcePath: string | null,
    libraryPath: string,
    sha: string,
    company?: string,
  ): number {
    const r = this.db
      .prepare(
        'INSERT INTO documents (kind, title, source_path, library_path, sha, ingested_at, company) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(kind, title, sourcePath, libraryPath, sha, Date.now(), company ?? null)
    return Number(r.lastInsertRowid)
  }

  listDocuments(): DocRow[] {
    return this.db.prepare('SELECT * FROM documents ORDER BY ingested_at, id').all() as DocRow[]
  }

  getDocument(id: number): DocRow | undefined {
    return this.db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as DocRow | undefined
  }

  chunkCounts(): Map<number, number> {
    const rows = this.db
      .prepare('SELECT doc_id, COUNT(*) AS c FROM chunks GROUP BY doc_id')
      .all() as { doc_id: number; c: number }[]
    return new Map(rows.map((r) => [r.doc_id, r.c]))
  }

  /** Mark one JD active for gap analysis (all other JDs deactivated). */
  setJdActive(id: number): void {
    const tx = this.db.transaction(() => {
      this.db.prepare("UPDATE documents SET active = 0 WHERE kind = 'jd'").run()
      this.db.prepare("UPDATE documents SET active = 1 WHERE id = ? AND kind = 'jd'").run(id)
    })
    tx()
  }

  getActiveJd(): DocRow | undefined {
    return this.db
      .prepare("SELECT * FROM documents WHERE kind = 'jd' AND active = 1 ORDER BY id LIMIT 1")
      .get() as DocRow | undefined
  }

  latestJd(): DocRow | undefined {
    return this.db
      .prepare("SELECT * FROM documents WHERE kind = 'jd' ORDER BY ingested_at DESC, id DESC LIMIT 1")
      .get() as DocRow | undefined
  }

  removeDocument(id: number): void {
    this.db.prepare('DELETE FROM documents WHERE id = ?').run(id)
  }

  // ---- embeddings (hash-cached) ----

  hasEmbedding(hash: string): boolean {
    return this.db.prepare('SELECT 1 FROM embeddings WHERE hash = ?').get(hash) !== undefined
  }

  upsertEmbedding(hash: string, dim: number, vec: Float32Array): void {
    this.db
      .prepare('INSERT OR IGNORE INTO embeddings (hash, dim, vec) VALUES (?, ?, ?)')
      .run(hash, dim, Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength))
  }

  // ---- chunks ----

  insertChunks(docId: number, chunks: NewChunk[]): void {
    const stmt = this.db.prepare(
      'INSERT INTO chunks (doc_id, idx, section, text, hash) VALUES (?, ?, ?, ?, ?)',
    )
    const tx = this.db.transaction(() => {
      for (const c of chunks) stmt.run(docId, c.idx, c.section, c.text, c.hash)
    })
    tx()
  }

  /** All chunks joined with their vectors + doc metadata (for search). */
  chunkVecs(): ChunkVecRow[] {
    const rows = this.db
      .prepare(`
        SELECT c.doc_id, c.idx, d.kind, d.title, c.section, c.text, c.hash, e.vec, e.dim
        FROM chunks c
        JOIN documents d ON d.id = c.doc_id
        JOIN embeddings e ON e.hash = c.hash
      `)
      .all() as (Omit<ChunkVecRow, 'vec'> & { vec: Buffer; dim: number })[]
    return rows.map((r) => ({
      ...r,
      vec: new Float32Array(r.vec.buffer, r.vec.byteOffset, r.vec.length / 4),
    }))
  }

  // ---- gaps ----

  insertGaps(
    jdId: number,
    rows: {
      requirement: string
      status: string
      bridge: string | null
      score: number
      priority?: string | null
      frequency?: number | null
      action?: string | null
    }[],
    analyzedAt: number,
  ): void {
    const tx = this.db.transaction(() => {
      this.db.prepare('DELETE FROM gaps WHERE jd_id = ?').run(jdId)
      const stmt = this.db.prepare(
        'INSERT INTO gaps (jd_id, requirement, status, bridge, score, priority, frequency, action, analyzed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      for (const r of rows)
        stmt.run(
          jdId,
          r.requirement,
          r.status,
          r.bridge,
          r.score,
          r.priority ?? null,
          r.frequency ?? null,
          r.action ?? null,
          analyzedAt,
        )
    })
    tx()
  }

  latestGaps(jdId: number): GapRow[] {
    return this.db
      .prepare('SELECT * FROM gaps WHERE jd_id = ? ORDER BY analyzed_at DESC, id')
      .all(jdId) as GapRow[]
  }

  /** Drop every stored gap row — inputs changed, so results are stale until re-run. */
  clearAllGaps(): void {
    this.db.prepare('DELETE FROM gaps').run()
  }

  // ---- answer cache (question-hash keyed, per model) ----

  /** Cached cue-card bullets for a question+model, or null on miss. */
  getAnswer(hash: string): { question: string; bullets: string[]; model: string | null } | null {
    const row = this.db.prepare('SELECT question, bullets_json, model FROM answers WHERE hash = ?').get(hash) as
      | { question: string; bullets_json: string; model: string | null }
      | undefined
    if (!row) return null
    try {
      return { question: row.question, bullets: JSON.parse(row.bullets_json) as string[], model: row.model }
    } catch {
      return null
    }
  }

  saveAnswer(hash: string, provider: string | null, model: string | null, question: string, bullets: string[]): void {
    this.db
      .prepare(
        'INSERT OR REPLACE INTO answers (hash, provider, model, question, bullets_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(hash, provider, model, question, JSON.stringify(bullets), Date.now())
  }

  // ---- call sessions (past-calls history) ----

  /** Record a session start; the row stays open (ended_at NULL) until it ends. */
  startSession(jdTitle: string | null): number {
    const r = this.db
      .prepare('INSERT INTO sessions (started_at, jd_title) VALUES (?, ?)')
      .run(Date.now(), jdTitle)
    return Number(r.lastInsertRowid)
  }

  /** Close the most recent open session with its final counts. */
  endLatestSession(lines: number, answers: number): void {
    this.db
      .prepare(
        'UPDATE sessions SET ended_at = ?, lines = ?, answers = ? WHERE id = (SELECT id FROM sessions WHERE ended_at IS NULL ORDER BY id DESC LIMIT 1)',
      )
      .run(Date.now(), lines, answers)
  }

  listSessions(limit = 100): SessionRow[] {
    return this.db
      .prepare('SELECT * FROM sessions ORDER BY started_at DESC, id DESC LIMIT ?')
      .all(limit) as SessionRow[]
  }

  removeSession(id: number): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(id)
  }

  // ---- scheduled calls ----

  addScheduledCall(title: string, jdId: number | null, scheduledAt: number, note: string | null): number {
    const r = this.db
      .prepare('INSERT INTO scheduled_calls (title, jd_id, scheduled_at, note, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(title, jdId, scheduledAt, note, Date.now())
    return Number(r.lastInsertRowid)
  }

  listScheduledCalls(): ScheduledRow[] {
    return this.db.prepare('SELECT * FROM scheduled_calls ORDER BY scheduled_at, id').all() as ScheduledRow[]
  }

  removeScheduledCall(id: number): void {
    this.db.prepare('DELETE FROM scheduled_calls WHERE id = ?').run(id)
  }

  /** Calls due within (now-10min, horizon] that have not been reminded yet. */
  dueScheduledCalls(now: number, horizon: number): ScheduledRow[] {
    return this.db
      .prepare(
        'SELECT * FROM scheduled_calls WHERE notified = 0 AND scheduled_at <= ? AND scheduled_at > ? ORDER BY scheduled_at',
      )
      .all(horizon, now - 10 * 60 * 1000) as ScheduledRow[]
  }

  markScheduledNotified(id: number): void {
    this.db.prepare('UPDATE scheduled_calls SET notified = 1 WHERE id = ?').run(id)
  }

  // ---- settings kv ----

  getSetting(key: string): string | null {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
    return row ? row.value : null
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value)
  }

  // ---- misc ----

  stats(): { documents: number; chunks: number; embeddings: number } {
    const q = (sql: string) => Number((this.db.prepare(sql).get() as { c: number }).c)
    return {
      documents: q('SELECT COUNT(*) AS c FROM documents'),
      chunks: q('SELECT COUNT(*) AS c FROM chunks'),
      embeddings: q('SELECT COUNT(*) AS c FROM embeddings'),
    }
  }

  close(): void {
    this.db.close()
  }
}
