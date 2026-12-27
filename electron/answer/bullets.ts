/**
 * Parse LLM answer output into cue-card bullets. The system prompt asks for
 * "3-5 bullets, max 20 words each"; this is defensive about formatting
 * (dashes, bullets, numbers, letters, or bare newlines), trims markers, and
 * caps the count. Pure + unit-testable.
 */

const BULLET_PREFIX = /^\s*(?:[-*•·–—]|\d+[.)]|[a-z][.)])\s+/

export function parseBullets(text: string, max = 6): string[] {
  const out: string[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    let line = rawLine.replace(BULLET_PREFIX, '').trim()
    if (!line) continue
    // Drop markdown headings / emphasis-only noise the model might add.
    if (/^#{1,6}\s*/.test(line)) continue
    line = line.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim()
    if (!line) continue
    out.push(line)
    if (out.length >= max) break
  }
  return out
}