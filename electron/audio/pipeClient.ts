import { EventEmitter } from 'node:events'
import * as net from 'node:net'

/**
 * Client for the AudioTap.exe named pipe.
 *
 * Frame (server->client), 24-byte header, little-endian:
 *   'AUDP' u32 | source u32 (0=them,1=me) | seq u32 | pcmLen u32 | rms f32 | speech u32 | pcm[pcmLen]
 * Event: 'AUDE' u32 | jsonLen u32 | utf8-json
 * Cmd  (client->server): 'ATCM' u32 | jsonLen u32 | utf8-json
 */

export type Source = 'them' | 'me'

export interface AudioFrame {
  source: Source
  seq: number
  /** 16 kHz mono s16le, 640 bytes (20 ms) */
  pcm: Buffer
  rms: number
  /** energy-VAD hint from the sidecar (informational) */
  speechHint: boolean
}

export interface PipeEvent {
  type: string
  [k: string]: unknown
}

const FRAME_MAGIC = 0x50445541 // 'AUDP'
const EVENT_MAGIC = 0x45445541 // 'AUDE'
const CMD_MAGIC = 0x4d435441 // 'ATCM'
const HEADER = 24

export class AudioPipeClient extends EventEmitter {
  private sock: net.Socket | null = null
  private buf = Buffer.alloc(0)
  private closed = true

  constructor(private pipeName: string) {
    super()
  }

  get connected(): boolean {
    return !this.closed && this.sock != null
  }

  connect(): void {
    if (!this.closed) return
    this.closed = false
    const sock = net.connect(this.pipeName)
    this.sock = sock

    sock.on('data', (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk])
      this.drain()
    })
    sock.on('close', () => {
      this.closed = true
      this.sock = null
      this.emit('disconnected')
    })
    sock.on('error', (err: Error) => {
      this.emit('error', err)
    })
    sock.on('connect', () => this.emit('connected'))
  }

  private drain(): void {
    for (;;) {
      if (this.buf.length < 4) return
      const magic = this.buf.readUInt32LE(0)

      if (magic === FRAME_MAGIC) {
        if (this.buf.length < HEADER) return
        const source: Source = this.buf.readUInt32LE(4) === 0 ? 'them' : 'me'
        const seq = this.buf.readUInt32LE(8)
        const pcmLen = this.buf.readUInt32LE(12)
        const rms = this.buf.readFloatLE(16)
        const speech = this.buf.readUInt32LE(20) === 1
        if (this.buf.length < HEADER + pcmLen) return
        const pcm = this.buf.subarray(HEADER, HEADER + pcmLen)
        this.buf = this.buf.subarray(HEADER + pcmLen)
        this.emit('frame', { source, seq, pcm: Buffer.from(pcm), rms, speechHint: speech } satisfies AudioFrame)
      } else if (magic === EVENT_MAGIC) {
        if (this.buf.length < 8) return
        const jsonLen = this.buf.readUInt32LE(4)
        if (this.buf.length < 8 + jsonLen) return
        try {
          const ev = JSON.parse(this.buf.subarray(8, 8 + jsonLen).toString('utf8')) as PipeEvent
          this.buf = this.buf.subarray(8 + jsonLen)
          this.emit('event', ev)
        } catch {
          this.breakStream()
          return
        }
      } else {
        // Stream desync — force reconnect.
        this.breakStream()
        return
      }
    }
  }

  private breakStream(): void {
    this.buf = Buffer.alloc(0)
    this.sock?.destroy()
  }

  send(cmd: Record<string, unknown>): void {
    if (!this.sock || this.closed) return
    const json = Buffer.from(JSON.stringify(cmd), 'utf8')
    const head = Buffer.alloc(8)
    head.writeUInt32LE(CMD_MAGIC, 0)
    head.writeUInt32LE(json.length, 4)
    this.sock.write(Buffer.concat([head, json]))
  }

  close(): void {
    this.closed = true
    this.send({ cmd: 'exit' })
    this.sock?.destroy()
    this.sock = null
  }
}