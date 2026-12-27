import { createHash } from 'node:crypto'
import type { LibraryDb } from '../library/db'
import type { Embedder } from '../library/embedder'
import type { ProviderService } from '../providers/service'
import type { TranscriptLine } from '../../src/shared/ipc'
import { retrieveForQuestion } from './retrieve'
import { loadPromptTemplate, renderPrompt, type PromptInputs } from './prompt'
import { parseBullets } from './bullets'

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
  auto: 'Answer the question above as 3-5 cue-card bullets.',
  shorter: 'Re-answer the question above, but shorter: 3 bullets, max 12 words each.',
  expand: 'Re-answer the question above with more detail: 5 bullets.',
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

    const llm = providers.getCloudSettings().llm
    const model = providers.modelFor('llm') ?? undefined
    const provider = llm.providerId ? providers.getProvider(llm.providerId) : undefined
    const isLocal = /localhost|127\.0\.0\.1/.test(provider?.baseUrl ?? '')
    const hash = createHash('sha256').update(`${q.toLowerCase()}|${model ?? 'local'}`).digest('hex')

    // Cache hit (auto only; shorter/expand always re-run).
    if (mode === 'auto') {
      const cached = db.getAnswer(hash)
      if (cached) {
        emit({ question: q, bullets: cached.bullets, done: true, mode })
        return
      }
    }

    const client = providers.clientFor('llm')
    if (!client?.chatStream) {
      emit({ question: q, bullets: ['(no LLM configured — open Settings → Cloud / API)'], done: true, mode })
      return
    }

    // Show the card immediately (question + caret) while we work.
    emit({ question: q, bullets: [], done: false, mode })

    let acc = ''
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
            emit({ question: q, bullets: parseBullets(acc), done: false, mode })
          },
          ac.signal,
        )
      } finally {
        clearTimeout(timer)
      }

      const bullets = parseBullets(acc)
      emit({ question: q, bullets, done: true, mode })
      if (bullets.length) db.saveAnswer(hash, llm.providerId ?? null, model ?? null, q, bullets)
    } catch (err) {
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
}