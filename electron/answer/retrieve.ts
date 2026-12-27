import type { Embedder } from '../library/embedder'
import type { LibraryDb } from '../library/db'
import { topK, type SearchCandidate } from '../library/search'

/**
 * Retrieval for the answer engine: embed the question, take top-k library
 * chunks, and ALWAYS prepend the profile-card chunks. Dimension-safe (only
 * compares vectors from the active embedder). Pure-ish (takes db + embedder).
 */

export interface RetrievedChunk {
  title: string
  section: string
  text: string
  kind: string
  profile: boolean
}

export async function retrieveForQuestion(opts: {
  embedder: Embedder
  db: LibraryDb
  question: string
  k?: number
}): Promise<RetrievedChunk[]> {
  const k = opts.k ?? 6
  const [qvec] = await opts.embedder.embed([opts.question])
  if (!qvec) return []

  const all = opts.db.chunkVecs().filter((c) => c.vec.length === opts.embedder.dim)
  const profile = all.filter((c) => c.kind === 'profile')
  const others = all.filter((c) => c.kind !== 'profile')

  const candidates: SearchCandidate[] = others.map((c) => ({
    docId: c.doc_id,
    kind: c.kind,
    title: c.title,
    section: c.section,
    text: c.text,
    vec: c.vec,
  }))
  const hits = topK(qvec, candidates, k)

  return [
    ...profile.map((c) => ({ title: c.title, section: c.section, text: c.text, kind: c.kind, profile: true })),
    ...hits.map((h) => ({ title: h.title, section: h.section, text: h.text, kind: h.kind, profile: false })),
  ]
}