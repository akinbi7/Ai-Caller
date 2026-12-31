import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type { DocKind } from '../../src/shared/ipc'
import { chunkDocument } from './chunker'
import type { Embedder } from './embedder'
import type { LibraryDb } from './db'
import { readDocument } from './readers'

/**
 * Ingestion pipeline: file -> text -> chunks -> hash-cached embeddings ->
 * library store. The original file is copied into the library folder so the
 * indexed source stays stable even if the original moves. Re-ingesting
 * identical content reuses every embedding (hash cache); `replaceDocId`
 * swaps a document out atomically-enough for a personal library.
 */

export interface IngestProgress {
  phase: 'reading' | 'chunking' | 'embedding' | 'storing' | 'done' | 'error'
  message?: string
  done?: number
  total?: number
}

export interface IngestResult {
  docId: number
  title: string
  chunks: number
  embedded: number
  reused: number
}

function sanitizeName(name: string): string {
  return name.replace(/[^A-Za-z0-9._-]+/g, '-').slice(-80)
}

export async function ingestFile(opts: {
  db: LibraryDb
  embedder: Embedder
  libraryDir: string
  filePath: string
  kind: DocKind
  replaceDocId?: number
  company?: string
  titleOverride?: string
  onProgress?: (p: IngestProgress) => void
}): Promise<IngestResult> {
  const { db, embedder, libraryDir, filePath, kind, replaceDocId, company, titleOverride, onProgress } = opts
  const base = path.basename(filePath)

  onProgress?.({ phase: 'reading', message: base })
  const { title: derivedTitle, text } = await readDocument(filePath)
  const title = titleOverride?.trim() || derivedTitle
  if (!text.trim()) throw new Error(`no text extracted from ${base}`)

  onProgress?.({ phase: 'chunking', message: title })
  const chunks = chunkDocument(text)
  if (!chunks.length) throw new Error(`nothing to index in ${base}`)

  onProgress?.({ phase: 'embedding', done: 0, total: chunks.length })
  // Cache key is namespaced by embedder identity so switching models (local
  // <-> cloud, or different cloud models) never reuses another model's vectors.
  const keyOf = (c: { hash: string }) => `${embedder.id}:${c.hash}`
  const missing = chunks.filter((c) => !db.hasEmbedding(keyOf(c)))
  if (missing.length) {
    const vecs = await embedder.embed(missing.map((c) => c.text))
    for (let i = 0; i < missing.length; i++) {
      db.upsertEmbedding(keyOf(missing[i]), embedder.dim, vecs[i])
    }
  }
  onProgress?.({ phase: 'embedding', done: chunks.length, total: chunks.length })

  onProgress?.({ phase: 'storing', message: title })
  fs.mkdirSync(libraryDir, { recursive: true })
  const storedPath = path.join(libraryDir, `${Date.now()}-${sanitizeName(base)}`)
  fs.copyFileSync(filePath, storedPath)

  const sha = createHash('sha256').update(text, 'utf8').digest('hex')
  const docId = db.insertDocument(kind, title, filePath, storedPath, sha, company)
  db.insertChunks(
    docId,
    chunks.map((c) => ({ idx: c.idx, section: c.section, text: c.text, hash: keyOf(c) })),
  )
  if (replaceDocId != null && replaceDocId !== docId) db.removeDocument(replaceDocId)
  if (kind === 'jd') db.setJdActive(docId)

  onProgress?.({ phase: 'done', message: title })
  return {
    docId,
    title,
    chunks: chunks.length,
    embedded: missing.length,
    reused: chunks.length - missing.length,
  }
}

/**
 * Ingest pasted text (the workspace modal's "Paste text" mode) with an optional
 * title + company. The text is persisted as a markdown file in the library folder
 * so re-ingest and provenance behave exactly like uploaded files. A new JD becomes
 * active, matching the "Add role & continue" flow.
 */
export async function ingestText(opts: {
  db: LibraryDb
  embedder: Embedder
  libraryDir: string
  kind: DocKind
  title: string
  company?: string
  text: string
  onProgress?: (p: IngestProgress) => void
}): Promise<IngestResult> {
  const { db, embedder, libraryDir, kind, title, company, text, onProgress } = opts
  if (!text.trim()) throw new Error('nothing to index — the text is empty')

  onProgress?.({ phase: 'chunking', message: title })
  const chunks = chunkDocument(text)
  if (!chunks.length) throw new Error('nothing to index in the pasted text')

  onProgress?.({ phase: 'embedding', done: 0, total: chunks.length })
  const keyOf = (c: { hash: string }) => `${embedder.id}:${c.hash}`
  const missing = chunks.filter((c) => !db.hasEmbedding(keyOf(c)))
  if (missing.length) {
    const vecs = await embedder.embed(missing.map((c) => c.text))
    for (let i = 0; i < missing.length; i++) {
      db.upsertEmbedding(keyOf(missing[i]), embedder.dim, vecs[i])
    }
  }
  onProgress?.({ phase: 'embedding', done: chunks.length, total: chunks.length })

  onProgress?.({ phase: 'storing', message: title })
  fs.mkdirSync(libraryDir, { recursive: true })
  const storedPath = path.join(libraryDir, `${Date.now()}-${sanitizeName(title || 'pasted')}.md`)
  fs.writeFileSync(storedPath, text, 'utf8')

  const sha = createHash('sha256').update(text, 'utf8').digest('hex')
  const docId = db.insertDocument(kind, title, null, storedPath, sha, company)
  db.insertChunks(docId, chunks.map((c) => ({ idx: c.idx, section: c.section, text: c.text, hash: keyOf(c) })))
  if (kind === 'jd') db.setJdActive(docId)

  onProgress?.({ phase: 'done', message: title })
  return { docId, title, chunks: chunks.length, embedded: missing.length, reused: chunks.length - missing.length }
}
