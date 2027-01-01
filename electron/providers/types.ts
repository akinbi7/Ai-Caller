/**
 * Provider abstraction for the local+cloud AI foundation.
 *
 * Every AI capability (STT, embeddings, LLM) can run in `local` mode (the
 * existing on-device implementations) or `cloud` mode (a configured provider).
 * Cloud providers are described by a `ProviderConfig`; their API keys live in
 * the SecureStore (DPAPI), never here. The shape-agnostic
 * OpenAI-compatible client covers most providers; `registry.ts` maps presets
 * and allows extra adapters for providers with different APIs.
 */

// Shared contract types live in src/shared/ipc.ts (single source of truth);
// re-exported here for electron-side convenience.
import type {
  Capability,
  CapabilityMode,
  CloudSettings,
  ProviderConfig,
} from '../../src/shared/ipc'

export type { Capability, CapabilityMode, CloudSettings, ProviderConfig }

/** OpenAI-style multimodal content parts (text, plus image_url data URLs). */
export interface ChatTextPart {
  type: 'text'
  text: string
}
export interface ChatImagePart {
  type: 'image_url'
  image_url: { url: string }
}
export type ChatContentPart = ChatTextPart | ChatImagePart

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant'
  /** Plain text, or content parts — vision models accept image_url data URLs. */
  content: string | ChatContentPart[]
}

export interface TranscribeOptions {
  language?: string
  model?: string
  /** Optional text to prime the model (continuity across segments + domain words). */
  prompt?: string
}

export interface EmbedOptions {
  model?: string
}

export interface ChatOptions {
  model?: string
  temperature?: number
  maxTokens?: number
}

export interface EmbedResult {
  vec: Float32Array
  dim: number
  model: string
}

export interface TestResult {
  ok: boolean
  detail: string
}

/**
 * A configured cloud provider client. Methods are optional per capability —
 * an OpenAI-compatible provider implements all three; a future STT-only
 * adapter (e.g. Deepgram) implements just `transcribe`.
 */
export interface ProviderClient {
  readonly config: ProviderConfig
  transcribe?(audio: Buffer, opts?: TranscribeOptions): Promise<string>
  embed?(texts: string[], opts?: EmbedOptions): Promise<EmbedResult[]>
  chat?(messages: ChatMessage[], opts?: ChatOptions): Promise<string>
  /** Streaming chat: invokes onDelta per token chunk; resolves with full text. */
  chatStream?(
    messages: ChatMessage[],
    opts?: ChatOptions,
    onDelta?: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<string>
  /** Cheap reachability/auth check (GET /models where available). */
  test?(): Promise<TestResult>
}
