import type {
  ChatMessage,
  ChatOptions,
  EmbedOptions,
  EmbedResult,
  ProviderClient,
  ProviderConfig,
  TestResult,
  TranscribeOptions,
} from './types'

/**
 * Generic OpenAI-compatible client — the workhorse behind "any AI API key".
 *
 * OpenAI, Groq, OpenRouter, Anthropic (OpenAI-compat), Mistral, Together,
 * Fireworks, DeepSeek, xAI, and local servers (Ollama, LM Studio, vLLM,
 * llama.cpp-server) all speak this dialect: just change the base URL, key,
 * and model. Implements the three capabilities this app needs:
 *
 *   - chat:          POST {base}/chat/completions
 *   - embeddings:    POST {base}/embeddings
 *   - transcribe:    POST {base}/audio/transcriptions  (multipart)
 *
 * Pure module (global fetch only) — unit-testable under plain node with a
 * mocked fetch. No Electron imports.
 */

const DEFAULT_TIMEOUT_MS = 60_000

/** Ensure the base URL ends in a versioned API root (append /v1 if missing). */
export function normalizeBaseUrl(baseUrl: string): string {
  let url = baseUrl.trim().replace(/\/+$/, '')
  if (!url) return url
  // Append /v1 when the path has no version segment (e.g. https://api.openai.com).
  try {
    const u = new URL(url)
    if (!/\/v\d+(\/|$)/.test(u.pathname)) {
      url = `${u.origin}${u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '')}/v1`
    }
  } catch {
    // Not a parseable URL — use as-is; the request will fail loudly.
  }
  return url
}

async function readError(res: Response): Promise<string> {
  let body = ''
  try {
    body = await res.text()
  } catch {
    /* ignore */
  }
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string }
    if (typeof j.error === 'string') return j.error
    if (j.error?.message) return j.error.message
  } catch {
    /* not JSON */
  }
  return body.slice(0, 300) || res.statusText
}

export interface OpenAiCompatibleOptions {
  config: ProviderConfig
  /** Resolved at call time so keys never sit in this object long-term. */
  getApiKey: () => string | null
  timeoutMs?: number
  /** Extra headers (e.g. OpenRouter attribution). */
  headers?: Record<string, string>
}

export class OpenAiCompatibleClient implements ProviderClient {
  readonly config: ProviderConfig
  private base: string
  private getApiKey: () => string | null
  private timeoutMs: number
  private extraHeaders: Record<string, string>

  constructor(opts: OpenAiCompatibleOptions) {
    this.config = opts.config
    this.base = normalizeBaseUrl(opts.config.baseUrl)
    this.getApiKey = opts.getApiKey
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    this.extraHeaders = opts.headers ?? {}
  }

  private authHeaders(): Record<string, string> {
    const key = this.getApiKey()
    if (!key) throw new Error(`no API key configured for provider "${this.config.id}"`)
    return { Authorization: `Bearer ${key}`, ...this.extraHeaders }
  }

  private async post(path: string, body: unknown, isForm = false): Promise<Response> {
    const headers = this.authHeaders()
    const init: RequestInit = { method: 'POST', headers }
    if (isForm) {
      init.body = body as FormData
    } else {
      headers['Content-Type'] = 'application/json'
      init.body = JSON.stringify(body)
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    init.signal = controller.signal
    try {
      const res = await fetch(`${this.base}${path}`, init)
      if (!res.ok) throw new Error(`${res.status}: ${await readError(res)}`)
      return res
    } finally {
      clearTimeout(timer)
    }
  }

  /** POST /chat/completions -> assistant text. */
  async chat(messages: ChatMessage[], opts: ChatOptions = {}): Promise<string> {
    const model = opts.model ?? this.config.defaultModel
    if (!model) throw new Error('no model specified for chat')
    const body: Record<string, unknown> = { model, messages }
    if (opts.temperature != null) body.temperature = opts.temperature
    if (opts.maxTokens != null) body.max_tokens = opts.maxTokens
    const res = await this.post('/chat/completions', body)
    const json = (await res.json()) as {
      choices?: { message?: { content?: string } }[]
    }
    const content = json.choices?.[0]?.message?.content
    if (content == null) throw new Error('chat response missing choices[0].message.content')
    return content
  }

  /**
   * POST /chat/completions with stream:true, parsing SSE deltas through
   * `onDelta` as they arrive; resolves with the full accumulated text. `signal`
   * lets the caller abort (timeout / cancel). Robust to lines split across
   * chunk boundaries and to SSE comments / keep-alives.
   */
  async chatStream(
    messages: ChatMessage[],
    opts: ChatOptions = {},
    onDelta: (chunk: string) => void = () => {},
    signal?: AbortSignal,
  ): Promise<string> {
    const model = opts.model ?? this.config.defaultModel
    if (!model) throw new Error('no model specified for chat')
    const body: Record<string, unknown> = { model, messages, stream: true }
    if (opts.temperature != null) body.temperature = opts.temperature
    if (opts.maxTokens != null) body.max_tokens = opts.maxTokens

    const headers = this.authHeaders()
    headers['Content-Type'] = 'application/json'
    headers['Accept'] = 'text/event-stream'

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    const onExternalAbort = () => controller.abort()
    if (signal) {
      if (signal.aborted) controller.abort()
      else signal.addEventListener('abort', onExternalAbort, { once: true })
    }
    const cleanup = () => {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onExternalAbort)
    }

    let res: Response
    try {
      res = await fetch(`${this.base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    } catch (err) {
      cleanup()
      throw err
    }
    if (!res.ok) {
      const detail = await readError(res)
      cleanup()
      throw new Error(`${res.status}: ${detail}`)
    }

    let full = ''
    const decoder = new TextDecoder()
    let buf = ''
    let done = false
    try {
      const reader = (res.body as { getReader?: () => { read(): Promise<{ value?: Uint8Array; done: boolean }> } } | null)
        ?.getReader?.()
      if (reader) {
        while (!done) {
          const { value, done: streamDone } = await reader.read()
          if (streamDone) break
          if (!value) continue
          buf += decoder.decode(value, { stream: true })
          let nl: number
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trim()
            buf = buf.slice(nl + 1)
            if (!line.startsWith('data:')) continue // SSE comment / blank
            const data = line.slice(5).trim()
            if (data === '[DONE]') {
              done = true
              break
            }
            try {
              const j = JSON.parse(data) as { choices?: { delta?: { content?: string } }[] }
              const delta = j.choices?.[0]?.delta?.content
              if (delta) {
                full += delta
                onDelta(delta)
              }
            } catch {
              /* keep-alive / partial — ignore */
            }
          }
        }
      }
    } finally {
      cleanup()
    }
    return full
  }

  /** POST /embeddings -> normalized-ready float vectors. */
  async embed(texts: string[], opts: EmbedOptions = {}): Promise<EmbedResult[]> {
    const model = opts.model ?? this.config.defaultModel
    if (!model) throw new Error('no model specified for embeddings')
    const res = await this.post('/embeddings', { model, input: texts })
    const json = (await res.json()) as {
      data?: { index: number; embedding: number[] }[]
      model?: string
    }
    const data = json.data
    if (!Array.isArray(data) || data.length !== texts.length) {
      throw new Error('embeddings response shape unexpected')
    }
    // Preserve input order regardless of server ordering.
    const sorted = [...data].sort((a, b) => a.index - b.index)
    return sorted.map((d) => {
      const vec = new Float32Array(d.embedding)
      return { vec, dim: vec.length, model: json.model ?? model }
    })
  }

  /** POST /audio/transcriptions (multipart) -> transcript text. */
  async transcribe(audio: Buffer, opts: TranscribeOptions = {}): Promise<string> {
    const model = opts.model ?? this.config.defaultModel
    if (!model) throw new Error('no model specified for transcription')
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(audio)]), 'audio.wav')
    form.append('model', model)
    if (opts.language) form.append('language', opts.language)
    if (opts.prompt) form.append('prompt', opts.prompt) // prime continuity + spell domain words right
    form.append('response_format', 'text')
    const res = await this.post('/audio/transcriptions', form, true)
    const text = await res.text()
    // response_format=text returns raw text; some servers still return JSON.
    try {
      const j = JSON.parse(text) as { text?: string }
      if (typeof j.text === 'string') return j.text
    } catch {
      /* raw text */
    }
    return text.trim()
  }

  /** GET /models — cheap reachability + auth check. */
  async test(): Promise<TestResult> {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), this.timeoutMs)
      const res = await fetch(`${this.base}/models`, {
        headers: this.authHeaders(),
        signal: controller.signal,
      })
      clearTimeout(timer)
      if (!res.ok) return { ok: false, detail: `${res.status}: ${await readError(res)}` }
      const json = (await res.json()) as { data?: { id: string }[] }
      const models = (json.data ?? []).map((m) => m.id)
      if (models.length === 0) return { ok: true, detail: 'reachable (no models listed)' }
      // Surface the actual IDs so the user can pick a model that exists for
      // their key (providers rotate names; a stale model name 404s on chat).
      const preview = models.slice(0, 20).join(', ')
      const more = models.length > 20 ? ` (+${models.length - 20} more)` : ''
      return { ok: true, detail: `${models.length} model(s): ${preview}${more}` }
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) }
    }
  }
}
