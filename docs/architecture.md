# Architecture — Open Ai caller

> Living document; updated per milestone.

## Overview

Single-user Windows x64 desktop app (Electron 31 + TypeScript + React/Vite overlay)
that acts as a live interview copilot. Everything renders in a stealth overlay that is
excluded from screen capture (`setContentProtection(true)` → `WDA_EXCLUDEFROMCAPTURE`,
Windows 10 build 19041+), hidden from the taskbar and Alt-Tab (`type: 'toolbar'` →
`WS_EX_TOOLWINDOW`, `skipTaskbar: true`), always-on-top at `screen-saver` level, and
shown only with `showInactive()` so it never steals focus.

## Processes

| Process | Tech | Role |
|---|---|---|
| Main (Electron) | Node 20 | Window management, hotkeys, IPC hub, audio pipe server, STT/LLM clients, storage |
| Renderer (overlay) | React 18 + Vite | Transcript, answer cards, gap panel, status pill. `contextIsolation: true`, `nodeIntegration: false` |
| AudioTap.exe | .NET 8 + NAudio | WASAPI loopback (interviewer, default render device) + mic (candidate, default capture device) → 16 kHz mono s16le, 20 ms frames over named pipe, tagged `{source: "them" \| "me"}` |

## Data flow (live session)

```
loopback device ─┐
                 ├─ AudioTap.exe ──named pipe──▶ main: VAD (Silero/onnxruntime-node,
mic device ──────┘                              400 ms endpointing, 500 ms pre-roll)
                                                 │
                                                 ▼
                                    STT (Deepgram Nova-3 primary,
                                    Groq whisper-large-v3-turbo fallback)
                                                 │
                                                 ▼
                              labelled transcript (them/me, interim/final)
                                                 │
                        ┌────────────────────────┴─────────────────┐
                        ▼                                          ▼
             overlay UI (interim greyed,               answer engine (AUTO on question
             finals solid, 120 s ring buffer)          endpoint / MANUAL hotkey)
                                                       retrieval: sqlite-vec top-k=6,
                                                       profile card always prepended,
                                                       question-hash cache,
                                                       LLM streaming, 12 s timeout
```

## Storage

- `better-sqlite3` + `sqlite-vec`: chunks with section labels, embeddings cached by chunk hash.
- API keys: Electron `safeStorage` (DPAPI on Windows) — never plaintext JSON.
  (Spec pinned `keytar`; keytar is archived upstream, safeStorage is the maintained
  DPAPI equivalent and satisfies "Credential Manager or DPAPI-encrypted".)
- Audio: nothing written to disk by default.

## M2 notes (audio capture + voice detection)

- **AudioTap.exe**: WASAPI loopback ("them", default render device) + mic
  ("me", default capture device) → 16 kHz mono s16le 20 ms frames over
  `\\.\pipe\openaicaller-audio`. Two gotchas nailed down the hard way:
  - `NamedPipeServerStream` must get a **bare** pipe name — it prepends
    `\\.\pipe\` itself, so a fully-qualified name creates `\\.\pipe\pipe\X`
    and no client can ever connect.
  - Loopback delivers raw device-mix buffers (48 kHz stereo float/PCM) and
    `WasapiLoopbackCapture` is `IWaveIn`-only (no `IWaveProvider` cast).
    Conversion happens in the sidecar (`FormatConverter`: PCM 16/24/32,
    IEEE float 32/64, extensible subformats, downmix, box-average
    decimation) — deliberately no MediaFoundationResampler (trim-hostile).
- **VAD**: Silero **sequence** export (`silero_vad_16k_sequence.onnx`,
  fetched via `scripts/fetch-silero.ps1`). The streaming `silero_vad.onnx`
  export produces degenerate probabilities under onnxruntime-node (speech
  and tones both score ~0.04 — verified against the upstream test audio);
  the batched sequence export is bit-exact per frame and detects reliably.
  Rows are 64 context + 512 frame samples; `h`/`c` state `[1,1,128]` carries
  across blocks of 2–16 windows (64–512 ms). 400 ms endpointing, 500 ms
  pre-roll preserved from the original design.
- **Overlay**: THEM/YOU voice-activity dots + pipeline status tag, driven by
  `vad:state` / `pipeline:status` IPC pushes.
- **Privacy**: M2 is fully local — no audio touches disk, nothing leaves the
  machine, and no API keys exist anywhere yet. M3+ keys go through
  onboarding + `safeStorage` (DPAPI) only, never in code.

## Stealth constraints (non-negotiable, enforced in `electron/main.ts`)

1. `win.setContentProtection(true)` on create and re-asserted on show.
2. `type: 'toolbar'` + `skipTaskbar: true` → no taskbar, no Alt-Tab.
3. Frameless, transparent, `setAlwaysOnTop(true, 'screen-saver')`.
4. `showInactive()` only — never `focus()`.
5. Panic hotkey `Ctrl+Shift+Space` → immediate `hide()`, no fade.
6. Click-through toggle `Ctrl+Shift+X` → `setIgnoreMouseEvents(true, {forward: true})`.
7. Single-instance lock; configurable product name ("Meeting Notes" default).
8. OS build < 19041 → UI warns capture shows a black rectangle instead of exclusion.

## Milestones

1. M1 — shell + stealth overlay ✅
2. M2 — AudioTap sidecar + VAD ✅ (2026-12-25)
3. M3 — STT + transcript + reconnect
4. M4 — ingestion + retrieval + profile card + gap analysis
5. M5 — answer engine
6. M6 — hotkeys, lifecycle, export, cost meter
7. M7 — packaging + onboarding