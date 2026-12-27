import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, Menu } from 'electron'
import * as os from 'node:os'
import * as fs from 'node:fs'
import * as path from 'node:path'
import type {
  Capabilities,
  CloudSettings,
  DocKind,
  GapItem,
  GapsResult,
  LibProgress,
  LibraryDoc,
  PipelineStatus,
  ProviderConfig,
  SessionState,
  SettingsState,
  TranscriptLine,
  VadState,
} from '../src/shared/ipc'
import { CONTENT_PROTECTION_MIN_BUILD, parseOsBuild } from '../src/shared/osinfo'
import { AudioPipeline } from './audio/pipeline'
import { resolveBundledResource } from './audio/paths'
import { sidecarInfo } from './audio/sidecar'
import { WhisperStt } from './audio/stt'
import type { VadEvent } from './audio/vad'
import { analyzeGaps } from './library/analyze'
import { createEmbedder, type Embedder } from './library/embedder'
import { LibraryDb, type DocRow } from './library/db'
import { ingestFile } from './library/ingest'
import { buildWav } from './audio/wav'
import { ProviderService } from './providers/service'
import type { ProviderClient } from './providers/types'
import { AnswerEngine } from './answer/engine'
import { evaluateUtterance } from './answer/detect'

/**
 * Open Ai caller — main process.
 * M1 scope: stealth overlay window, content protection, panic hotkey,
 * capability reporting. Later milestones add audio/STT/answer engines.
 */

const APP_TITLE = 'Meeting Notes'

// ---- Single-instance lock (stealth module 6) ----
if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}
app.on('second-instance', () => showOverlay())

// No application menu (keeps Alt-menu behaviour quiet, no taskbar preview items).
Menu.setApplicationMenu(null)

// ---- Capability facts ----
function safeOnline(): boolean {
  try {
    // navigator.onLine exists in newer Node/Electron; guard for older runtimes.
    return typeof navigator !== 'undefined' && navigator.onLine !== false
  } catch {
    return true
  }
}

const OS_BUILD = parseOsBuild(os.release())
const CONTENT_PROTECTION_SUPPORTED = OS_BUILD >= CONTENT_PROTECTION_MIN_BUILD

// ---- Overlay window ----
let overlay: BrowserWindow | null = null
let clickThrough = false

// ---- M2 audio pipeline (sidecar -> pipe -> Silero VAD) ----
const pipeline = new AudioPipeline()
// Track latest values so the renderer can resync events it missed while the
// page was still loading (status fires before the overlay mounts otherwise).
let latestVadState: VadState = { them: false, me: false }
let latestPipelineStatus: PipelineStatus = 'stopped'
pipeline.on('state', (s: VadState) => {
  latestVadState = s
  overlay?.webContents.send('vad:state', s)
})
pipeline.on('status', (s: PipelineStatus) => {
  latestPipelineStatus = s
  overlay?.webContents.send('pipeline:status', s)
})

async function preparePipeline(): Promise<void> {
  const modelPath = resolveBundledResource('models', 'silero_vad_16k_sequence.onnx')
  try {
    await pipeline.prepare(modelPath)
    console.log(`[pipeline] prepared (model: ${modelPath}); capture gated by session`)
  } catch (err) {
    console.error('[pipeline] failed to prepare:', err instanceof Error ? err.message : err)
  }
}

// ---- M3 local speech-to-text (whisper.cpp CLI, no API keys) ----
const stt = new WhisperStt()
const transcript: TranscriptLine[] = []
const TRANSCRIPT_MAX_LINES = 200

function appendTranscript(source: TranscriptLine['source'], text: string): void {
  transcript.push({
    id: `${Date.now()}-${transcript.length}`,
    source,
    text,
    final: true,
    ts: Date.now(),
  })
  while (transcript.length > TRANSCRIPT_MAX_LINES) transcript.shift()
  overlay?.webContents.send('transcript:update', [...transcript])
}

function getLanguage(): string {
  return readWhisperConfig().language || 'en'
}

/**
 * Route one utterance to STT: cloud provider when selected + ready, else the
 * local whisper.cpp pipeline. Any cloud error falls back to local so a bad
 * key/network never drops transcript lines.
 */
async function transcribeUtterance(source: 'them' | 'me', pcm: Int16Array): Promise<string> {
  const svc = providers()
  if (svc.isCloudReady('stt')) {
    const client = svc.clientFor('stt')
    if (client?.transcribe) {
      try {
        const wav = buildWav(pcm)
        const text = await client.transcribe(wav, {
          language: getLanguage(),
          model: svc.modelFor('stt'),
        })
        if (text) {
          console.log(`[stt] cloud transcribed ${text.length} chars`)
          return text
        }
      } catch (err) {
        console.error('[stt] cloud failed, falling back to local:', err instanceof Error ? err.message : err)
      }
    }
  }
  return stt.transcribe(source, pcm)
}

// ---- M5 answer engine (auto-answer detected interviewer questions) ----
let engine: AnswerEngine | null = null
let lastQuestion = ''
let pendingThem: string[] = []
let answerTimer: NodeJS.Timeout | null = null

function getJdText(): string {
  const d = lib()
  const jd = d.getActiveJd() ?? d.latestJd()
  if (!jd) return ''
  return d
    .chunkVecs()
    .filter((c) => c.doc_id === jd.id)
    .sort((a, b) => a.idx - b.idx)
    .map((c) => c.text)
    .join('\n')
}

/**
 * Debounced auto-answer: buffer recent interviewer utterances; once they stop
 * talking for ~1.2s, evaluate the combined text and, if it's a genuine
 * question, answer it. The debounce lets multi-utterance questions combine
 * and avoids firing mid-sentence.
 */
function onThemUtterance(text: string): void {
  pendingThem.push(text)
  if (pendingThem.length > 5) pendingThem.shift()
  if (!evaluateUtterance(pendingThem.slice(-3).join(' ')).answer) return
  if (answerTimer) clearTimeout(answerTimer)
  answerTimer = setTimeout(() => {
    answerTimer = null
    const q = pendingThem.slice(-3).join(' ')
    pendingThem = []
    const verdict = evaluateUtterance(q)
    if (verdict.answer && engine && sessionState === 'live') {
      lastQuestion = verdict.question
      void engine.answer(verdict.question, 'auto')
    }
  }, 1200)
}

pipeline.on('vad-event', (ev: VadEvent) => {
  if (ev.type !== 'speech_end' || ev.pcm.length === 0) return
  void transcribeUtterance(ev.source, ev.pcm).then((text) => {
    if (!text) return
    appendTranscript(ev.source, text)
    if (ev.source === 'them') onThemUtterance(text)
  })
})

// ---- M6 session lifecycle (capture + answering gated by session state) ----
let sessionState: SessionState = 'idle'

function broadcastSession(): void {
  overlay?.webContents.send('session:state', sessionState)
}

function clearTranscript(): void {
  transcript.length = 0
  overlay?.webContents.send('transcript:update', [])
}

function stopAnswerDebounce(): void {
  if (answerTimer) {
    clearTimeout(answerTimer)
    answerTimer = null
  }
  pendingThem = []
}

/** Transition the session and gate capture. A new session clears the transcript. */
function setSession(next: SessionState, opts: { newSession?: boolean } = {}): SessionState {
  const prev = sessionState
  sessionState = next
  if (opts.newSession) clearTranscript()
  if (next !== 'live') stopAnswerDebounce()
  pipeline.setCapturing(next === 'live')
  broadcastSession()
  console.log(`[session] ${prev} -> ${next}`)
  return sessionState
}

/** Hotkey: toggle pause/resume during a live session (no-op when idle/ended). */
function toggleSessionPause(): void {
  if (sessionState === 'live') setSession('paused')
  else if (sessionState === 'paused') setSession('live')
}

// ---- M4 library service (documents, embeddings, gaps, setup window) ----
const LIBRARY_EMBEDDING_DEFAULT = 'all-MiniLM-L6-v2'
let libDb: LibraryDb | null = null
let libEmbedder: Promise<Embedder> | null = null
let setupWin: BrowserWindow | null = null
let gapsAnalyzing = false

function libraryDir(): string {
  return path.join(app.getPath('userData'), 'library')
}

function lib(): LibraryDb {
  if (!libDb) {
    fs.mkdirSync(app.getPath('userData'), { recursive: true })
    libDb = new LibraryDb(path.join(app.getPath('userData'), 'library.sqlite'))
  }
  return libDb
}

function embeddingModelName(): string {
  return process.env.EMBEDDING_MODEL || lib().getSetting('embeddingModel') || LIBRARY_EMBEDDING_DEFAULT
}

// Cloud / API providers (local+api foundation). Local stays the default;
// cloud is opt-in per capability and falls back to local on any failure.
let providerService: ProviderService | null = null
function providers(): ProviderService {
  if (!providerService) providerService = new ProviderService(lib())
  return providerService
}

function createCloudEmbedder(client: ProviderClient, model: string, providerId: string): Embedder {
  let dim = 0
  return {
    id: `cloud:${providerId}:${model}`,
    get dim() {
      return dim
    },
    describe: `cloud ${providerId}/${model}`,
    async embed(texts: string[]): Promise<Float32Array[]> {
      const res = await client.embed!(texts, { model })
      if (res.length) dim = res[0].dim
      return res.map((r) => r.vec)
    },
    dispose(): void {},
  }
}

function getEmbedder(): Promise<Embedder> {
  if (libEmbedder) return libEmbedder
  const svc = providers()
  if (svc.isCloudReady('embeddings')) {
    const client = svc.clientFor('embeddings')
    const model = svc.modelFor('embeddings')
    if (client?.embed && model) {
      const providerId = svc.getCloudSettings().embeddings.providerId ?? 'cloud'
      libEmbedder = Promise.resolve(createCloudEmbedder(client, model, providerId))
      return libEmbedder
    }
    console.warn('[embeddings] cloud selected but not ready; falling back to local')
  }
  const dir = resolveBundledResource('models', 'embeddings', embeddingModelName())
  libEmbedder = createEmbedder(dir).catch((err) => {
    libEmbedder = null // allow a retry after the model is fetched
    throw err
  })
  return libEmbedder
}

function whisperConfigPath(): string {
  return path.join(app.getPath('userData'), 'whisper-config.json')
}

function readWhisperConfig(): { exe?: string; model?: string; language?: string } {
  try {
    const p = whisperConfigPath()
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, 'utf8')) as Record<string, string>
  } catch {
    /* bad config file - fall back to defaults */
  }
  return {}
}

function libList(): LibraryDoc[] {
  const d = lib()
  const counts = d.chunkCounts()
  return d.listDocuments().map((row: DocRow) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    chunks: counts.get(row.id) ?? 0,
    ingestedAt: row.ingested_at,
    active: row.active === 1,
  }))
}

function pushToWindows(channel: string, ...args: unknown[]): void {
  for (const w of [overlay, setupWin]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, ...args)
  }
}

function pushLibProgress(p: LibProgress): void {
  pushToWindows('lib:progress', p)
}

async function ingestWithProgress(filePath: string, kind: DocKind, replaceDocId?: number): Promise<void> {
  try {
    const emb = await getEmbedder()
    const result = await ingestFile({
      db: lib(),
      embedder: emb,
      libraryDir: libraryDir(),
      filePath,
      kind,
      replaceDocId,
      onProgress: pushLibProgress,
    })
    console.log(
      `[library] ingested ${kind} "${result.title}": ${result.chunks} chunks ` +
        `(${result.embedded} embedded, ${result.reused} reused)`,
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    pushLibProgress({ phase: 'error', message })
    console.error('[library] ingest failed:', message)
    throw err
  }
}

async function runGapAnalysis(): Promise<void> {
  if (gapsAnalyzing) return
  const d = lib()
  if (!d.getActiveJd() && !d.latestJd()) return
  gapsAnalyzing = true
  try {
    pushLibProgress({ phase: 'gaps', message: 'analyzing job description...' })
    const emb = await getEmbedder()
    const result = await analyzeGaps({ db: d, embedder: emb })
    if (result) {
      pushToWindows('gap:update', result.rows)
      console.log(`[library] gaps for "${result.jdTitle}": ${JSON.stringify(result.summary)}`)
    }
  } catch (err) {
    console.error('[library] gap analysis failed:', err instanceof Error ? err.message : err)
  } finally {
    gapsAnalyzing = false
    pushToWindows('lib:changed')
  }
}

function buildGapsResult(): GapsResult {
  const d = lib()
  const jd = d.getActiveJd() ?? d.latestJd()
  if (!jd) return { jdId: null, jdTitle: null, rows: [], summary: null, analyzedAt: null }
  const rows = d.latestGaps(jd.id)
  const items: GapItem[] = rows.map((g) => ({
    requirement: g.requirement,
    status: g.status === 'matched' || g.status === 'partial' ? g.status : 'missing',
    bridge: g.bridge ?? undefined,
  }))
  const counts = { matched: 0, partial: 0, missing: 0 }
  for (const it of items) counts[it.status]++
  return {
    jdId: jd.id,
    jdTitle: jd.title,
    rows: items,
    summary: items.length ? { ...counts, total: items.length } : null,
    analyzedAt: rows[0]?.analyzed_at ?? null,
  }
}

async function buildSettings(): Promise<SettingsState> {
  const cfg = readWhisperConfig()
  const whisperDir = resolveBundledResource('whisper', 'models')
  const whisperModels = fs.existsSync(whisperDir)
    ? fs.readdirSync(whisperDir).filter((f) => f.endsWith('.bin')).sort()
    : []
  const embName = embeddingModelName()
  let embDescribe = embName
  try {
    embDescribe = (await getEmbedder()).describe
  } catch {
    embDescribe = `${embName} (not fetched - run scripts\\fetch-embedder.ps1)`
  }
  const embDir = resolveBundledResource('models', 'embeddings')
  const embeddingModels = fs.existsSync(embDir)
    ? fs
        .readdirSync(embDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
    : []
  return {
    whisperModel: cfg.model || 'models/ggml-tiny.en.bin',
    whisperModels,
    embeddingModel: embName,
    embeddingModels,
    embeddingModelName: embDescribe,
    language: cfg.language || 'en',
    overlayOpacity: overlay?.getOpacity() ?? 0.96,
    libraryPath: libraryDir(),
    version: app.getVersion(),
  }
}

function openSetupWindow(): void {
  if (setupWin && !setupWin.isDestroyed()) {
    setupWin.show()
    setupWin.focus()
    return
  }
  setupWin = new BrowserWindow({
    width: 960,
    height: 660,
    minWidth: 760,
    minHeight: 520,
    show: false,
    title: `${APP_TITLE} — Setup`,
    backgroundColor: '#16171b',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  })
  if (process.env.VITE_DEV_SERVER_URL) {
    void setupWin.loadURL(`${process.env.VITE_DEV_SERVER_URL}/?win=setup`)
  } else {
    void setupWin.loadFile(path.join(__dirname, '..', '..', 'dist-renderer', 'index.html'), {
      search: 'win=setup',
    })
  }
  setupWin.on('ready-to-show', () => setupWin?.show())
  setupWin.on('closed', () => {
    setupWin = null
  })
}

const HOTKEYS = {
  panic: 'Ctrl+Shift+Space',
  clickThrough: 'Ctrl+Shift+X',
  sessionToggle: 'Ctrl+Alt+P',
} as const

function createOverlay(): BrowserWindow {
  const display = screen.getPrimaryDisplay()
  const wa = display.workArea
  const win = new BrowserWindow({
    width: 420,
    height: 600,
    x: wa.x + wa.width - 420 - 24,
    y: wa.y + wa.height - 600 - 24,
    frame: false,
    transparent: true,
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    backgroundColor: '#00000000',
    // WS_EX_TOOLWINDOW -> excluded from Alt-Tab
    type: 'toolbar',
    // hidden from taskbar
    skipTaskbar: true,
    alwaysOnTop: true,
    // Never shown focused; we use showInactive() below.
    show: false,
    title: APP_TITLE,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  })

  win.setAlwaysOnTop(true, 'screen-saver')
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  const cpOk = win.setContentProtection(true)
  console.log(
    `[overlay] setContentProtection(true) -> ${cpOk} | os.build=${OS_BUILD} supported=${CONTENT_PROTECTION_SUPPORTED}`,
  )
  if (!CONTENT_PROTECTION_SUPPORTED) {
    console.warn('[overlay] build < 19041: capture will show a BLACK RECTANGLE, not exclusion')
  }

  // Renderer hardening: no navigation, no new windows.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())

  if (process.env.VITE_DEV_SERVER_URL) {
    void win.loadURL(process.env.VITE_DEV_SERVER_URL)
  } else {
    // dist-electron/electron/main.js -> ../../dist-renderer/index.html
    void win.loadFile(path.join(__dirname, '..', '..', 'dist-renderer', 'index.html'))
  }

  // Push state the renderer may have missed while the page was loading.
  win.webContents.on('did-finish-load', () => {
    win.webContents.send('pipeline:status', latestPipelineStatus)
    win.webContents.send('vad:state', latestVadState)
    if (transcript.length > 0) win.webContents.send('transcript:update', [...transcript])
  })

  win.on('closed', () => {
    overlay = null
  })
  return win
}

function showOverlay(): void {
  if (!overlay || overlay.isDestroyed()) overlay = createOverlay()
  // showInactive(): never steals focus from the meeting app.
  overlay.showInactive()
  // Re-assert protection (can drop across display-mode changes).
  overlay.setContentProtection(true)
  overlay.setAlwaysOnTop(true, 'screen-saver')
}

function hideOverlay(): void {
  // Immediate hide — no fade (panic path). Also clears the setup window so
  // one keystroke removes everything visible.
  overlay?.hide()
  setupWin?.hide()
}

function setClickThrough(on: boolean): boolean {
  clickThrough = on
  overlay?.setIgnoreMouseEvents(on, { forward: true })
  overlay?.webContents.send('overlay:clickthrough', on)
  return clickThrough
}

function capabilities(): Capabilities {
  return {
    osBuild: OS_BUILD,
    contentProtectionSupported: CONTENT_PROTECTION_SUPPORTED,
    osRelease: os.release(),
    // Device + network probes are filled in M2/M3; safe defaults here.
    loopbackDevicePresent: true,
    micDevicePresent: true,
    networkOnline: safeOnline(),
    sidecar: sidecarInfo(),
    stt: stt.info(),
    vadReady: pipeline.vadReady,
    interviewerOnly: lib().getSetting('interviewerOnly') !== 'false',
  }
}

app.whenReady().then(() => {
  // M2/M6: prepare the audio pipeline (VAD + sidecar connection) but do NOT
  // capture — capture is gated by the session lifecycle (starts idle).
  void preparePipeline()

  // M5: answer engine (auto-answers detected interviewer questions).
  engine = new AnswerEngine({
    db: lib(),
    getEmbedder,
    providers: providers(),
    getTranscript: () => transcript,
    getJdText,
    emit: (card) => {
      overlay?.webContents.send(card.done ? 'answer:done' : 'answer:delta', card)
    },
  })

  const okPanic = globalShortcut.register(HOTKEYS.panic, hideOverlay)
  const okClick = globalShortcut.register(HOTKEYS.clickThrough, () => setClickThrough(!clickThrough))
  const okSession = globalShortcut.register(HOTKEYS.sessionToggle, toggleSessionPause)
  console.log(
    `[hotkeys] panic(${HOTKEYS.panic})=${okPanic} clickThrough(${HOTKEYS.clickThrough})=${okClick} sessionToggle(${HOTKEYS.sessionToggle})=${okSession}`,
  )

  ipcMain.handle('sys:capabilities', (): Capabilities => capabilities())
  // Pull-on-mount state (renderer asks after subscribing; fixes the resync race).
  ipcMain.handle('state:get', () => ({
    pipelineStatus: latestPipelineStatus,
    vadState: latestVadState,
    transcript: [...transcript],
  }))
  ipcMain.handle('overlay:hide', (): boolean => {
    hideOverlay()
    return true
  })
  ipcMain.handle('overlay:show', (): boolean => {
    showOverlay()
    return true
  })
  ipcMain.handle('overlay:set-opacity', (_e, v: number) => {
    overlay?.setOpacity(Math.min(1, Math.max(0.2, v)))
  })
  ipcMain.handle('overlay:set-clickthrough', (_e, on: boolean): boolean => setClickThrough(on))

  // Session lifecycle (M6): capture + answering active only while 'live'.
  ipcMain.handle('session:start', () => setSession('live', { newSession: true }))
  ipcMain.handle('session:pause', () => setSession('paused'))
  ipcMain.handle('session:resume', () => setSession('live'))
  ipcMain.handle('session:end', () => setSession('ended'))
  ipcMain.handle('session:get', () => sessionState)

  // Answer IPC (M5): auto-answer is primary; these refine the last question.
  ipcMain.handle('answer:now', () => {
    if (lastQuestion && engine) void engine.answer(lastQuestion, 'auto')
    return undefined
  })
  ipcMain.handle('answer:shorter', () => {
    if (lastQuestion && engine) void engine.answer(lastQuestion, 'shorter')
    return undefined
  })
  ipcMain.handle('answer:expand', () => {
    if (lastQuestion && engine) void engine.answer(lastQuestion, 'expand')
    return undefined
  })
  ipcMain.handle('answer:mode', () => {
    // Auto-only: the trigger stays automatic; mode selection is a no-op for now.
    return undefined
  })
  // Dev/test hook: answer a specific question directly (no audio detection).
  ipcMain.handle('answer:debug', (_e, q: string) => {
    if (engine) void engine.answer(q, 'auto')
    return undefined
  })

  // ---- M4 library + setup window ----
  ipcMain.handle('lib:list', () => libList())
  ipcMain.handle('lib:add', async (_e, kind: DocKind) => {
    const options = {
      title: kind === 'jd' ? 'Add job description' : 'Add document',
      filters: [{ name: 'Documents', extensions: ['md', 'markdown', 'txt', 'pdf'] }],
      properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
    }
    const res =
      overlay && !overlay.isDestroyed()
        ? await dialog.showOpenDialog(overlay, options)
        : await dialog.showOpenDialog(options)
    if (res.canceled) return
    for (const filePath of res.filePaths) {
      await ingestWithProgress(filePath, kind)
    }
    void runGapAnalysis()
  })
  ipcMain.handle('lib:remove', (_e, id: number) => {
    lib().removeDocument(id)
    pushToWindows('lib:changed')
  })
  ipcMain.handle('lib:reingest', async (_e, id: number) => {
    const row = lib().getDocument(id)
    if (!row) throw new Error('document not found')
    const src =
      row.library_path && fs.existsSync(row.library_path) ? row.library_path : row.source_path
    if (!src || !fs.existsSync(src)) throw new Error('source file missing')
    await ingestWithProgress(src, row.kind, row.id)
    void runGapAnalysis()
  })
  ipcMain.handle('lib:set-active-jd', (_e, id: number) => {
    lib().setJdActive(id)
    pushToWindows('lib:changed')
    void runGapAnalysis()
  })
  ipcMain.handle('gaps:analyze', async () => {
    await runGapAnalysis()
  })
  ipcMain.handle('gaps:get', () => buildGapsResult())
  ipcMain.handle('settings:get', () => buildSettings())
  ipcMain.handle(
    'settings:set',
    (
      _e,
      patch: Partial<Pick<SettingsState, 'whisperModel' | 'embeddingModel' | 'language' | 'overlayOpacity'>>,
    ) => {
      if (patch.overlayOpacity != null) {
        overlay?.setOpacity(Math.min(1, Math.max(0.2, patch.overlayOpacity)))
      }
      if (patch.whisperModel != null || patch.language != null) {
        const next = { ...readWhisperConfig() }
        if (patch.whisperModel != null) next.model = patch.whisperModel
        if (patch.language != null) next.language = patch.language
        fs.writeFileSync(whisperConfigPath(), JSON.stringify(next, null, 2), 'utf8')
        stt.reload()
        console.log('[settings] whisper config updated:', JSON.stringify(next))
      }
      if (patch.embeddingModel != null) {
        lib().setSetting('embeddingModel', patch.embeddingModel)
        libEmbedder = null // recreate on next use
      }
    },
  )
  ipcMain.handle('setup:open', () => {
    openSetupWindow()
  })
  ipcMain.handle('setup:close', () => {
    setupWin?.close()
  })

  // ---- Cloud / API providers (local+api foundation) ----
  ipcMain.handle('providers:list', () => providers().listProviders())
  ipcMain.handle('providers:save', (_e, config: ProviderConfig) => {
    providers().saveProvider(config)
  })
  ipcMain.handle('providers:delete', (_e, id: string) => {
    providers().deleteProvider(id)
  })
  ipcMain.handle('providers:set-key', (_e, id: string, key: string) => {
    providers().setKey(id, key)
  })
  ipcMain.handle('providers:delete-key', (_e, id: string) => {
    providers().deleteKey(id)
  })
  ipcMain.handle('providers:test', (_e, id: string) => providers().testProvider(id))
  ipcMain.handle('cloud-settings:get', () => providers().getCloudSettings())
  ipcMain.handle('cloud-settings:set', (_e, patch: Partial<CloudSettings>) => {
    const next = providers().setCloudSettings(patch)
    libEmbedder = null // embedder identity may have changed (local <-> cloud)
    return next
  })

  showOverlay()

  // First run: empty library -> open the setup window so onboarding starts.
  if (libList().length === 0) openSetupWindow()
})

app.on('will-quit', () => {
  pipeline.dispose()
  globalShortcut.unregisterAll()
  try {
    libDb?.close()
  } catch {
    /* already closed */
  }
  libEmbedder?.then((e) => e.dispose()).catch(() => undefined)
})
app.on('window-all-closed', () => app.quit())
