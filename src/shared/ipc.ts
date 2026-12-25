/**
 * Typed IPC contract between main process and overlay renderer.
 * Single source of truth — both sides import from here.
 */

/** AudioTap sidecar location/health (packaged: resources\AudioTap via extraResources) */
export interface SidecarInfo {
  exePath: string
  exists: boolean
  running: boolean
}

/** Which sources currently have active speech (Silero VAD, M2) */
export interface VadState {
  them: boolean
  me: boolean
}

/** Audio pipeline liveness (sidecar pipe + VAD) */
export type PipelineStatus = 'listening' | 'reconnecting' | 'offline' | 'stopped'

/** Local speech-to-text (whisper.cpp) availability + resolved paths */
export interface SttInfo {
  available: boolean
  exePath: string
  modelPath: string
  language: string
  reason?: string
}

export interface Capabilities {
  /** Windows build number, e.g. 26200 for Win11 24H2 */
  osBuild: number
  /** true when build >= 19041 (Win10 2004+): WDA_EXCLUDEFROMCAPTURE works */
  contentProtectionSupported: boolean
  osRelease: string
  /** true when a render (loopback) device is present */
  loopbackDevicePresent: boolean
  /** true when a capture (mic) device is present */
  micDevicePresent: boolean
  networkOnline: boolean
  /** AudioTap.exe sidecar status */
  sidecar: SidecarInfo
  /** Local STT (whisper.cpp) status */
  stt: SttInfo
}

export type TranscriptSource = 'them' | 'me'

export interface TranscriptLine {
  id: string
  source: TranscriptSource
  text: string
  /** interim (greyed) vs final (solid) */
  final: boolean
  ts: number
}

export type ConnStatus = 'live' | 'reconnecting' | 'offline' | 'standby'

export interface AnswerCard {
  id: string
  question: string
  /** streamed-in cue bullets */
  bullets: string[]
  done: boolean
  mode: 'auto' | 'manual' | 'shorter' | 'expand'
}

/** Renderer -> main */
export interface RendererApi {
  capabilities(): Promise<Capabilities>
  hideOverlay(): Promise<boolean>
  showOverlay(): Promise<boolean>
  setOpacity(v: number): Promise<void>
  setClickThrough(on: boolean): Promise<boolean>
  /** session lifecycle (wired in M6) */
  startSession(): Promise<void>
  endSession(): Promise<void>
  answerNow(): Promise<void>
  answerShorter(): Promise<void>
  answerExpand(): Promise<void>
  setAnswerMode(mode: 'auto' | 'manual'): Promise<void>
}

  /** Main -> renderer push events */
export interface MainEvents {
  'transcript:update': (lines: TranscriptLine[]) => void
  'status:change': (status: ConnStatus) => void
  'answer:delta': (card: AnswerCard) => void
  'answer:done': (card: AnswerCard) => void
  'overlay:clickthrough': (on: boolean) => void
  'gap:update': (gap: GapItem[]) => void
  'vad:state': (state: VadState) => void
  'pipeline:status': (status: PipelineStatus) => void
}

export interface GapItem {
  requirement: string
  status: 'matched' | 'partial' | 'missing'
  bridge?: string
}

declare global {
  interface Window {
    api: RendererApi
    on<K extends keyof MainEvents>(event: K, cb: MainEvents[K]): void
  }
}
