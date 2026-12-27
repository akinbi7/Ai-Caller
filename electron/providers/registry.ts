import { OpenAiCompatibleClient } from './openaiCompatible'
import type { ProviderClient, ProviderConfig } from './types'

/**
 * Provider registry: built-in presets + a factory that turns a
 * ProviderConfig (+ a key resolver) into a live client.
 *
 * "All kinds of AI API keys" is served by the OpenAI-compatible dialect:
 * OpenAI, Groq, OpenRouter, Anthropic (compat), Mistral, Together, Fireworks,
 * DeepSeek, xAI and local servers (Ollama, LM Studio, vLLM, llama.cpp-server)
 * all differ only by base URL + model. Providers with a different wire shape
 * (e.g. Deepgram's native STT API) plug in here as extra `kind`s later —
 * `buildClient` is the single extension point.
 */

export const PRESET_PROVIDERS: ProviderConfig[] = [
  {
    id: 'openai',
    kind: 'openai-compatible',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    preset: true,
  },
  {
    id: 'groq',
    kind: 'openai-compatible',
    label: 'Groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    preset: true,
  },
  {
    id: 'openrouter',
    kind: 'openai-compatible',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    preset: true,
  },
  {
    id: 'nvidia',
    kind: 'openai-compatible',
    label: 'NVIDIA NIM',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'meta/llama-3.1-8b-instruct',
    preset: true,
 },
  {
    id: 'llama-server',
    kind: 'openai-compatible',
    label: 'llama.cpp server (local)',
    baseUrl: 'http://localhost:8080/v1',
    defaultModel: 'local-model',
    preset: true,
  },
  {
    id: 'anthropic',
    kind: 'openai-compatible',
    label: 'Anthropic (OpenAI-compat)',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-3-5-haiku-latest',
    preset: true,
  },
  {
    id: 'ollama',
    kind: 'openai-compatible',
    label: 'Ollama (local server)',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.2',
    preset: true,
  },
  {
    id: 'lmstudio',
    kind: 'openai-compatible',
    label: 'LM Studio (local server)',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: 'local-model',
    preset: true,
  },
]

export function getPreset(id: string): ProviderConfig | undefined {
  return PRESET_PROVIDERS.find((p) => p.id === id)
}

/**
 * Build a client for a provider config. `getApiKey` resolves the secret at
 * call time (SecureStore), so key material never lives in the config.
 * Returns null for unknown kinds (future adapters extend the switch).
 */
export function buildClient(
  config: ProviderConfig,
  getApiKey: () => string | null,
): ProviderClient | null {
  switch (config.kind) {
    case 'openai-compatible':
      return new OpenAiCompatibleClient({ config, getApiKey })
    default:
      return null
  }
}
