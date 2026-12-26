/**
 * Brute-force cosine top-k search over library chunk vectors.
 *
 * Vectors are L2-normalized at embed time, so cosine == dot product. For a
 * personal library (hundreds to low thousands of chunks x 384 dims) this is
 * sub-millisecond to a few ms per query - no sqlite-vec / ANN index needed
 * (see docs/m4-plan.md, decision point 3).
 */

export interface SearchCandidate {
  docId: number
  kind: string
  title: string
  section: string
  text: string
  vec: Float32Array
}

export interface SearchHit {
  docId: number
  kind: string
  title: string
  section: string
  text: string
  score: number
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) s += a[i] * b[i]
  return s
}

export function topK(query: Float32Array, candidates: SearchCandidate[], k: number): SearchHit[] {
  const scored: SearchHit[] = []
  for (const c of candidates) {
    scored.push({
      docId: c.docId,
      kind: c.kind,
      title: c.title,
      section: c.section,
      text: c.text,
      score: dot(query, c.vec),
    })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, k)
}