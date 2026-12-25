// Diagnostic: capture from a fresh AudioTap instance, feed frames through the
// compiled VadEngine, and speak via TTS mid-run. Reports frame counts, RMS,
// and VAD speech events to isolate capture vs. detection.
// Usage: node scripts/probe-vad.mjs [durationMs]
import net from 'node:net'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import * as path from 'node:path'

const require = createRequire(import.meta.url)
const DURATION = Number(process.argv[2] ?? 16000)
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const PIPE = String.raw`\\.\pipe\openaicaller-probe`
const EXE = path.join(ROOT, 'resources', 'AudioTap', 'AudioTap.exe')
const MODEL = path.join(ROOT, 'resources', 'models', 'silero_vad_16k_sequence.onnx')

const FRAME_MAGIC = 0x50445541
const EVENT_MAGIC = 0x45445541
const CMD_MAGIC = 0x4d435441

const { VadEngine } = require(path.join(ROOT, 'dist-electron', 'electron', 'audio', 'vad.js'))
const vad = new VadEngine(MODEL)
await vad.init()
const vadEvents = []
vad.on('event', (ev) => {
  if (ev.type === 'speech_start' || ev.type === 'speech_end') {
    vadEvents.push(ev)
    console.log(`[vad] ${ev.type} ${ev.source}${ev.durationMs != null ? ` (${ev.durationMs} ms)` : ''}`)
  }
})
vad.on('error', (err) => console.log('[vad] ERROR:', err.message))

const child = spawn(EXE, ['--pipe', PIPE], { stdio: ['ignore', 'ignore', 'pipe'] })
child.stderr.on('data', (d) => process.stderr.write(`[sidecar] ${d}`))

const stats = { frames: { them: 0, me: 0 }, maxRms: { them: 0, me: 0 } }
let buf = Buffer.alloc(0)
let resolveDone
const done = new Promise((r) => (resolveDone = r))

const sock = net.connect(PIPE)
let connected = false
const deadline = Date.now() + 20000
sock.on('error', (err) => {
  if (connected) throw err
  if (Date.now() >= deadline) {
    console.error(`pipe not available: ${err.code}`)
    child.kill()
    process.exit(1)
  }
  setTimeout(() => sock.connect(PIPE), 250)
})
sock.on('connect', () => {
  connected = true
  send({ cmd: 'start' })
  // Speak ~2 s after capture starts so we see baseline silence first.
  setTimeout(() => {
    const tts = spawn('powershell.exe', [
      '-NoProfile', '-Command',
      "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak('This is a live test of the voice activity detection system. The interviewer is speaking right now, so the detector should fire while this sentence plays.'); $s.Dispose()",
    ])
    tts.on('exit', () => console.log('[probe] TTS finished'))
  }, 2000)
  setTimeout(() => {
    send({ cmd: 'exit' })
    sock.destroy()
    child.kill()
    resolveDone()
  }, DURATION)
})

function send(cmd) {
  const head = Buffer.alloc(8)
  head.writeUInt32LE(CMD_MAGIC, 0)
  const body = Buffer.from(JSON.stringify(cmd))
  head.writeUInt32LE(body.length, 4)
  sock.write(Buffer.concat([head, body]))
}

sock.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk])
  for (;;) {
    if (buf.length < 4) return
    const magic = buf.readUInt32LE(0)
    if (magic === FRAME_MAGIC) {
      if (buf.length < 24) return
      const source = buf.readUInt32LE(4) === 0 ? 'them' : 'me'
      const pcmLen = buf.readUInt32LE(12)
      const rms = buf.readFloatLE(16)
      if (buf.length < 24 + pcmLen) return
      stats.frames[source]++
      stats.maxRms[source] = Math.max(stats.maxRms[source], rms)
      vad.feed(source, new Int16Array(buf.buffer, buf.byteOffset + 24, pcmLen >> 1))
      buf = buf.subarray(24 + pcmLen)
    } else if (magic === EVENT_MAGIC) {
      if (buf.length < 8) return
      const jl = buf.readUInt32LE(4)
      if (buf.length < 8 + jl) return
      try {
        const ev = JSON.parse(buf.subarray(8, 8 + jl).toString('utf8'))
        if (ev.type === 'error') console.log('[sidecar-event]', JSON.stringify(ev))
        buf = buf.subarray(8 + jl)
      } catch {
        buf = Buffer.alloc(0)
      }
    } else {
      break
    }
  }
})

await done
vad.dispose()

// Give queued inference a moment to flush.
await new Promise((r) => setTimeout(r, 500))

console.log(JSON.stringify({
  framesThem: stats.frames.them,
  framesMe: stats.frames.me,
  maxRmsThem: +stats.maxRms.them.toFixed(4),
  maxRmsMe: +stats.maxRms.me.toFixed(4),
  vadEvents: vadEvents.map((e) => `${e.type}:${e.source}${e.durationMs != null ? `:${e.durationMs}ms` : ''}`),
}, null, 2))