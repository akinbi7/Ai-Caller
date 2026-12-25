// Goertzel band-energy analysis of a 16 kHz mono s16 WAV. Speech concentrates
// energy below ~4 kHz with harmonic peaks; byte-swap/corruption spreads it.
// Usage: node scripts/probe-spectrum.mjs <wav>
import { fileURLToPath } from 'node:url'
import * as path from 'node:path'
import * as fs from 'node:fs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const WAV = path.resolve(process.argv[2] ?? 'capture-them.wav')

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
if (!pcm) throw new Error('no data chunk')

const BANDS = [80, 160, 320, 640, 1250, 2500, 5000, 7500]

function goertzel(samples, start, len, freq, sr) {
  const w = (2 * Math.PI * freq) / sr
  const coeff = 2 * Math.cos(w)
  let s0 = 0
  let s1 = 0
  let s2 = 0
  for (let i = start; i < start + len; i++) {
    s0 = samples[i] + coeff * s1 - s2
    s2 = s1
    s1 = s0
  }
  return Math.sqrt(s1 * s1 + s2 * s2 - coeff * s1 * s2) / len
}

function analyze(label, start, len) {
  const mags = BANDS.map((f) => goertzel(pcm, start, len, f, sampleRate))
  const total = mags.reduce((a, b) => a + b, 0) || 1
  console.log(`${label}:`)
  BANDS.forEach((f, i) => {
    const pct = ((mags[i] / total) * 100).toFixed(1)
    console.log(`  ${String(f).padStart(5)} Hz: mag=${mags[i].toFixed(4).padStart(9)}  (${pct}% of band energy)`)
  })
}

const sr = sampleRate
analyze('first 2 s', 0, 2 * sr)
analyze('middle 4 s', Math.floor(pcm.length / 2 - 2 * sr), 4 * sr)
analyze('last 2 s', pcm.length - 2 * sr, 2 * sr)