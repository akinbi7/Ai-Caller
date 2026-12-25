import { app, BrowserWindow, globalShortcut, ipcMain, screen, Menu } from 'electron'
import * as os from 'node:os'
import * as path from 'node:path'
import type { Capabilities, PipelineStatus, TranscriptLine, VadState } from '../src/shared/ipc'
import { CONTENT_PROTECTION_MIN_BUILD, parseOsBuild } from '../src/shared/osinfo'
import { AudioPipeline } from './audio/pipeline'
import { resolveBundledResource } from './audio/paths'
import { sidecarInfo } from './audio/sidecar'
import { WhisperStt } from './audio/stt'
import type { VadEvent } from './audio/vad'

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

async function startPipeline(): Promise<void> {
  const modelPath = resolveBundledResource('models', 'silero_vad_16k_sequence.onnx')
  try {
    await pipeline.start(modelPath)
    console.log(`[pipeline] started (model: ${modelPath})`)
  } catch (err) {
    console.error('[pipeline] failed to start:', err instanceof Error ? err.message : err)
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

pipeline.on('vad-event', (ev: VadEvent) => {
  if (ev.type !== 'speech_end' || ev.pcm.length === 0) return
  void stt.transcribe(ev.source, ev.pcm).then((text) => {
    if (text) appendTranscript(ev.source, text)
  })
})

const HOTKEYS = {
  panic: 'Ctrl+Shift+Space',
  clickThrough: 'Ctrl+Shift+X',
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
  // Immediate hide — no fade (panic path).
  overlay?.hide()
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
  }
}

app.whenReady().then(() => {
  // M2: start local capture + voice detection immediately. Nothing is
  // recorded to disk and nothing leaves the machine (STT is M3, user keys).
  void startPipeline()

  const okPanic = globalShortcut.register(HOTKEYS.panic, hideOverlay)
  const okClick = globalShortcut.register(HOTKEYS.clickThrough, () => setClickThrough(!clickThrough))
  console.log(`[hotkeys] panic(${HOTKEYS.panic})=${okPanic} clickThrough(${HOTKEYS.clickThrough})=${okClick}`)

  ipcMain.handle('sys:capabilities', (): Capabilities => capabilities())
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

  // Session controls (M2): start/stop the local audio pipeline.
  ipcMain.handle('session:start', () => {
    void startPipeline()
    return undefined
  })
  ipcMain.handle('session:end', () => {
    pipeline.stop()
    return undefined
  })

  // Answer IPC stubs — implemented in M5/M6.
  for (const ch of ['answer:now', 'answer:shorter', 'answer:expand', 'answer:mode']) {
    ipcMain.handle(ch, () => undefined)
  }

  showOverlay()
})

app.on('will-quit', () => {
  pipeline.dispose()
  globalShortcut.unregisterAll()
})
app.on('window-all-closed', () => app.quit())
