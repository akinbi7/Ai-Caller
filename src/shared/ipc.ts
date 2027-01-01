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

/** M6 session lifecycle: capture + answering happen only in 'live'. */
export type SessionState = 'idle' | 'live' | 'paused' | 'ended'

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
  /** Voice detection (Silero VAD) model loaded and ready */
  vadReady: boolean
  /** Interviewer-only mode: the candidate's mic is not captured/transcribed. */
  interviewerOnly: boolean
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
  /** JD only: optional company name shown under the role title */
  company?: string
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

/** ---- Cloud / API providers (local+api foundation) ---- */

export type Capability = 'stt' | 'embeddings' | 'llm'

export interface ProviderConfig {
  /** Stable id; doubles as the SecureStore key name (e.g. "openai"). */
  id: string
  kind: 'openai-compatible'
  label: string
  /** API root, e.g. "https://api.openai.com/v1" ("/v1" appended if missing). */
  baseUrl: string
  defaultModel?: string
  /** Built-in presets vs user-added. */
  preset?: boolean
}

export interface CapabilityMode {
  mode: 'local' | 'cloud'
  /** cloud only */
  providerId?: string
  /** cloud only (falls back to provider.defaultModel) */
  model?: string
}

export interface CloudSettings {
  stt: CapabilityMode
  embeddings: CapabilityMode
  llm: CapabilityMode
}

export interface ProviderSummary extends ProviderConfig {
  /** whether an API key is stored (never the key itself) */
  hasKey: boolean
}

export interface AnswerCard {
  id: string
  question: string
  /** streamed-in cue bullets */
  bullets: string[]
  done: boolean
  mode: 'auto' | 'manual' | 'shorter' | 'expand'
  /** screenshot cards: data URL of the captured screen */
  image?: string
}

/** Frozen full-screen capture handed to the snip overlay. */
export interface SnipCapture {
  dataUrl: string
  /** selection-space size (display bounds in DIPs) */
  width: number
  height: number
  /** display scale: physical png pixels per DIP */
  scaleFactor: number
}

/** A dragged selection, in display-bounds (DIP) coordinates. */
export interface SnipRect {
  x: number
  y: number
  width: number
  height: number
}

/** One recorded call session (the past-calls list in Call sessions). */
export interface SessionRecord {
  id: number
  startedAt: number
  endedAt: number | null
  jdTitle: string | null
  lines: number
  answers: number
}

/** A call scheduled ahead of time. */
export interface ScheduledCall {
  id: number
  title: string
  jdId: number | null
  scheduledAt: number
  note: string | null
}

/** Renderer -> main */
export interface RendererApi {
  capabilities(): Promise<Capabilities>
  /** Pull current pipeline/VAD/transcript state on mount (fixes the push race
   *  where main's did-finish-load resync fires before the renderer subscribes). */
  getState(): Promise<{
    pipelineStatus: PipelineStatus
    vadState: VadState
    transcript: TranscriptLine[]
    overlayDocked: boolean
  }>
  hideOverlay(): Promise<boolean>
  showOverlay(): Promise<boolean>
  setOpacity(v: number): Promise<void>
  setClickThrough(on: boolean): Promise<boolean>
  /** Collapse the overlay card to a small dock (the session keeps running), or restore the card. */
  setDocked(docked: boolean): Promise<boolean>
  /** M6 session lifecycle — capture/answering active only in 'live' */
  sessionStart(): Promise<SessionState>
  sessionPause(): Promise<SessionState>
  sessionResume(): Promise<SessionState>
  sessionEnd(): Promise<SessionState>
  sessionGet(): Promise<SessionState>
  /** End the session, close the overlay card, and return to the launch window. */
  endSessionAndReturn(): Promise<void>
  /** Call sessions: past-call history and scheduling. */
  sessionsList(): Promise<SessionRecord[]>
  sessionsRemove(id: number): Promise<void>
  scheduleList(): Promise<ScheduledCall[]>
  scheduleAdd(call: { title: string; jdId: number | null; scheduledAt: number; note?: string }): Promise<void>
  scheduleRemove(id: number): Promise<void>
  answerNow(): Promise<void>
  answerShorter(): Promise<void>
  answerExpand(): Promise<void>
  setAnswerMode(mode: 'auto' | 'manual'): Promise<void>
  /** Dev/test hook: answer a specific question directly (bypasses audio detection). */
  answerDebug(q: string): Promise<void>
  /** Open the region snip overlay: freeze the screen, drag a box, answer that crop. */
  answerScreenshot(): Promise<void>
  /** Snip overlay: pull the frozen capture (or error when none is pending). */
  snipGetCapture(): Promise<SnipCapture>
  /** Snip overlay: answer the dragged region (or the full screen). */
  snipSelect(rect: SnipRect): Promise<void>
  /** Snip overlay: dismiss without answering. */
  snipCancel(): Promise<void>
  /** M4 library + setup window */
  libList(): Promise<LibraryDoc[]>
  /** opens the native file dialog and ingests the chosen files */
  libAdd(kind: DocKind): Promise<void>
  /** In-app modal: ingest pasted text (resume / note / role) with optional title + company. */
  libAddText(kind: DocKind, doc: { title?: string; company?: string; text: string }): Promise<void>
  /** In-app modal: ingest a file chosen in the page (buffer + name) with optional title + company. */
  libAddFile(kind: DocKind, meta: { title?: string; company?: string }, fileName: string, data: ArrayBuffer): Promise<void>
  libRemove(id: number): Promise<void>
  libReingest(id: number): Promise<void>
  libSetActiveJd(id: number): Promise<void>
  gapsAnalyze(): Promise<void>
  gapsGet(): Promise<GapsResult>
  settingsGet(): Promise<SettingsState>
  settingsSet(
    patch: Partial<Pick<SettingsState, 'whisperModel' | 'embeddingModel' | 'language' | 'overlayOpacity'>>,
  ): Promise<void>
  /** Cloud / API provider management (keys via DPAPI; never returned raw). */
  providersList(): Promise<ProviderSummary[]>
  providersSave(config: ProviderConfig): Promise<void>
  providersDelete(id: string): Promise<void>
  providersSetKey(id: string, key: string): Promise<void>
  providersDeleteKey(id: string): Promise<void>
  providersTest(id: string): Promise<{ ok: boolean; detail: string }>
  cloudSettingsGet(): Promise<CloudSettings>
  cloudSettingsSet(patch: Partial<CloudSettings>): Promise<CloudSettings>
  openSetup(): Promise<void>
  closeSetup(): Promise<void>
  /** Setup window "Start Meeting": open the overlay and hide the setup window. */
  startMeeting(): Promise<void>
}

  /** Main -> renderer push events */
export interface MainEvents {
  'transcript:update': (lines: TranscriptLine[]) => void
  'status:change': (status: ConnStatus) => void
  'answer:delta': (card: AnswerCard) => void
  'answer:done': (card: AnswerCard) => void
  'overlay:clickthrough': (on: boolean) => void
  'overlay:docked': (docked: boolean) => void
  'gap:update': (gap: GapItem[]) => void
  'vad:state': (state: VadState) => void
  'pipeline:status': (status: PipelineStatus) => void
  'session:state': (state: SessionState) => void
  /** Emitted when cloud STT fails (detail = the error) or recovers (empty string). */
  'stt:warning': (detail: string) => void
  'lib:progress': (p: LibProgress) => void
  'lib:changed': () => void
}

export interface GapItem {
  requirement: string
  status: 'matched' | 'partial' | 'missing'
  bridge?: string
  /** wireframe gap card: how much the role asks for it x how little the resume proves it */
  priority?: 'high' | 'medium' | 'low'
  /** how often the requirement's keywords recur in the job description */
  frequency?: number
  /** one clear next action for the gap */
  action?: string
}

declare global {
  interface Window {
    api: RendererApi
    on<K extends keyof MainEvents>(event: K, cb: MainEvents[K]): void
  }
}
