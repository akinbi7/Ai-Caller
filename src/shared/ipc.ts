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

/** M4 library document kinds */
export type DocKind = 'cv' | 'jd' | 'note' | 'profile'

export interface LibraryDoc {
  id: number
  kind: DocKind
  title: string
  chunks: number
  ingestedAt: number
  /** JD only: the document gap analysis runs against */
  active: boolean
}

export interface LibProgress {
  phase: 'reading' | 'chunking' | 'embedding' | 'storing' | 'gaps' | 'done' | 'error'
  message?: string
  done?: number
  total?: number
}

export interface GapsSummary {
  matched: number
  partial: number
  missing: number
  total: number
}

export interface GapsResult {
  jdId: number | null
  jdTitle: string | null
  rows: GapItem[]
  summary: GapsSummary | null
  analyzedAt: number | null
}

export interface SettingsState {
  /** e.g. "models/ggml-tiny.en.bin" (relative to resources/whisper) */
  whisperModel: string
  /** model files found under resources/whisper/models */
  whisperModels: string[]
  /** directory name under resources/models/embeddings */
  embeddingModel: string
  /** embedding model directories found under resources/models/embeddings */
  embeddingModels: string[]
  embeddingModelName: string
  language: string
  overlayOpacity: number
  libraryPath: string
  version: string
}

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
  /** M4 library + setup window */
  libList(): Promise<LibraryDoc[]>
  /** opens the native file dialog and ingests the chosen files */
  libAdd(kind: DocKind): Promise<void>
  libRemove(id: number): Promise<void>
  libReingest(id: number): Promise<void>
  libSetActiveJd(id: number): Promise<void>
  gapsAnalyze(): Promise<void>
  gapsGet(): Promise<GapsResult>
  settingsGet(): Promise<SettingsState>
  settingsSet(
    patch: Partial<Pick<SettingsState, 'whisperModel' | 'embeddingModel' | 'language' | 'overlayOpacity'>>,
  ): Promise<void>
  openSetup(): Promise<void>
  closeSetup(): Promise<void>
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
  'lib:progress': (p: LibProgress) => void
  'lib:changed': () => void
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
