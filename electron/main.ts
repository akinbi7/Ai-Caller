import { app, BrowserWindow, dialog, globalShortcut, ipcMain, screen, Menu, Notification, nativeImage } from 'electron'
import * as os from 'node:os'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { execFile } from 'node:child_process'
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
import { ingestFile, ingestText } from './library/ingest'
import { buildWav } from './audio/wav'
import { ProviderService } from './providers/service'
import type { ProviderClient } from './providers/types'
import { AnswerEngine } from './answer/engine'

/**
 * Open Ai caller — main process.
 * M1 scope: stealth overlay window, content protection, panic hotkey,
 * capability reporting. Later milestones add audio/STT/answer engines.
 */

const APP_TITLE = 'Meeting Notes'

// Dev/debug: when set, the app answers this one question headlessly (writes
// %TEMP%\mn-preview-answer.txt and exits) instead of starting normally.
const PREVIEW_QUESTION = process.env.MN_PREVIEW_QUESTION || ''

// Set while the app is quitting so window 'closed' handlers don't reopen windows.
let appQuitting = false

// ---- Single-instance lock (stealth module 6) ----
// Skipped in preview mode so a headless preview can run alongside a live app.
if (!PREVIEW_QUESTION) {
  if (!app.requestSingleInstanceLock()) {
    app.quit()
    process.exit(0)
  }
  app.on('second-instance', () => showOverlay())
}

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
/** Dock state: the card is collapsed to a small dock; the session keeps running. */
let overlayDocked = false
let overlayFullBounds: { x: number; y: number; width: number; height: number } | null = null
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
// Fold consecutive same-speaker fragments this close together into ONE line, so
// a question cut by a thinking pause doesn't "break" into separate lines.
const MERGE_WINDOW_MS = 10000

// Returns the full text of the line after appending/merging so callers can track
// the whole (possibly merged) question.
function appendTranscript(source: TranscriptLine['source'], text: string): string {
  const now = Date.now()
  const last = transcript[transcript.length - 1]
  if (last && last.source === source && now - last.ts < MERGE_WINDOW_MS) {
    last.text = `${last.text} ${text}`
    last.ts = now
    overlay?.webContents.send('transcript:update', [...transcript])
    return last.text
  }
  transcript.push({ id: `${now}-${transcript.length}`, source, text, final: true, ts: now })
  while (transcript.length > TRANSCRIPT_MAX_LINES) transcript.shift()
  overlay?.webContents.send('transcript:update', [...transcript])
  return text
}

function getLanguage(): string {
  return readWhisperConfig().language || 'en'
}

/** Recent text from this speaker, used to prime the STT model (continuity + names). */
function recentPrompt(source: TranscriptLine['source']): string {
  for (let i = transcript.length - 1; i >= 0; i--) {
    if (transcript[i].source === source) return transcript[i].text.slice(-200)
  }
  return ''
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
          prompt: recentPrompt(source),
        })
        if (text) {
          console.log(`[stt] cloud transcribed ${text.length} chars`)
          overlay?.webContents.send('stt:warning', '') // cloud STT healthy — clear any stale warning
          return text
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        console.error('[stt] cloud failed, falling back to local:', msg)
        overlay?.webContents.send('stt:warning', msg) // surface the reason instead of silently garbling
      }
    }
  }
  return stt.transcribe(source, pcm)
}

// ---- M5 answer engine (auto-answer detected interviewer questions) ----
let engine: AnswerEngine | null = null
let lastQuestion = ''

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

// ---- Cue-style transcript handling: segment -> transcribe -> merge ----
// Each finished utterance is appended as-is; appendTranscript folds consecutive
// same-speaker fragments (within MERGE_WINDOW_MS) into ONE line, so a question
// broken by a thinking pause stays whole. There is deliberately no completion
// gate: cue-interview-copilot does the same and never needs one — merging, not
// timing, groups the fragments. (The old gate finalized fragments at awkward
// moments and re-introduced the very breaks merging was meant to remove.)
function handleUtterance(source: TranscriptLine['source'], text: string): void {
  const lineText = appendTranscript(source, text)
  if (source !== 'them') return
  const words = text.split(' ').filter(Boolean)
  if (words.length < 3 && !text.includes('?')) {
    console.log(`[answer] filler skipped :: ${text}`)
    return
  }
  // Manual answering: record the question for the Answer button / Ctrl+Alt+A.
  // lineText is the full merged line, so the answer sees the whole question.
  if (engine && sessionState === 'live') {
    lastQuestion = lineText
  }
}

pipeline.on('vad-event', (ev: VadEvent) => {
  if (ev.type !== 'speech_end' || ev.pcm.length === 0) return
  void transcribeUtterance(ev.source, ev.pcm).then((text) => {
    if (!text) return
    handleUtterance(ev.source, text)
  })
})

/** Answer the most recent finished question (Answer button / Ctrl+Alt+A). */
function triggerAnswer(): void {
  if (lastQuestion && engine) void engine.answer(lastQuestion, 'auto')
}

// ---- M6 session lifecycle (capture + answering gated by session state) ----
let sessionState: SessionState = 'idle'
/** Questions answered during the current session (counted once per question). */
const sessionAnswered = new Set<string>()

function broadcastSession(): void {
  overlay?.webContents.send('session:state', sessionState)
}

function clearTranscript(): void {
  transcript.length = 0
  overlay?.webContents.send('transcript:update', [])
}

/** Transition the session and gate capture. A new session clears the transcript.
 *  Sessions are recorded for the Call sessions section (start/end + counts). */
function setSession(next: SessionState, opts: { newSession?: boolean } = {}): SessionState {
  const prev = sessionState
  sessionState = next
  if (opts.newSession) {
    clearTranscript()
    sessionAnswered.clear()
    try {
      lib().startSession(lib().getActiveJd()?.title ?? null)
    } catch (err) {
      console.warn('[session] could not record start:', err)
    }
  }
  if (next === 'ended' && prev !== 'ended') {
    try {
      lib().endLatestSession(transcript.length, sessionAnswered.size)
    } catch (err) {
      console.warn('[session] could not record end:', err)
    }
  }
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
    company: row.company ?? undefined,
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

async function ingestWithProgress(
  filePath: string,
  kind: DocKind,
  replaceDocId?: number,
  company?: string,
  titleOverride?: string,
): Promise<void> {
  try {
    const emb = await getEmbedder()
    const result = await ingestFile({
      db: lib(),
      embedder: emb,
      libraryDir: libraryDir(),
      filePath,
      kind,
      replaceDocId,
      company,
      titleOverride,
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

/** Workspace modal "Paste text" path. */
async function ingestTextWithProgress(
  kind: DocKind,
  title: string,
  company: string | undefined,
  text: string,
): Promise<void> {
  try {
    const emb = await getEmbedder()
    const result = await ingestText({
      db: lib(),
      embedder: emb,
      libraryDir: libraryDir(),
      kind,
      title,
      company,
      text,
      onProgress: pushLibProgress,
    })
    console.log(`[library] ingested text ${kind} "${result.title}": ${result.chunks} chunks`)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    pushLibProgress({ phase: 'error', message })
    throw err
  }
}

/** Workspace modal "Upload file" path: stage the buffer, then the normal file ingest. */
async function ingestFileBufferWithProgress(
  kind: DocKind,
  meta: { title?: string; company?: string },
  fileName: string,
  data: ArrayBuffer,
): Promise<void> {
  const safe = fileName.replace(/[^A-Za-z0-9._-]+/g, '-').slice(-80) || 'upload'
  const tmp = path.join(os.tmpdir(), `${Date.now()}-${safe}`)
  fs.writeFileSync(tmp, Buffer.from(data))
  try {
    const baseName = path.basename(fileName, path.extname(fileName))
    await ingestWithProgress(
      tmp,
      kind,
      undefined,
      meta.company?.trim() || undefined,
      meta.title?.trim() || baseName,
    )
  } finally {
    try {
      fs.unlinkSync(tmp)
    } catch {
      /* best effort */
    }
  }
}

/**
 * Inputs changed (added / removed / re-ingested / role switched), so stored
 * analysis is stale. The wireframe clears results and shows the ready state —
 * the user re-runs with "Analyze now" instead of the app auto-analyzing.
 */
function invalidateGaps(): void {
  try {
    lib().clearAllGaps()
  } catch {
    /* db closed during shutdown */
  }
  pushToWindows('gap:update', [])
  pushToWindows('lib:changed')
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
    priority: g.priority === 'high' || g.priority === 'medium' || g.priority === 'low' ? g.priority : undefined,
    frequency: g.frequency ?? undefined,
    action: g.action ?? undefined,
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
  answer: 'Ctrl+Alt+A',
  screenshot: 'Ctrl+Alt+S',
} as const

/**
 * Whole-screen capture -> temp PNG -> JPEG data URL (temp file always deleted).
 * The overlay itself is capture-excluded (WDA_EXCLUDEFROMCAPTURE), so it never
 * appears in its own screenshot.
 */
function captureScreenPng(tmp: string): Promise<Buffer> {
  const script =
    'Add-Type -AssemblyName System.Drawing; ' +
    'Add-Type -AssemblyName System.Windows.Forms; ' +
    '$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds; ' +
    '$bmp = New-Object System.Drawing.Bitmap $b.Width, $b.Height; ' +
    '$g = [System.Drawing.Graphics]::FromImage($bmp); ' +
    '$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size); ' +
    `$bmp.Save('${tmp}', [System.Drawing.Imaging.ImageFormat]::Png); ` +
    '$g.Dispose(); $bmp.Dispose()'
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      (err) => {
        if (err) return reject(err)
        try {
          resolve(fs.readFileSync(tmp))
        } catch (e) {
          reject(e)
        }
      },
    )
  })
}

function jpegDataUrlFromPng(pngPath: string): string {
  const png = fs.readFileSync(pngPath)
  const jpeg = nativeImage.createFromBuffer(png).toJPEG(90)
  if (!jpeg.length) throw new Error('screen capture returned an empty image')
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`
}

/**
 * OCR fallback for text-only answer endpoints, via local Python + RapidOCR.
 * Resolves '' whenever OCR is unavailable (no python, no package, any failure) —
 * the caller then surfaces guidance instead. Never throws.
 */
function ocrScreenshotPng(pngPath: string): Promise<string> {
  return new Promise((resolve) => {
    const script = [
      'import sys',
      'from rapidocr_onnxruntime import RapidOCR',
      'ocr = RapidOCR()',
      'result, _ = ocr(sys.argv[1])',
      'print("\\n".join(item[1] for item in (result or [])))',
    ].join('\n')
    execFile('python', ['-c', script, pngPath], { timeout: 90_000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve('')
      resolve((stdout || '').trim())
    })
  })
}

/** Shared tail of both capture paths: vision first, OCR fallback, guidance card. */
async function answerFromCapture(dataUrl: string, pngForOcr: string, label: string): Promise<void> {
  const failCard = (bullets: string[]) =>
    overlay?.webContents.send('answer:done', { question: label, bullets, done: true, mode: 'auto', image: dataUrl })
  if (!engine) {
    failCard(['(engine not ready — try again in a moment)'])
    return
  }
  let err = await engine.answerScreenshot(dataUrl, undefined, label)
  if (err) {
    const ocr = await ocrScreenshotPng(pngForOcr)
    if (ocr.trim()) err = await engine.answerScreenshot(dataUrl, ocr, label)
  }
  if (err) {
    failCard([
      `(could not answer the capture — ${err})`,
      'For text-only answer models: pick a vision-capable model in Settings → Answers, or enable the OCR fallback with pip install rapidocr-onnxruntime.',
    ])
  }
}

// ---- region snip overlay: freeze, drag a box, answer that crop ----
let snipWin: BrowserWindow | null = null
let snipTmpPng = ''
let snipScale = 1

function cleanupSnipTmp(): void {
  if (snipTmpPng) {
    try {
      fs.unlinkSync(snipTmpPng)
    } catch {
      /* best effort — never leave a screenshot on disk */
    }
    snipTmpPng = ''
  }
}

function closeSnipWin(): void {
  const win = snipWin
  snipWin = null
 if (win && !win.isDestroyed()) win.close()
}

/**
 * Capture first, then show the overlay — so the overlay can never contaminate
 * its own capture, and (being capture-excluded) can never appear on a share.
 * Mouse-only and non-focusable: the assessment page keeps focus.
 */
async function openSnipOverlay(): Promise<void> {
  if (snipWin && !snipWin.isDestroyed()) return
  cleanupSnipTmp()
  const tmp = path.join(app.getPath('temp'), `mn-snip-${Date.now()}.png`)
  try {
    await captureScreenPng(tmp)
  } catch (err) {
    overlay?.webContents.send('answer:done', {
      question: 'Screenshot',
      bullets: [`(screen capture failed — ${err instanceof Error ? err.message : 'unknown error'})`],
      done: true,
      mode: 'auto',
    })
    return
  }
  snipTmpPng = tmp
  const display = screen.getPrimaryDisplay()
  snipScale = display.scaleFactor
  const b = display.bounds
  snipWin = new BrowserWindow({
    x: b.x,
    y: b.y,
    width: b.width,
    height: b.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    type: 'toolbar',
    backgroundColor: '#00000000',
    show: false,
    title: 'Snip',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  })
  snipWin.setAlwaysOnTop(true, 'screen-saver')
  snipWin.setContentProtection(true)
  snipWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  snipWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  snipWin.webContents.on('will-navigate', (e) => e.preventDefault())
  snipWin.on('closed', () => {
    snipWin = null
    cleanupSnipTmp()
  })
  if (process.env.VITE_DEV_SERVER_URL) {
    void snipWin.loadURL(`${process.env.VITE_DEV_SERVER_URL}/?win=snip`)
  } else {
    void snipWin.loadFile(path.join(__dirname, '..', '..', 'dist-renderer', 'index.html'), { search: 'win=snip' })
  }
  snipWin.once('ready-to-show', () => snipWin?.showInactive())
  snipWin.showInactive()
}

/** Crop the frozen capture to a selection (DIP rect -> physical pixels). */
function cropSnipToPng(rect: { x: number; y: number; width: number; height: number }): string | null {
  if (!snipTmpPng || !fs.existsSync(snipTmpPng)) return null
  const img = nativeImage.createFromPath(snipTmpPng)
  const s = snipScale
  const crop = img.crop({
    x: Math.max(0, Math.round(rect.x * s)),
    y: Math.max(0, Math.round(rect.y * s)),
    width: Math.max(1, Math.round(rect.width * s)),
    height: Math.max(1, Math.round(rect.height * s)),
  })
  const out = path.join(app.getPath('temp'), `mn-snip-crop-${Date.now()}.png`)
  fs.writeFileSync(out, crop.toPNG())
  return out
}

function createOverlay(): BrowserWindow {
  overlayDocked = false
  overlayFullBounds = null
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
    // Back from a meeting: bring the setup window (the launch home) back, unless quitting.
    if (!appQuitting) openSetupWindow()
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

const DOCK_W = 360
const DOCK_H = 300

/** Collapse the overlay card to a small dock (session keeps running), or restore it. */
function setOverlayDocked(docked: boolean): boolean {
  if (!overlay || overlay.isDestroyed()) return overlayDocked
  if (docked === overlayDocked) return overlayDocked
  if (docked) {
    const b = overlay.getBounds()
    overlayFullBounds = b
    overlay.setBounds({ x: b.x + b.width - DOCK_W, y: b.y + b.height - DOCK_H, width: DOCK_W, height: DOCK_H })
  } else if (overlayFullBounds) {
    overlay.setBounds(overlayFullBounds)
    overlayFullBounds = null
  } else {
    const wa = screen.getPrimaryDisplay().workArea
    overlay.setBounds({ x: wa.x + wa.width - 420 - 24, y: wa.y + wa.height - 600 - 24, width: 420, height: 600 })
  }
  overlayDocked = docked
  overlay.webContents.send('overlay:docked', docked)
  return overlayDocked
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

/**
 * Dev/debug headless preview: answer one question through the real pipeline
 * (real CV retrieval + real cloud LLM) and write the result to a temp file.
 * Triggered by the MN_PREVIEW_QUESTION env var; used to sanity-check answer
 * quality without driving the UI. Runs in the real app identity so the DPAPI
 * key decrypts.
 */
async function runPreview(question: string): Promise<void> {
  const outFile = path.join(app.getPath('temp'), 'mn-preview-answer.txt')
  const out: { bullets: string[] | null } = { bullets: null }
  try {
    const embedder = await getEmbedder()
    const eng = new AnswerEngine({
      db: lib(),
      getEmbedder: async () => embedder,
      providers: providers(),
      getTranscript: () => [],
      getJdText,
      emit: (card) => {
        if (card.done) out.bullets = card.bullets
      },
    })
    await eng.answer(question, 'auto')
    const b = out.bullets
    const body = b && b.length ? b.map((x, i) => `${i + 1}. ${x}`).join('\n') : '(no answer produced — SKIP, empty, or error)'
    fs.writeFileSync(outFile, `QUESTION: ${question}\n\nANSWER:\n${body}\n`, 'utf8')
    console.log(`[preview] wrote ${outFile}`)
  } catch (e) {
    fs.writeFileSync(
      outFile,
      `QUESTION: ${question}\n\nPREVIEW_ERROR: ${e instanceof Error ? e.message : String(e)}\n`,
      'utf8',
    )
  }
}

app.whenReady().then(async () => {
  if (PREVIEW_QUESTION) {
    await runPreview(PREVIEW_QUESTION)
    app.exit(0)
    return
  }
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
      if (card.done) sessionAnswered.add(card.question)
      overlay?.webContents.send(card.done ? 'answer:done' : 'answer:delta', card)
    },
  })

  const okPanic = globalShortcut.register(HOTKEYS.panic, hideOverlay)
  const okClick = globalShortcut.register(HOTKEYS.clickThrough, () => setClickThrough(!clickThrough))
  const okSession = globalShortcut.register(HOTKEYS.sessionToggle, toggleSessionPause)
  const okAnswer = globalShortcut.register(HOTKEYS.answer, triggerAnswer)
  const okScreenshot = globalShortcut.register(HOTKEYS.screenshot, () => void openSnipOverlay())
  console.log(
    `[hotkeys] panic(${HOTKEYS.panic})=${okPanic} clickThrough(${HOTKEYS.clickThrough})=${okClick} sessionToggle(${HOTKEYS.sessionToggle})=${okSession} answer(${HOTKEYS.answer})=${okAnswer} screenshot(${HOTKEYS.screenshot})=${okScreenshot}`,
  )

  ipcMain.handle('sys:capabilities', (): Capabilities => capabilities())
  // Pull-on-mount state (renderer asks after subscribing; fixes the resync race).
  ipcMain.handle('state:get', () => ({
    pipelineStatus: latestPipelineStatus,
    vadState: latestVadState,
    transcript: [...transcript],
    overlayDocked,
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
  ipcMain.handle('overlay:set-docked', (_e, docked: boolean): boolean => setOverlayDocked(docked))

  // Session lifecycle (M6): capture + answering active only while 'live'.
  ipcMain.handle('session:start', () => setSession('live', { newSession: true }))
  ipcMain.handle('session:pause', () => setSession('paused'))
  ipcMain.handle('session:resume', () => setSession('live'))
  ipcMain.handle('session:end', () => setSession('ended'))
  ipcMain.handle('session:get', () => sessionState)

  // Dock: end the session (when one is running) and return to the launch window.
  ipcMain.handle('session:end-and-return', () => {
    if (sessionState === 'live' || sessionState === 'paused') setSession('ended')
    overlayDocked = false
    overlayFullBounds = null
    // The overlay's 'closed' handler reopens the launch window.
    if (overlay && !overlay.isDestroyed()) overlay.close()
    else openSetupWindow()
    return true
  })

  // Call sessions: past-call history and scheduling. DB rows are snake_case;
  // map them to the camelCase IPC contract the renderer uses.
  ipcMain.handle('sessions:list', () =>
    lib().listSessions().map((r) => ({
      id: r.id,
      startedAt: r.started_at,
      endedAt: r.ended_at,
      jdTitle: r.jd_title,
      lines: r.lines,
      answers: r.answers,
    })),
  )
  ipcMain.handle('sessions:remove', (_e, id: number) => {
    lib().removeSession(id)
  })
  ipcMain.handle('schedule:list', () =>
    lib()
      .listScheduledCalls()
      .map((r) => ({
        id: r.id,
        title: r.title,
        jdId: r.jd_id,
        scheduledAt: r.scheduled_at,
        note: r.note,
      })),
  )
  ipcMain.handle(
    'schedule:add',
    (_e, call: { title: string; jdId: number | null; scheduledAt: number; note?: string }) => {
      lib().addScheduledCall(call.title, call.jdId ?? null, call.scheduledAt, call.note ?? null)
    },
  )
  ipcMain.handle('schedule:remove', (_e, id: number) => {
    lib().removeScheduledCall(id)
  })

  // Scheduled-call reminders: notify while the app runs when a call is due
  // within the next minute (once per call).
  setInterval(() => {
    try {
      const now = Date.now()
      for (const c of lib().dueScheduledCalls(now, now + 60_000)) {
        const when = new Date(c.scheduled_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        new Notification({
          title: 'Meeting Notes',
          body: `“${c.title}” starts at ${when}. Open the card when you are ready.`,
        }).show()
        lib().markScheduledNotified(c.id)
      }
    } catch {
      // Reminders are best-effort.
    }
  }, 30_000)

  // Answer IPC (M5): auto-answer is primary; these refine the last question.
  ipcMain.handle('answer:now', () => {
    triggerAnswer()
    return undefined
  })
  ipcMain.handle('answer:screenshot', () => openSnipOverlay())
  ipcMain.handle('snip:get-capture', () => {
    if (!snipTmpPng || !fs.existsSync(snipTmpPng)) throw new Error('no capture available')
    const d = screen.getPrimaryDisplay()
    return {
      dataUrl: jpegDataUrlFromPng(snipTmpPng),
      width: d.bounds.width,
      height: d.bounds.height,
      scaleFactor: d.scaleFactor,
    }
  })
  ipcMain.handle('snip:select', async (_e, rect: { x: number; y: number; width: number; height: number }) => {
    const png = cropSnipToPng(rect)
    const label = `Screenshot ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    closeSnipWin()
    if (png) {
      try {
        await answerFromCapture(jpegDataUrlFromPng(png), png, label)
      } finally {
        try {
          fs.unlinkSync(png)
        } catch {
          /* best effort */
        }
      }
    }
  })
  ipcMain.handle('snip:cancel', () => {
    closeSnipWin()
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
    invalidateGaps()
  })
  // Workspace modal paths: paste text (title required) or an in-app file choice.
  ipcMain.handle(
    'lib:add-text',
    async (_e, kind: DocKind, doc: { title?: string; company?: string; text: string }) => {
      const title = (doc.title ?? '').trim()
      if (!title) throw new Error('a title is required for pasted text')
      await ingestTextWithProgress(kind, title, doc.company?.trim() || undefined, doc.text)
      invalidateGaps()
    },
  )
  ipcMain.handle(
    'lib:add-file',
    async (
      _e,
      kind: DocKind,
      meta: { title?: string; company?: string },
      fileName: string,
      data: ArrayBuffer,
    ) => {
      await ingestFileBufferWithProgress(kind, meta, fileName, data)
      invalidateGaps()
    },
  )
  ipcMain.handle('lib:remove', (_e, id: number) => {
    lib().removeDocument(id)
    invalidateGaps()
  })
  ipcMain.handle('lib:reingest', async (_e, id: number) => {
    const row = lib().getDocument(id)
    if (!row) throw new Error('document not found')
    const src =
      row.library_path && fs.existsSync(row.library_path) ? row.library_path : row.source_path
    if (!src || !fs.existsSync(src)) throw new Error('source file missing')
    await ingestWithProgress(src, row.kind, row.id)
    invalidateGaps()
  })
  ipcMain.handle('lib:set-active-jd', (_e, id: number) => {
    lib().setJdActive(id)
    invalidateGaps()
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
  // Setup window "Start Meeting": settings already save on change; show the
  // overlay and hide (not destroy) setup so closing the overlay brings it back.
  ipcMain.handle('start-meeting', () => {
    showOverlay()
    setupWin?.hide()
    return undefined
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

  // Launch shows only the setup window; the overlay opens via "Start Meeting".
  openSetupWindow()
})

app.on('before-quit', () => {
  appQuitting = true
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
