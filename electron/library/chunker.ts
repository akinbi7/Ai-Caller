import { createHash } from 'node:crypto'

/**
 * Section-aware document chunking for the M4 library.
 *
 * Pure module (no Electron, no native deps) — unit-testable under plain node.
 * Blocks: markdown headings update a heading stack (section path), bullet
 * lines are atomic blocks, consecutive plain lines merge into paragraphs.
 * Blocks are packed into chunks up to targetChars; oversized blocks split at
 * sentence boundaries (hard cut as last resort). Chunk text is whitespace-
 * normalized and hashed (sha256) for the embedding cache.
 */

export interface Chunk {
  idx: number
  section: string
  text: string
  hash: string
}

export interface ChunkOptions {
  /** Aim for this many chars per chunk (default 600). */
  targetChars?: number
  /** Split blocks larger than this (default 900). */
  maxChars?: number
  /** Merge the final chunk into its predecessor when smaller (default 100). */
  minTailChars?: number
}

const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/
const BULLET = /^\s*(?:[-*•]\s+|\d+[.)]\s+)/

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

export function chunkDocument(text: string, opts: ChunkOptions = {}): Chunk[] {
  const target = opts.targetChars ?? 600
  const maxChars = opts.maxChars ?? 900
  const minTail = opts.minTailChars ?? 100

  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const stack: { level: number; title: string }[] = []
  const blocks: { section: string; text: string }[] = []
  let para: string[] = []

  const section = () => stack.map((s) => s.title).join(' › ')
  const flushPara = () => {
    if (!para.length) return
    const t = para.join(' ').replace(/\s+/g, ' ').trim()
    if (t) blocks.push({ section: section(), text: t })
    para = []
  }

  for (const raw of lines) {
    const line = raw.trimEnd()
    const h = line.match(HEADING)
    if (h) {
      flushPara()
      const level = h[1].length
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop()
      stack.push({ level, title: h[2].trim() })
      continue
    }
    if (line.trim() === '') {
      flushPara()
      continue
    }
    if (BULLET.test(line)) {
      flushPara()
      const t = line.replace(BULLET, '').replace(/\s+/g, ' ').trim()
      if (t) blocks.push({ section: section(), text: t })
      continue
    }
    para.push(line.trim())
  }
  flushPara()

  // Pack blocks into chunks.
  const out: Chunk[] = []
  let curBlocks: string[] = []
  let curLen = 0
  let curSection = ''

  const pushChunk = (sectionName: string, body: string) => {
    const t = body.replace(/\s+/g, ' ').trim()
    if (!t) return
    out.push({ idx: out.length, section: sectionName, text: t, hash: sha256(t) })
  }

  for (const block of blocks) {
    const pieces =
      block.text.length > maxChars ? splitLong(block.text, maxChars) : [block.text]
    for (const piece of pieces) {
      // Section-pure chunks: never mix sections in one chunk (ambiguous
      // labels + diluted embeddings).
      if (curBlocks.length && block.section !== curSection) {
        pushChunk(curSection, curBlocks.join('\n'))
        curBlocks = []
        curLen = 0
      }
      if (curLen + piece.length + 1 > target && curBlocks.length) {
        pushChunk(curSection, curBlocks.join('\n'))
        curBlocks = []
        curLen = 0
      }
      if (!curBlocks.length) curSection = block.section
      curBlocks.push(piece)
      curLen += piece.length + 1
    }
  }
  if (curBlocks.length) pushChunk(curSection, curBlocks.join('\n'))

  // Merge a tiny tail chunk into its predecessor (same section only).
  if (out.length > 1 && out[out.length - 1].text.length < minTail) {
    const last = out.pop()!
    const prev = out[out.length - 1]
    if (prev.section === last.section && prev.text.length + last.text.length + 1 <= maxChars * 1.2) {
      const merged = `${prev.text} ${last.text}`.replace(/\s+/g, ' ').trim()
      out[out.length - 1] = {
        idx: prev.idx,
        section: prev.section,
        text: merged,
        hash: sha256(merged),
      }
    } else {
      out.push(last)
    }
  }

  return out
}

/** Split oversized text at sentence boundaries; hard-cut only as last resort. */
function splitLong(text: string, max: number): string[] {
  const sentences = text.match(/[^.!?]+[.!?]*\s*/g) ?? [text]
  const out: string[] = []
  let cur = ''
  for (let s of sentences) {
    s = s.trim()
    if (!s) continue
    if (s.length > max) {
      if (cur) {
        out.push(cur)
        cur = ''
      }
      // Hard cut at a space boundary near max.
      let rest = s
      while (rest.length) {
        let cut = Math.min(max, rest.length)
        if (rest.length > max) {
          const sp = rest.lastIndexOf(' ', max)
          if (sp > max * 0.5) cut = sp
        }
        out.push(rest.slice(0, cut).trim())
        rest = rest.slice(cut).trim()
      }
      continue
    }
    if (cur && cur.length + s.length + 1 > max) {
      out.push(cur)
      cur = s
    } else {
      cur = cur ? `${cur} ${s}` : s
    }
  }
  if (cur) out.push(cur)
  return out.filter((s) => s.length > 0)
}
