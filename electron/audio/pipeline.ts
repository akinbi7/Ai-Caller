import { EventEmitter } from 'node:events'
import type { PipelineStatus, VadState } from '../../src/shared/ipc'
import { AudioPipeClient, type AudioFrame, type Source } from './pipeClient'
import { killSidecar, SIDECAR_PIPE, spawnSidecar } from './sidecar'
import { VadEngine, type VadEvent } from './vad'

/**
 * M2 audio pipeline: AudioTap sidecar -> named pipe -> Silero VAD.
 *
 * M6 lifecycle: the pipe connection is prepared once at launch (VAD loaded,
 * sidecar connected), but frame streaming is GATED by the session — it only
 * runs while `setCapturing(true)` (session 'live'). Pause/end stop streaming
 * without tearing down the connection, so resume is instant; the capture gate
 * is re-applied automatically on (re)connect.
 *
 * Emits:
 *  - 'state'  (VadState)          on speech_start/speech_end transitions
 *  - 'status' (PipelineStatus)    'listening' while capturing, else 'stopped'
 *
 * Privacy: everything stays in this process. No audio is written to disk and
 * nothing leaves the machine.
 */

const RECONNECT_DELAYS_MS = [500, 1000, 2000, 5000]

export class AudioPipeline extends EventEmitter {
  private vad: VadEngine | null = null
  private client: AudioPipeClient | null = null
  private speaking: VadState = { them: false, me: false }
  private prepared = false
  private capturing = false
  private connected = false
  private attempt = 0
  private reconnectTimer: NodeJS.Timeout | null = null
  /** Interviewer-only: ignore the candidate's mic ("me") frames entirely. */
  private interviewerOnly = true

  setInterviewerOnly(on: boolean): void {
    this.interviewerOnly = on
  }

  get vadReady(): boolean {
    return this.vad?.ready ?? false
  }

  get isCapturing(): boolean {
    return this.capturing
  }

  /** Idempotent. Loads the VAD model and connects the sidecar. Capture stays off. */
  async prepare(modelPath: string): Promise<void> {
    if (this.prepared) return
    this.prepared = true
    if (!this.vad) {
      this.vad = new VadEngine(modelPath)
      await this.vad.init()
      this.vad.on('event', (ev: VadEvent) => this.onVadEvent(ev))
      this.vad.on('error', (err: Error) => console.error('[pipeline] VAD error:', err.message))
    }
    console.log('[pipeline] VAD ready; connecting to sidecar')
    this.connect()
  }

  /** Gate frame streaming. Session 'live' -> true; idle/paused/ended -> false. */
  setCapturing(on: boolean): void {
    this.capturing = on
    if (!this.connected) {
      this.setStatus('stopped') // re-applied on (re)connect
      return
    }
    try {
      this.client?.send({ cmd: on ? 'start' : 'stop' })
    } catch {
      /* client gone; reconnect re-applies */
    }
    this.setStatus(on ? 'listening' : 'stopped')
    console.log(`[pipeline] capturing=${on}`)
  }

  private connect(): void {
    if (!this.prepared) return
    spawnSidecar() // idempotent: restarts the sidecar if it died
    const client = new AudioPipeClient(SIDECAR_PIPE)
    this.client = client

    client.on('connected', () => {
      this.attempt = 0
      this.connected = true
      // Re-apply the capture gate on (re)connect.
      if (this.capturing) {
        client.send({ cmd: 'start' })
        this.setStatus('listening')
      } else {
        this.setStatus('stopped')
      }
      console.log(`[pipeline] pipe connected; capturing=${this.capturing}`)
    })

    client.on('frame', (f: AudioFrame) => {
      // Interviewer-only: the copilot answers from the interviewer (loopback);
      // the candidate's own mic is not VAD'd, transcribed, or shown.
      if (this.interviewerOnly && f.source === 'me') return
      // 640-byte s16le mono frame = 320 samples = 20 ms, exactly what the VAD consumes.
      this.vad?.feed(f.source, new Int16Array(f.pcm.buffer, f.pcm.byteOffset, f.pcm.length >> 1))
    })

    client.on('event', (ev) => {
      if (ev.type === 'error') {
        console.error(`[pipeline] sidecar ${String(ev.source ?? '?')}: ${String(ev.message ?? '')}`)
      } else if (ev.type === 'devices') {
        const render = Array.isArray(ev.render) ? ev.render.length : 0
        const capture = Array.isArray(ev.capture) ? ev.capture.length : 0
        console.log(`[pipeline] audio devices: ${render} render, ${capture} capture`)
      }
    })

    client.on('disconnected', () => {
      this.connected = false
      this.scheduleReconnect()
    })
    client.on('error', (err) => {
      // ENOENT while the sidecar is still extracting its bundle is normal at
      // startup; 'close' follows and drives the backoff reconnect.
      console.error('[pipeline] pipe error:', err.message)
    })

    client.connect()
  }

  private scheduleReconnect(): void {
    if (!this.prepared || this.reconnectTimer) return
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)]
    this.attempt++
    this.setStatus('reconnecting')
    console.log(`[pipeline] reconnecting in ${delay} ms (attempt ${this.attempt})`)
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      this.client = null
      this.connect()
    }, delay)
  }

  private onVadEvent(ev: VadEvent): void {
    // Raw events for downstream consumers (M3 STT listens for speech_end).
    this.emit('vad-event', ev)
    if (ev.type === 'speech_start') {
      console.log(`[vad] ${ev.source} speech started`)
      this.setSpeaking(ev.source, true)
    } else if (ev.type === 'speech_end') {
      console.log(`[vad] ${ev.source} speech ended (${ev.durationMs} ms utterance)`)
      this.setSpeaking(ev.source, false)
    }
  }

  private setSpeaking(source: Source, on: boolean): void {
    if (this.speaking[source] === on) return
    this.speaking = { ...this.speaking, [source]: on }
    this.emit('state', { ...this.speaking } satisfies VadState)
  }

  private setStatus(s: PipelineStatus): void {
    this.emit('status', s)
  }

  /** Full teardown (app quit): stop streaming, disconnect, dispose VAD, kill sidecar. */
  dispose(): void {
    this.capturing = false
    this.prepared = false
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    try {
      this.client?.send({ cmd: 'stop' })
    } catch {
      /* client already gone */
    }
    this.client?.close()
    this.client = null
    this.connected = false
    this.speaking = { them: false, me: false }
    this.emit('state', { ...this.speaking })
    this.setStatus('stopped')
    this.vad?.dispose()
    this.vad = null
    killSidecar()
    console.log('[pipeline] disposed')
  }
}