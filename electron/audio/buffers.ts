import type { TranscriptLine } from '../../src/shared/ipc'

/**
 * 120 s transcript ring buffer + prompt-context trimming.
 * Nothing is ever written to disk from here (no-audio-on-disk guarantee
 * extends to transcripts: they live in memory and in the session export
 * only when the user explicitly ends a session).
 */

const RING_MS = 120_000
/** ~1200 tokens ≈ 4800 chars at ~4 chars/token; keep a margin. */
const CONTEXT_CHARS = 4800

export class TranscriptRing {
  private lines: TranscriptLine[] = []

  push(line: TranscriptLine): void {
    this.lines.push(line)
    this.trim()
  }

  /** Replace the interim line with the same id (final result arrives). */
  settle(line: TranscriptLine): void {
    const i = this.lines.findIndex((l) => l.id === line.id)
    if (i >= 0) this.lines[i] = line
    else this.lines.push(line)
    this.trim()
  }

  private trim(): void {
    if (this.lines.length === 0) return
    const cutoff = Date.now() - RING_MS
    while (this.lines.length > 0 && this.lines[0].ts < cutoff) this.lines.shift()
    // Hard cap on line count as a memory guard.
    if (this.lines.length > 2000) this.lines.splice(0, this.lines.length - 2000)
  }

  all(): TranscriptLine[] {
    return [...this.lines]
  }

  /** Last ~1200 tokens of final transcript, for the answer prompt. */
  contextText(): string {
    const finals = this.lines.filter((l) => l.final)
    let text = ''
    for (let i = finals.length - 1; i >= 0; i--) {
      const l = finals[i]
      const prefix = l.source === 'them' ? 'Interviewer: ' : 'Me: '
      if (text.length + prefix.length + l.text.length > CONTEXT_CHARS) break
      text = prefix + l.text + '\n' + text
    }
    return text.trim()
  }

  clear(): void {
    this.lines = []
  }
}