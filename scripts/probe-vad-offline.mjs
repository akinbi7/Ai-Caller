// Offline check: feed a WAV through the compiled VadEngine as 320-sample
// (20 ms) frames and report speech events. Usage: node scripts/probe-vad-offline.mjs <wav>
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as path from 'node:path'
import * as fs from 'node:fs'

const require = createRequire(import.meta.url)
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const WAV = path.resolve(process.argv[2] ?? 'capture-them.wav')

const { VadEngine } = require(path.join(ROOT, 'dist-electron', 'electron', 'audio', 'vad.js'))

const raw = fs.readFileSync(WAV)
let off = 12
let pcm = null
let sampleRate = 0
while (off + 8 <= raw.length) {
  const id = raw.toString('ascii', off, off + 4)
  const size = raw.readUInt32LE(off + 4)
  if (id === 'fmt ') sampleRate = raw.readUInt32LE(off + 12)
  else if (id === 'data') {
    pcm = new Int16Array(raw.buffer, raw.byteOffset + off + 8, size >> 1)
    break
  }
  off += 8 + size + (size & 1)
}
if (!pcm || sampleRate !== 16000) throw new Error('expected 16 kHz mono PCM wav')

const vad = new VadEngine(path.join(ROOT, 'resources', 'models', 'silero_vad_16k_sequence.onnx'))
await vad.init()
const events = []
vad.on('event', (ev) => {
  if (ev.type === 'speech') return // too chatty; only transitions matter here
  events.push(ev)
  console.log(`[vad] ${ev.type} ${ev.source}${ev.durationMs != null ? ` (${ev.durationMs} ms utterance)` : ''}`)
})
vad.on('error', (e) => console.log('[vad] ERROR:', e.message))

const FRAME = 320
for (let i = 0; i + FRAME <= pcm.length; i += FRAME) vad.feed('them', pcm.subarray(i, i + FRAME))

// Let the queued inference chain drain.
await new Promise((r) => setTimeout(r, 5000))
vad.dispose()

console.log(JSON.stringify({
  seconds: +(pcm.length / sampleRate).toFixed(1),
  events: events.map((e) => `${e.type}:${e.source}${e.durationMs != null ? `:${e.durationMs}ms` : ''}`),
}, null, 2))