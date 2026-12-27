import * as fs from 'node:fs'
import * as path from 'node:path'

/**
 * Prompt assembly for the M5 answer engine. Pure (no Electron) — the template
 * path is resolved by the caller / defaults relative to this module, which
 * works in both dev (repo/prompts) and packaged (app.asar/prompts) layouts.
 *
 * Fills prompts/system-prompt.md's placeholders and trims each section to a
 * character budget so local models stay inside their prompt-size limit.
 */

export interface RetrievedChunkInput {
  title: string
  section: string
  text: string
  profile?: boolean
}

export interface PromptInputs {
  question: string
  retrievedChunks: RetrievedChunkInput[]
  jdText: string
  transcriptLines: { source: 'them' | 'me'; text: string }[]
}

export interface PromptBudget {
  maxChunks?: number
  maxChunkChars?: number
  maxJdChars?: number
  maxTranscriptLines?: number
  maxTranscriptChars?: number
}

export function truncate(s: string, n: number): string {
  const t = (s ?? '').replace(/\s+/g, ' ').trim()
  if (t.length <= n) return t
  return `${t.slice(0, Math.max(0, n - 1)).trimEnd()}…`
}

export function renderPrompt(template: string, inputs: PromptInputs, budget: PromptBudget = {}): string {
  const maxChunks = budget.maxChunks ?? 8
  const maxChunk = budget.maxChunkChars ?? 320
  const maxJd = budget.maxJdChars ?? 700
  const maxLines = budget.maxTranscriptLines ?? 6
  const maxLine = budget.maxTranscriptChars ?? 140

  const chunks = inputs.retrievedChunks
    .slice(0, maxChunks)
    .map((c) => {
      const head = c.profile ? 'PROFILE' : [c.title, c.section].filter(Boolean).join(' › ')
      return `[${head || 'note'}] ${truncate(c.text, maxChunk)}`
    })
    .join('\n')

  const jd = truncate(inputs.jdText, maxJd)
  const transcript = inputs.transcriptLines
    .slice(-maxLines)
    .map((l) => `${l.source === 'them' ? 'Interviewer' : 'You'}: ${truncate(l.text, maxLine)}`)
    .join('\n')

  return template
    .replaceAll('{{retrieved_chunks}}', chunks)
    .replaceAll('{{jd}}', jd)
    .replaceAll('{{transcript}}', transcript)
    .replaceAll('{{question}}', (inputs.question ?? '').trim())
}

/** Strip markdown/HTML comments (the template's version header) from the prompt. */
export function stripComments(md: string): string {
  return md.replace(/<!--[\s\S]*?-->/g, '').trim()
}

export function loadPromptTemplate(filePath?: string): string {
  const p =
    filePath ?? path.join(__dirname, '..', '..', '..', 'prompts', 'system-prompt.md')
  return stripComments(fs.readFileSync(p, 'utf8'))
}