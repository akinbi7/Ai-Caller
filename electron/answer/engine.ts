import { createHash } from 'node:crypto'
import type { LibraryDb } from '../library/db'
import type { Embedder } from '../library/embedder'
import type { ProviderService } from '../providers/service'
import type { TranscriptLine } from '../../src/shared/ipc'
import { retrieveForQuestion } from './retrieve'
import { loadPromptTemplate, renderPrompt, type PromptInputs } from './prompt'
import { parseBullets } from './bullets'
import { classifyAnswerHead } from './detect'

/**
 * M5 answer engine: question -> (cache | retrieve -> prompt -> LLM stream) ->
 * cue-card bullets streamed to the overlay. Consumes the provider foundation
 * (cloud or local, same client) and the M4 library (retrieval). Pure logic is
 * injected via deps so it is unit-testable with a mock client/db.
 */

export type AnswerMode = 'auto' | 'shorter' | 'expand'

export interface AnswerCardUpdate {
  question: string
  bullets: string[]
  done: boolean
  mode: AnswerMode
  /** Screenshot cards: a data URL shown on the card. */
  image?: string
}

export interface AnswerEngineDeps {
  db: LibraryDb
  getEmbedder: () => Promise<Embedder>
  providers: ProviderService
  getTranscript: () => TranscriptLine[]
  getJdText: () => string
  emit: (card: AnswerCardUpdate) => void
  templatePath?: string
}

const MODE_INSTRUCTION: Record<AnswerMode, string> = {
  auto: "Answer the question above in the candidate's own voice — natural, conversational, confident, first-person. Reply with exactly SKIP only if it is pure small talk with no actual question about the candidate.",
  shorter: 'Re-answer the question above, but shorter and punchier.',
  expand: 'Re-answer the question above with a bit more detail and one concrete example.',
}

const LOCAL_TIMEOUT_MS = 30_000
const CLOUD_TIMEOUT_MS = 12_000

export class AnswerEngine {
  private deps: AnswerEngineDeps
  constructor(deps: AnswerEngineDeps) {
    this.deps = deps
  }

  async answer(question: string, mode: AnswerMode = 'auto'): Promise<void> {
    const { db, providers, emit } = this.deps
    const q = (question ?? '').replace(/\s+/g, ' ').trim()
    if (!q) return
    console.log(`[answer] ${mode} :: ${q.slice(0, 110)}`)

    const llm = providers.getCloudSettings().llm
    const model = providers.modelFor('llm') ?? undefined
    const provider = llm.providerId ? providers.getProvider(llm.providerId) : undefined
    const isLocal = /localhost|127\.0\.0\.1/.test(provider?.baseUrl ?? '')
    const hash = createHash('sha256').update(`${q.toLowerCase()}|${model ?? 'local'}`).digest('hex')

    // Cache hit (auto only; shorter/expand always re-run).
    if (mode === 'auto') {
      const cached = db.getAnswer(hash)
      if (cached) {
        console.log('[answer] cache hit')
        emit({ question: q, bullets: cached.bullets, done: true, mode })
        return
      }
    }

    const client = providers.clientFor('llm')
    if (!client?.chatStream) {
      emit({ question: q, bullets: ['(no LLM configured — open Settings → Cloud / API)'], done: true, mode })
      return
    }

    // In auto mode the LLM also decides whether this is even a question: it
    // replies "SKIP" for non-questions. Hold the card back until the head of
    // the reply proves it is a real answer, so a SKIP never flashes a card.
    let acc = ''
    let skipped = false
    let cardShown = false
    try {
      const embedder = await this.deps.getEmbedder()
      const chunks = await retrieveForQuestion({ embedder, db, question: q, k: isLocal ? 3 : 6 })
      const template = loadPromptTemplate(this.deps.templatePath)
      const inputs: PromptInputs = {
        question: q,
        retrievedChunks: chunks,
        jdText: this.deps.getJdText(),
        transcriptLines: this.deps.getTranscript().map((t) => ({ source: t.source, text: t.text })),
      }
      const system = renderPrompt(template, inputs)
      const messages = [
        { role: 'system' as const, content: system },
        { role: 'user' as const, content: MODE_INSTRUCTION[mode] },
      ]

      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), isLocal ? LOCAL_TIMEOUT_MS : CLOUD_TIMEOUT_MS)
      try {
        await client.chatStream(
          messages,
          { model },
          (delta) => {
            acc += delta
            if (skipped) return
            if (cardShown) {
              emit({ question: q, bullets: parseBullets(acc), done: false, mode })
              return
            }
            const head = classifyAnswerHead(acc)
            if (head === 'skip') {
              skipped = true
              console.log('[answer] SKIP — treated as not a question')
              return
            }
            if (head === 'partial-skip') return // could still become SKIP — wait
            cardShown = true
            emit({ question: q, bullets: parseBullets(acc), done: false, mode })
          },
          ac.signal,
        )
      } finally {
        clearTimeout(timer)
      }

      if (skipped) return // not a question — no card, nothing cached
      const bullets = parseBullets(acc)
      if (!bullets.length) {
        console.log('[answer] empty — no bullets parsed from reply')
        return
      }
      emit({ question: q, bullets, done: true, mode })
      if (bullets.length) db.saveAnswer(hash, llm.providerId ?? null, model ?? null, q, bullets)
    } catch (err) {
      console.error('[answer] failed:', err instanceof Error ? err.message : err)
      if (skipped) return
      // Timeout / network / abort — surface whatever streamed, else the error.
      const partial = parseBullets(acc)
      if (partial.length) {
        emit({ question: q, bullets: partial, done: true, mode })
      } else {
        emit({
          question: q,
          bullets: [`(answer failed — ${err instanceof Error ? err.message : 'unknown error'})`],
          done: true,
          mode,
        })
      }
    }
  }

  /**
   * Screenshot answering: the main process captured the screen; send it to the
   * configured LLM (cloud API or local server) and stream cue-card bullets with
   * the image attached to the card. With `ocrText` supplied the image is NOT sent
   * (text-only endpoints reject array content) — the OCR transcript goes instead.
   * Returns null on success, or the error message (nothing emitted) so the caller
   * can retry with OCR or surface guidance. No retrieval, no cache, no SKIP.
   */
  async answerScreenshot(imageDataUrl: string, ocrText: string | undefined, label: string): Promise<string | null> {
    const { providers, emit } = this.deps
    const llm = providers.getCloudSettings().llm
    const model = providers.modelFor('llm') ?? undefined
    const isLocal = /localhost|127\.0\.0\.1/.test(
      llm.providerId ? providers.getProvider(llm.providerId)?.baseUrl ?? '' : '',
    )
    const base = { question: label, image: imageDataUrl, mode: 'auto' as const }
    emit({ ...base, bullets: [], done: false })

    const client = providers.clientFor('llm')
    if (!client?.chatStream) {
      emit({ ...base, bullets: ['(no LLM configured — open Settings → Cloud / API)'], done: true })
      return null
    }

    const system =
      "You are the candidate's live interview copilot. The candidate just captured a screenshot of their screen — usually an assessment or interview question. Look at the image and answer exactly what it shows: solve the task, answer the question, or explain the problem, as directly and correctly as you can. Reply in short cue-card bullets, no preamble. Where a personal answer fits, speak in the candidate's first-person voice; for technical tasks, give the correct answer and the key steps. If the screenshot shows a question with options or choices (multiple choice, true/false, pick-all-that-apply), your first line must be the correct option — its letter or label plus its text — then one or two short bullets: why it is correct and why the closest alternative fails; if torn between two options, choose the strongest and say so in one clause. Never restate, echo, or reformat the question or its options back to the candidate — they can see them on their screen; answer them, do not repeat them."
    const messages = ocrText
      ? [
          { role: 'system' as const, content: system },
          {
            role: 'user' as const,
            content:
              'Question text read from the candidate’s screen (OCR, reading order):\n<<<\n' +
              ocrText +
              '\n>>>\n' +
              'Answer that question now. If it offers options, start with the correct option letter and text, then one short bullet why it is correct. Do not repeat the question or the options.',
          },
        ]
      : [
          { role: 'system' as const, content: system },
          {
            role: 'user' as const,
            content: [
              {
                type: 'text' as const,
                text: 'Answer the question or task in this image. If it offers options, start with the correct option letter and text, then one short bullet why. Do not repeat the question or options.',
              },
              { type: 'image_url' as const, image_url: { url: imageDataUrl } },
            ],
          },
        ]

    let acc = ''
    try {
      const ac = new AbortController()
      const timer = setTimeout(() => ac.abort(), isLocal ? LOCAL_TIMEOUT_MS : 25_000)
      try {
        await client.chatStream(
          messages,
          { model },
          (delta) => {
            acc += delta
            emit({ ...base, bullets: parseBullets(acc), done: false })
          },
          ac.signal,
        )
      } finally {
        clearTimeout(timer)
      }
      const bullets = parseBullets(acc)
      if (!bullets.length) {
        emit({ ...base, bullets: ['(no answer parsed from the model reply)'], done: true })
        return null
      }
      emit({ ...base, bullets, done: true })
      return null
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'unknown error'
      console.error('[screenshot] failed:', msg)
      const partial = parseBullets(acc)
      if (partial.length) {
        emit({ ...base, bullets: partial, done: true })
        return null
      }
      return msg
    }
  }
}
