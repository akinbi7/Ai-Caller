// Live smoke test for AudioTap.exe: spawn it, connect to the named pipe,
// start capture, and verify frames flow from BOTH sources with sane framing.
// Usage: node scripts/test-audiotap.mjs [durationMs]
import net from 'node:net'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as path from 'node:path'

const DURATION = Number(process.argv[2] ?? 4000)
const PIPE = String.raw`\\.\pipe\openaicaller-audit-test`
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const EXE = process.env.AUDIOTAP_EXE ?? path.join(ROOT, 'resources', 'AudioTap', 'AudioTap.exe')

const FRAME_MAGIC = 0x50445541
const EVENT_MAGIC = 0x45445541
const CMD_MAGIC = 0x4d435441

const child = spawn(EXE, ['--pipe', PIPE], { stdio: ['ignore', 'pipe', 'pipe'] })
child.stderr.on('data', (d) => process.stderr.write(`[sidecar] ${d}`))

const stats = { them: 0, me: 0, events: [], maxRms: { them: 0, me: 0 }, bytes: { them: 0, me: 0 } }
let buf = Buffer.alloc(0)
let resolveDone

const done = new Promise((r) => (resolveDone = r))

// The sidecar is a self-contained single-file .NET app: bundle extraction +
// startup takes seconds, and the pipe only exists once ServeAsync begins.
// Retry the connect until the pipe appears (or give up after CONNECT_TIMEOUT).
const CONNECT_TIMEOUT = 20000
const connectDeadline = Date.now() + CONNECT_TIMEOUT
const sock = net.connect(PIPE)
let connected = false

sock.on('error', (err) => {
  if (connected) throw err // post-connect errors are real failures
  if (Date.now() >= connectDeadline) {
    console.error(`[test] pipe ${PIPE} not available after ${CONNECT_TIMEOUT} ms: ${err.code}`)
    child.kill()
    process.exit(1)
  }
  setTimeout(() => sock.connect(PIPE), 250)
})

sock.on('connect', () => {
  connected = true
  const cmd = Buffer.alloc(8)
  cmd.writeUInt32LE(CMD_MAGIC, 0)
  const body = Buffer.from(JSON.stringify({ cmd: 'start' }))
  cmd.writeUInt32LE(body.length, 4)
  sock.write(Buffer.concat([cmd, body]))
  // Capture window starts once we're actually connected.
  setTimeout(() => {
    const stop = Buffer.alloc(8)
    stop.writeUInt32LE(CMD_MAGIC, 0)
    const body = Buffer.from(JSON.stringify({ cmd: 'exit' }))
    stop.writeUInt32LE(body.length, 4)
    try { sock.write(Buffer.concat([stop, body])) } catch {}
    sock.destroy()
    child.kill()
    resolveDone()
  }, DURATION)
})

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
      stats[source]++
      stats.bytes[source] += pcmLen
      stats.maxRms[source] = Math.max(stats.maxRms[source], rms)
      buf = buf.subarray(24 + pcmLen)
    } else if (magic === EVENT_MAGIC) {
      if (buf.length < 8) return
      const jl = buf.readUInt32LE(4)
      if (buf.length < 8 + jl) return
      try {
        const ev = JSON.parse(buf.subarray(8, 8 + jl).toString('utf8'))
        stats.events.push(ev)
        if (ev.type === 'error') process.stderr.write(`[sidecar-event] ${JSON.stringify(ev)}\n`)
        buf = buf.subarray(8 + jl)
      } catch {
        buf = Buffer.alloc(0)
      }
    } else {
      break // desync
    }
  }
})

await done

const ok = stats.them > 0 && stats.me > 0
const report = {
  result: ok ? 'PASS' : 'FAIL',
  durationMs: DURATION,
  framesThem: stats.them,
  framesMe: stats.me,
  bytesThem: stats.bytes.them,
  bytesMe: stats.bytes.me,
  maxRmsThem: +stats.maxRms.them.toFixed(4),
  maxRmsMe: +stats.maxRms.me.toFixed(4),
  eventTypes: [...new Set(stats.events.map((e) => e.type))],
}
console.log(JSON.stringify(report, null, 2))
process.exit(ok ? 0 : 1)