import * as fs from 'node:fs'
import * as path from 'node:path'
import type { GapItem } from '../../src/shared/ipc'
import type { Embedder } from './embedder'
import {
  classifyScore,
  extractRequirements,
  mentionFrequency,
  gapPriority,
  gapAction,
  type GapStatus,
} from './gaps'
import { topK, type SearchCandidate, type SearchHit } from './search'
import type { LibraryDb } from './db'

/**
 * Gap-analysis orchestration: JD text -> requirement extraction -> embedding
 * similarity against the rest of the library -> persisted matched/partial/
 * missing rows with evidence "bridges". No LLM, no network.
 */

export interface GapAnalysisResult {
  jdId: number
  jdTitle: string
  rows: GapItem[]
  scores: number[]
  summary: { matched: number; partial: number; missing: number; total: number }
  analyzedAt: number
}

const KIND_LABEL: Record<string, string> = {
  cv: 'CV',
  note: 'Notes',
  profile: 'Profile',
}

function truncate(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`
}

function buildRow(requirement: string, status: GapStatus, hit: SearchHit | undefined, frequency: number): GapItem {
  const priority = gapPriority(status, frequency)
  const action = gapAction(requirement, status)
  let bridge: string | undefined
  if (status === 'missing') {
    bridge = 'Not found in your resume.'
  } else if (!hit) {
    bridge = 'No matching evidence in your library.'
  } else {
    const label = KIND_LABEL[hit.kind] ?? hit.kind
    const snippet = truncate(hit.text, status === 'partial' ? 120 : 160)
    bridge =
      status === 'partial'
        ? `Partly shown — ${label} (${hit.title}): "${snippet}"`
        : `${label} (${hit.title}): "${snippet}"`
  }
  return { requirement, status, bridge, priority, frequency, action }
}

export async function analyzeGaps(deps: {
  db: LibraryDb
  embedder: Embedder
}): Promise<GapAnalysisResult | null> {
  const { db, embedder } = deps
  const jd = db.getActiveJd() ?? db.latestJd()
  if (!jd) return null

  // Requirement extraction needs line structure, which chunk normalization
  // destroys - prefer the stored original file; PDFs (and missing files) fall
  // back to the reconstructed chunk text.
  let jdText = ''
  const ext = jd.library_path ? path.extname(jd.library_path).toLowerCase() : ''
  if (ext !== '.pdf' && jd.library_path && fs.existsSync(jd.library_path)) {
    try {
      jdText = fs.readFileSync(jd.library_path, 'utf8')
    } catch {
      jdText = ''
    }
  }
  if (!jdText.trim()) {
    jdText = db
      .chunkVecs()
      .filter((c) => c.doc_id === jd.id)
      .sort((a, b) => a.idx - b.idx)
      .map((c) => c.text)
      .join('\n')
  }

  const requirements = extractRequirements(jdText)
  const analyzedAt = Date.now()
  if (!requirements.length) {
    db.insertGaps(jd.id, [], analyzedAt)
    return {
      jdId: jd.id,
      jdTitle: jd.title,
      rows: [],
      scores: [],
      summary: { matched: 0, partial: 0, missing: 0, total: 0 },
      analyzedAt,
    }
  }

  const reqVecs = await embedder.embed(requirements.map((r) => r.text))

  // Only compare vectors from the active embedder's dimension — guards against
  // stale/mixed-model vectors lingering in the library after a model switch.
  const candidates: SearchCandidate[] = db
    .chunkVecs()
    .filter((c) => c.doc_id !== jd.id && c.vec.length === embedder.dim)
    .map((c) => ({
      docId: c.doc_id,
      kind: c.kind,
      title: c.title,
      section: c.section,
      text: c.text,
      vec: c.vec,
    }))

  const rows: GapItem[] = []
  const scores: number[] = []
  const counts = { matched: 0, partial: 0, missing: 0 }
  for (let i = 0; i < requirements.length; i++) {
    const hit = candidates.length ? topK(reqVecs[i], candidates, 1)[0] : undefined
    const score = hit ? hit.score : 0
    const status = classifyScore(score)
    counts[status]++
    const frequency = mentionFrequency(requirements[i].text, jdText)
    rows.push(buildRow(requirements[i].text, status, hit, frequency))
    scores.push(score)
  }

  db.insertGaps(
    jd.id,
    rows.map((r, i) => ({
      requirement: r.requirement,
      status: r.status,
      bridge: r.bridge ?? null,
      score: scores[i],
      priority: r.priority ?? null,
      frequency: r.frequency ?? null,
      action: r.action ?? null,
    })),
    analyzedAt,
  )

  return {
    jdId: jd.id,
    jdTitle: jd.title,
    rows,
    scores,
    summary: { ...counts, total: rows.length },
    analyzedAt,
  }
}
