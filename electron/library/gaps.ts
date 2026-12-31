/**
 * M4 gap analysis text logic (no LLM): extract requirement items from a job
 * description and classify library coverage by embedding similarity.
 *
 * Pure module - extraction heuristics and thresholds are unit-testable under
 * plain node. The embed/search orchestration lives in analyze.ts.
 */

/**
 * Similarity thresholds, calibrated against the fixture probe
 * (scripts/run-probe-library.ps1): topically unrelated chunks score ~0.20,
 * adjacent evidence ~0.26-0.34, and strong-but-diluted matches ~0.40
 * (MiniLM dilutes a short requirement against a multi-topic chunk).
 * 0.55+ (the generic sentence-similarity range) under-matched real CVs.
 */
export const GAP_THRESHOLDS = { matched: 0.38, partial: 0.25 } as const

export type GapStatus = 'matched' | 'partial' | 'missing'

export function classifyScore(score: number): GapStatus {
  if (score >= GAP_THRESHOLDS.matched) return 'matched'
  if (score >= GAP_THRESHOLDS.partial) return 'partial'
  return 'missing'
}

export interface Requirement {
  text: string
  section: string
}

const REQ_HEADING =
  /(requirement|qualification|what you.*(need|bring|have|look)|skills|experience|must[- ]?have|nice[- ]?to[- ]?have|background|about (the|this) (role|job|position)|you.*(good|great|strong) (at|in|with))/i
const BULLET = /^\s*(?:[-*•]\s+|\d+[.)]\s+)\s*/

/**
 * Heuristic JD requirement extraction:
 *  1. find "requirement-like" headings (markdown or "Skills:" style lines)
 *  2. collect bullet lines and short bare lines inside those zones
 *  3. fall back to every bullet in the document when too few are found
 * Items are normalized, deduped (case-insensitive), and length-filtered.
 */
export function extractRequirements(jdText: string, maxItems = 30): Requirement[] {
  const lines = jdText.replace(/\r\n?/g, '\n').split('\n')

  const isMarkdownHeading = (l: string) => /^\s*#{1,6}\s+/.test(l)
  const isColonHeading = (l: string) => {
    const t = l.trim()
    return t.length <= 80 && t.endsWith(':') && !BULLET.test(l)
  }
  const headingText = (l: string) =>
    l.trim().replace(/^\s*#{1,6}\s+/, '').replace(/:$/, '').trim()

  const zones: { section: string; lines: string[] }[] = []
  let current: { section: string; lines: string[] } | null = null
  for (const line of lines) {
    if (isMarkdownHeading(line) || isColonHeading(line)) {
      const text = headingText(line)
      if (text && REQ_HEADING.test(text)) {
        current = { section: text, lines: [] }
        zones.push(current)
      } else {
        current = null // any other heading ends a requirement zone
      }
      continue
    }
    if (current) current.lines.push(line)
  }

  const collected: Requirement[] = []
  const seen = new Set<string>()
  const add = (raw: string, section: string) => {
    const t = raw.replace(BULLET, '').replace(/\s+/g, ' ').replace(/[;:,\s]+$/, '').trim()
    if (t.length < 25 || t.length > 240) return
    const key = t.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    collected.push({ text: t, section })
  }

  for (const z of zones) {
    for (const line of z.lines) {
      const t = line.trim()
      if (!t) continue
      if (BULLET.test(line)) add(t, z.section)
      else if (t.length >= 25 && t.length <= 160) add(t, z.section)
    }
  }

  if (collected.length < 3) {
    for (const line of lines) {
      if (BULLET.test(line)) add(line, 'Job description')
    }
  }

  return collected.slice(0, maxItems)
}

/* ---- wireframe gap-card enrichment: frequency, priority, action ---- */

const STOPWORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'of', 'to', 'in', 'for', 'with', 'on', 'at', 'by', 'from',
  'as', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'you', 'your', 'our', 'we', 'their',
  'they', 'it', 'its', 'this', 'that', 'these', 'those', 'will', 'would', 'should', 'could', 'can',
  'may', 'might', 'must', 'shall', 'able', 'ability', 'experience', 'experienced', 'years', 'year',
  'strong', 'strongly', 'good', 'great', 'excellent', 'solid', 'deep', 'knowledge', 'understanding',
  'using', 'use', 'used', 'work', 'working', 'plus', 'also', 'well', 'proven', 'demonstrated',
])

function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z0-9+#.\-]{2,}/g) ?? []).filter((t) => !STOPWORDS.has(t))
}

/**
 * How often a requirement's keywords recur across the job description — a
 * "mentioned N times in the role" proxy for how much the role asks for it.
 */
export function mentionFrequency(requirement: string, jdText: string): number {
  const keys = [...new Set(tokens(requirement))]
  if (!keys.length) return 0
  const hay = jdText.toLowerCase()
  let count = 0
  for (const k of keys) {
    const re = new RegExp(`\\b${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g')
    count += (hay.match(re) ?? []).length
  }
  return count
}

export type GapPriority = 'high' | 'medium' | 'low'

/** Priority = how much the role asks for it x how little the resume proves it. */
export function gapPriority(status: GapStatus, frequency: number): GapPriority | undefined {
  if (status === 'matched') return undefined
  if (status === 'missing') return frequency >= 3 ? 'high' : 'medium'
  return frequency >= 5 ? 'high' : frequency >= 2 ? 'medium' : 'low'
}

/** A short salient phrase from a requirement, for action templates. */
export function keyPhrase(requirement: string, max = 5): string {
  const keys = tokens(requirement).slice(0, max)
  return keys.length ? keys.join(' ') : requirement.trim().replace(/\s+/g, ' ').slice(0, 48)
}

/** One clear next action for a gap (matched skills get none). */
export function gapAction(requirement: string, status: GapStatus): string | undefined {
  if (status === 'matched') return undefined
  const k = keyPhrase(requirement)
  if (status === 'missing') return `Add a project, course, or work sample that shows ${k}.`
  return `Strengthen the evidence for ${k} with one concrete example.`
}
