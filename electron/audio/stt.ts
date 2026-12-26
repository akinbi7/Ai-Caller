import { app } from 'electron'
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { buildWav, cleanWhisperOutput } from './wav'
import { resolveBundledResource } from './paths'

export type SttSource = 'them' | 'me'

export interface SttInfo {
  available: boolean
  exePath: string
  modelPath: string
  language: string
  /** why it is unavailable (only set when available === false) */
  reason?: string
}

/**
 * Local speech-to-text via the whisper.cpp CLI — no API keys, no network,
 * nothing leaves the machine.
 *
 * Each VAD utterance (16 kHz mono s16le, pre-roll included) is written to a
 * temp WAV and transcribed by `whisper-cli.exe` as a subprocess. Subprocess
 * (rather than a native binding) keeps model swapping trivial, isolates
 * crashes, and works with any stock whisper.cpp build.
 *
 * Queues are per source: utterances of one speaker transcribe in order; the
 * two speakers can overlap. A failed/slow utterance is dropped (logged) and
 * the queue continues — transcription must never stall the capture pipeline.
 *
 * Swapping models needs no code change:
 *   - env:  WHISPER_EXE / WHISPER_MODEL / WHISPER_LANG
 *   - file: <userData>/whisper-config.json  { "exe"?, "model"?, "language"? }
 *     (relative "model" paths resolve against resources/whisper/)
 *   - default: resources/whisper/whisper-cli.exe + models/ggml-tiny.en.bin
 */

const TRANSCRIBE_TIMEOUT_MS = 60_000
const WHISPER_THREADS = '4'

interface WhisperConfig {
  exe?: string
  model?: string
  language?: string
}

interface Resolved {
  exePath: string
  modelPath: string
  language: string
  reason?: string
}

export class WhisperStt {
  private chains: Record<SttSource, Promise<unknown>> = {
    them: Promise.resolve(),
    me: Promise.resolve(),
  }
  private cached: Resolved | null = null

  /** Drop the cached config (call after a settings change). */
  reload(): void {
    this.cached = null
  }

  /** Resolved config + availability. Cheap to call repeatedly. */
  info(): SttInfo {
    const r = this.load()
    return {
      available: r.reason == null,
      exePath: r.exePath,
      modelPath: r.modelPath,
      language: r.language,
      reason: r.reason,
    }
  }

  /**
   * Transcribe one utterance. Resolves with the transcript text ('' on
   * failure or when whisper is unavailable) — never rejects. Per-source
   * ordering is preserved; results arrive as soon as each utterance finishes.
   */
  transcribe(source: SttSource, pcm: Int16Array): Promise<string> {
    const task = this.chains[source].then(
      () => this.run(source, pcm),
      () => this.run(source, pcm), // previous failure must not block the queue
    )
    this.chains[source] = task.then(
      () => undefined,
      () => undefined,
    )
    return task
  }

  private load(): Resolved {
    if (this.cached) return this.cached

    let fileCfg: WhisperConfig = {}
    try {
      const p = path.join(app.getPath('userData'), 'whisper-config.json')
      if (fs.existsSync(p)) fileCfg = JSON.parse(fs.readFileSync(p, 'utf8')) as WhisperConfig
    } catch {
      /* bad config file — fall back to env/defaults */
    }

    const exePath =
      process.env.WHISPER_EXE ||
      fileCfg.exe ||
      resolveBundledResource('whisper', 'whisper-cli.exe')
    const rawModel =
      process.env.WHISPER_MODEL || fileCfg.model || path.join('models', 'ggml-tiny.en.bin')
    const modelPath = path.isAbsolute(rawModel)
      ? rawModel
      : resolveBundledResource('whisper', rawModel)
    const language = process.env.WHISPER_LANG || fileCfg.language || 'en'

    let reason: string | undefined
    if (!fs.existsSync(exePath)) {
      reason = `whisper-cli not found at ${exePath} - run scripts\\fetch-whisper.ps1`
    } else if (!fs.existsSync(modelPath)) {
      reason = `Whisper model not found at ${modelPath} - run scripts\\fetch-whisper.ps1`
    }
    this.cached = { exePath, modelPath, language, reason }
    return this.cached
  }

  private async run(source: SttSource, pcm: Int16Array): Promise<string> {
    const cfg = this.load()
    if (cfg.reason) {
      // Logged per utterance would be noisy; info() surfaces it in the UI.
      return ''
    }

    const dir = path.join(os.tmpdir(), 'openaicaller-stt')
    fs.mkdirSync(dir, { recursive: true })
    const wav = path.join(
      dir,
      `${Date.now()}-${source}-${Math.random().toString(36).slice(2)}.wav`,
    )
    fs.writeFileSync(wav, buildWav(pcm))

    const t0 = Date.now()
    try {
      const text = await this.spawnTranscribe(cfg, wav)
      // Whisper emits "[BLANK_AUDIO]" for silence fragments that still pass
      // VAD; never show those as transcript lines.
      if (!text || /^\[blank_audio\]$/i.test(text)) return ''
      console.log(`[stt] ${source}: ${text.length} chars in ${Date.now() - t0} ms`)
      return text
    } finally {
      fs.unlink(wav, () => undefined) // best-effort cleanup; nothing sensitive remains
    }
  }

  private spawnTranscribe(cfg: Resolved, wav: string): Promise<string> {
    return new Promise((resolve) => {
      let child: ReturnType<typeof spawn>
      try {
        child = spawn(
          cfg.exePath,
          [
            '-m', cfg.modelPath,
            '-f', wav,
            '-l', cfg.language,
            '-nt', // no timestamps
            '-np', // print results only
            '-t', WHISPER_THREADS,
          ],
          { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
        )
      } catch (err) {
        console.error('[stt] spawn failed:', err instanceof Error ? err.message : err)
        resolve('')
        return
      }

      let out = ''
      let err = ''
      const timer = setTimeout(() => child.kill(), TRANSCRIBE_TIMEOUT_MS)
      // 'pipe' stdio guarantees these exist at runtime; optional chaining
      // satisfies strict null checks.
      child.stdout?.on('data', (d: Buffer) => {
        out += d.toString('utf8')
      })
      child.stderr?.on('data', (d: Buffer) => {
        err += d.toString('utf8')
      })
      child.on('error', (e) => {
        clearTimeout(timer)
        console.error('[stt] whisper error:', e.message)
        resolve('')
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        if (code !== 0) {
          console.error(`[stt] whisper exit ${code}: ${err.slice(-300)}`)
          resolve('')
          return
        }
        resolve(cleanWhisperOutput(out))
      })
    })
  }
}