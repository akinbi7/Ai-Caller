import { EventEmitter } from 'node:events'

/**
 * Silero VAD (onnxruntime-node) endpointing engine — sequence-model variant.
 *
 * Spec: 1.5 s endpointing, 500 ms pre-roll so onsets aren't clipped. Endpointing
 * is deliberately short so the transcript appears fast; the "is the question
 * finished?" gate in main.ts joins mid-sentence fragments, so a short endpoint
 * no longer chops a question into pieces.
 * Input: 16 kHz mono s16le frames of 320 samples (20 ms).
 *
 * Uses silero_vad_16k_sequence.onnx — the batched export of the same
 * computation as the streaming model. Each row is 64 context samples +
 * 512 frame samples; h/c state ([1,1,128] each) carries across blocks.
 * The streaming ONNX export produces degenerate probabilities under
 * onnxruntime-node (verified 2026-12: speech and tones both score ~0.04
 * regardless of content); the sequence export is bit-exact per frame per
 * upstream docs and detects reliably.
 *
 * feed() is sync; windowing + inference run queued per source. Blocks of
 * BLOCK_MIN..BLOCK_MAX windows (64..512 ms of audio) amortize ONNX calls;
 * both streams are continuous (the sidecar emits silence when idle), so
 * blocks always fill.
 */

export type VadSource = 'them' | 'me'

export type VadEvent =
  | { type: 'speech_start'; source: VadSource }
  /** One 512-sample (32 ms) voiced window as s16le. */
  | { type: 'speech'; source: VadSource; pcm: Int16Array }
  | { type: 'speech_end'; source: VadSource; pcm: Int16Array; durationMs: number }

const WINDOW = 512 // Silero frame at 16 kHz (32 ms)
const CONTEXT = 64 // context samples preceding each frame
const THRESHOLD = 0.5
const ENDPOINT_MS = 1500
const PREROLL_FRAMES = 25 // 25 x 20 ms = 500 ms pre-roll
const BLOCK_MIN = 2 // windows per ONNX call, lower bound
const BLOCK_MAX = 16 // windows per ONNX call, upper bound
const STATE_LEN = 128 // h/c shape [1, 1, 128]
const WINDOW_MS = (WINDOW / 16000) * 1000 // 32 ms
const ROW = CONTEXT + WINDOW

/* eslint-disable @typescript-eslint/no-explicit-any */
type OrtModule = typeof import('onnxruntime-node')
/* eslint-enable @typescript-eslint/no-explicit-any */

interface Machine {
  pending: Float32Array // normalized samples awaiting windowing
  pendingLen: number
  tail: Float32Array // trailing CONTEXT samples of the last windowed sample
  hasTail: boolean
  h: Float32Array
  c: Float32Array
  inSpeech: boolean
  silenceMs: number
  speechMs: number
  preroll: Int16Array[]
  utterance: Int16Array[]
  utteranceSamples: number
  chain: Promise<void>
}

function newMachine(): Machine {
  return {
    pending: new Float32Array(WINDOW * BLOCK_MAX),
    pendingLen: 0,
    tail: new Float32Array(CONTEXT),
    hasTail: false,
    h: new Float32Array(STATE_LEN),
    c: new Float32Array(STATE_LEN),
    inSpeech: false,
    silenceMs: 0,
    speechMs: 0,
    preroll: [],
    utterance: [],
    utteranceSamples: 0,
    chain: Promise.resolve(),
  }
}

export class VadEngine extends EventEmitter {
  private session: any = null
  private ort: OrtModule | null = null
  private machines = new Map<VadSource, Machine>()
  private disposed = false

  constructor(private modelPath: string) {
    super()
  }

  async init(): Promise<void> {
    this.ort = (await import('onnxruntime-node')) as OrtModule
    this.session = await this.ort.InferenceSession.create(this.modelPath, {
      executionProviders: ['cpu'],
    })
  }

  get ready(): boolean {
    return this.session != null && !this.disposed
  }

  private machine(source: VadSource): Machine {
    let m = this.machines.get(source)
    if (!m) {
      m = newMachine()
      this.machines.set(source, m)
    }
    return m
  }

  /** Feed one 20 ms frame (320 s16 samples). Inference runs queued per source. */
  feed(source: VadSource, pcm: Int16Array): void {
    if (this.disposed) return
    const m = this.machine(source)

    // Pre-roll: always keep the last 500 ms of raw frames.
    m.preroll.push(pcm)
    if (m.preroll.length > PREROLL_FRAMES) m.preroll.shift()

    this.appendSamples(m, pcm)

    const complete = Math.floor(m.pendingLen / WINDOW)
    if (complete === 0) return
    const toRun = Math.min(complete, BLOCK_MAX)
    if (toRun < BLOCK_MIN) return // wait for more samples to batch

    m.chain = m.chain
      .then(() => this.runBlock(source, m, toRun))
      .catch((err) => {
        this.emit('error', err)
      })
  }

  private appendSamples(m: Machine, pcm: Int16Array): void {
    if (m.pendingLen + pcm.length > m.pending.length) {
      const bigger = new Float32Array(Math.max(m.pending.length * 2, m.pendingLen + pcm.length))
      bigger.set(m.pending.subarray(0, m.pendingLen))
      m.pending = bigger
    }
    for (let i = 0; i < pcm.length; i++) m.pending[m.pendingLen + i] = pcm[i] / 32768
    m.pendingLen += pcm.length
  }

  private async runBlock(source: VadSource, m: Machine, requested: number): Promise<void> {
    if (this.disposed || !this.session || !this.ort) return
    // Clamp: more samples may have arrived (or blocks merged) since queueing.
    const windows = Math.min(requested, Math.floor(m.pendingLen / WINDOW))
    if (windows === 0) return

    // Build rows: [context(64) | frame(512)] per window. Row 0's context comes
    // from the previous block's tail (zeros at stream start); later rows reuse
    // the previous row's frame tail — exactly the upstream frame_blocks layout.
    const block = new Float32Array(windows * ROW)
    for (let w = 0; w < windows; w++) {
      const rowOff = w * ROW
      const srcOff = w * WINDOW
      block.set(m.pending.subarray(srcOff, srcOff + WINDOW), rowOff + CONTEXT)
      if (w === 0) {
        if (m.hasTail) block.set(m.tail, rowOff)
      } else {
        const prevTail = (w - 1) * ROW + CONTEXT + (WINDOW - CONTEXT)
        block.copyWithin(rowOff, prevTail, prevTail + CONTEXT)
      }
    }

    // Consume the windowed samples; remember the tail for the next block.
    const consumed = windows * WINDOW
    const tailStart = consumed - CONTEXT
    if (tailStart >= 0) {
      m.tail.set(m.pending.subarray(tailStart, consumed))
      m.hasTail = true
    }
    m.pending.copyWithin(0, consumed, m.pendingLen)
    m.pendingLen -= consumed

    const res = await this.session.run({
      input: new this.ort.Tensor('float32', block, [windows, ROW]),
      h: new this.ort.Tensor('float32', m.h, [1, 1, STATE_LEN]),
      c: new this.ort.Tensor('float32', m.c, [1, 1, STATE_LEN]),
    })
    m.h = Float32Array.from(res.hn.data)
    m.c = Float32Array.from(res.cn.data)
    const probs = res.speech_probs.data

    for (let w = 0; w < windows; w++) {
      const speech = Number(probs[w]) >= THRESHOLD
      const rowOff = w * ROW + CONTEXT

      if (speech && !m.inSpeech) {
        m.inSpeech = true
        m.silenceMs = 0
        m.speechMs = 0
        // Start the utterance with the 500 ms pre-roll.
        m.utterance = [...m.preroll]
        m.utteranceSamples = m.preroll.reduce((n, f) => n + f.length, 0)
        this.emit('event', { type: 'speech_start', source } satisfies VadEvent)
      }

      if (m.inSpeech) {
        m.speechMs += WINDOW_MS
        const winI16 = new Int16Array(WINDOW)
        for (let i = 0; i < WINDOW; i++) winI16[i] = Math.round(block[rowOff + i] * 32767)
        m.utterance.push(winI16)
        m.utteranceSamples += WINDOW
        m.silenceMs = speech ? 0 : m.silenceMs + WINDOW_MS

        this.emit('event', { type: 'speech', source, pcm: winI16 } satisfies VadEvent)

        if (!speech && m.silenceMs >= ENDPOINT_MS) {
          const total = concatI16(m.utterance, m.utteranceSamples)
          m.inSpeech = false
          m.utterance = []
          m.utteranceSamples = 0
          m.silenceMs = 0
          this.emit('event', {
            type: 'speech_end',
            source,
            pcm: total,
            durationMs: Math.round(m.speechMs),
          } satisfies VadEvent)
        }
      }
    }
  }

  dispose(): void {
    this.disposed = true
    try {
      this.session?.release?.()
    } catch {
      /* already released */
    }
    this.session = null
  }
}

function concatI16(parts: Int16Array[], total: number): Int16Array {
  const out = new Int16Array(total)
  let o = 0
  for (const p of parts) {
    const n = Math.min(p.length, total - o)
    out.set(p.subarray(0, n), o)
    o += n
    if (o >= total) break
  }
  return out
}
