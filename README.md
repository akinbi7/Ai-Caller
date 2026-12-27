# Ai Caller — private interview copilot (Windows)

[![Latest release](https://img.shields.io/github/v/release/akinbi7/Ai-Caller?color=2ea44f&label=release)](https://github.com/akinbi7/Ai-Caller/releases/latest)

Live transcript + cue-card answers for your own interviews, rendered in an overlay
that is invisible to screen share, hidden from the taskbar/Alt-Tab, and one panic
hotkey away from gone.

> **v0.1.0 is out** — all seven milestones are complete and working. Grab the
> installer below, or read [docs/architecture.md](docs/architecture.md) for the
> design.

## ⬇️ Download for Windows

**[⬇️ Download the latest release](https://github.com/akinbi7/Ai-Caller/releases/latest)**

On the release page, pick the file that fits:

| File | Type | Use it when… |
|---|---|---|
| **`Meeting-Notes-Setup-0.1.0.exe`** | Installer (~326 MB) | You want it installed with a Start-menu shortcut — **most people** |
| **`Meeting-Notes-0.1.0.exe`** | Portable (~326 MB) | You'd rather run a single file with nothing installed |

Everything it needs — whisper.cpp, the embedding + VAD models, the audio sidecar —
is bundled, so it runs **fully offline**, out of the box.

> **First launch:** the app isn't code-signed, so Windows SmartScreen may show
> *"Windows protected your PC"* — choose **More info → Run anyway**. That's normal
> for unsigned software. Your audio, CV, and notes never leave your machine.

## What it does

- Taps the **interviewer's audio** (WASAPI loopback on the default render device)
  via a small .NET sidecar (`AudioTap.exe`) that streams 16 kHz mono frames over a
  named pipe. **Session-gated** — capture only runs while a session is started
  (start / pause / resume / end), so nothing is heard between interviews.
  **Interviewer-only** — your own mic is never opened.
- Runs **voice activity detection locally** (Silero VAD on onnxruntime-node):
  400 ms endpointing, 500 ms pre-roll so sentence onsets aren't clipped.
- Transcribes the interviewer **locally** with whisper.cpp (`tiny.en` by default):
  live transcript lines, ~1.5 s per utterance on CPU. **No API keys, no cloud,
  nothing leaves the machine.** The model is a one-command swap (below), or route
  STT to a cloud provider (e.g. Groq Whisper) in Settings.
- Shows a **live "speaking" indicator** in the overlay — a THEM dot plus a
  listening/reconnecting status tag.
- Builds a **local document library** (CV, job descriptions, notes) — chunked,
  embedded with a local MiniLM model, stored in SQLite — and runs
  **skill-gap analysis**: each JD requirement is matched against your evidence
  and classified matched / partial / missing, with the best evidence snippet as
  a "bridge". Live in a dedicated setup window and the overlay gap panel.
- **Local + cloud, your choice**: every AI feature — STT, embeddings, and answers
  — runs on free local models by default, or on any OpenAI-compatible cloud API
  you point it at (OpenAI, Groq, OpenRouter, NVIDIA NIM, Anthropic, Mistral,
  Together, Ollama, LM Studio, …). Keys are stored encrypted; failed cloud calls
  fall back to local automatically.
- **Auto answer engine**: detects the interviewer's genuine questions (skipping
  small talk), retrieves the most relevant parts of your library (profile card
  always prepended), and streams **cue-card bullets** onto the overlay — grounded
  in your real CV/JD, 3–5 bullets with concrete metrics. No manual trigger needed.

## Milestones

| # | Milestone | Status |
|---|---|---|
| M1 | Shell + stealth overlay (capture-excluded, no taskbar/Alt-Tab, panic hotkey) | ✅ done |
| M2 | AudioTap sidecar + Silero VAD + live speaking indicator | ✅ done |
| M3 | STT + transcript + reconnect (local whisper.cpp, no API keys) | ✅ done |
| M4 | Ingestion + retrieval + profile card + gap analysis (local embeddings, SQLite) | ✅ done |
| M5 | Answer engine (question detection + retrieval + streamed cue cards) | ✅ done |
| M6 | Session lifecycle (start/pause/resume/end) + pause/resume hotkey | ✅ done |
| M7 | Packaging + onboarding + publishing | ✅ done |

## Privacy & providers

- **Local by default.** Voice detection, speech-to-text (whisper.cpp), and
  embeddings (MiniLM) all run on-device — no audio is written to disk, documents
  never leave your machine, and no API keys are needed.
- **Cloud APIs are optional.** Settings → **Cloud / API** routes speech-to-text
  and embeddings to any OpenAI-compatible provider or custom endpoint. You paste
  your own key; it's encrypted via Windows DPAPI (Electron `safeStorage`) — never
  plaintext, never in the repo. The renderer only ever sees a "key stored" flag.
  If a cloud call fails, the app falls back to local automatically.
- The **answer engine** routes through the same foundation: answers run on a cloud
  LLM (e.g. Groq) or a local one, with the same DPAPI-encrypted keys and automatic
  local fallback.

## Requirements

- Windows 10 x64 build 19041+ (Win10 2004+). On older builds the overlay still
  works but screen capture shows a **black rectangle** instead of full exclusion.
- Node.js 20+ and npm (development)
- .NET 8 SDK (development, only to rebuild `AudioTap.exe`; built binaries are
  not committed)

## Getting started (development)

```bat
npm install
npm run fix:sqlite      :: Electron-ABI native binding for better-sqlite3 (required after every npm install)
npm run fetch:whisper   :: whisper.cpp CLI + tiny.en model -> resources\whisper\
npm run fetch:embedder  :: MiniLM embedding model -> resources\models\embeddings\
npm run dev             :: Vite + Electron with hot reload (opens the setup window on first run)
```

Building the audio sidecar needs the .NET 8 SDK: `npm run dev` does not build
it — run `pwsh -File scripts\build-sidecar.ps1` (or `powershell -File
scripts\build-sidecar.ps1`) once after cloning.

The Silero VAD model is committed under `resources\models\`. If it is missing,
restore it with `npm run fetch:silero`. Whisper and embedding binaries are
never committed (gitignored) — the fetch scripts download them.

### Swapping the Whisper model

No code changes required. Fetch a different model, e.g.:

```bat
npm run fetch:whisper -- -Model ggml-small.en.bin
```

then point the app at it with the `WHISPER_MODEL` env var, or a
`whisper-config.json` in your Electron `userData` folder:

```json
{ "model": "models/ggml-small.en.bin", "language": "en" }
```

Relative model paths resolve against `resources\whisper\`. `WHISPER_EXE` /
`WHISPER_LANG` override the binary and language the same way. `tiny.en` is
fast but drops some words; `small.en`/`medium` are noticeably more accurate
at higher latency.

The setup window's **Settings** section exposes both model pickers (plus
language and overlay opacity) — no env vars or config files needed for normal
use.

## Setup window

The app opens a normal (non-stealth) setup window for library management, and
auto-opens it on first run when the library is empty. The overlay's ⚙ button
reopens it anytime. Four sections:

- **Add CV** — ingest your CV, supporting notes, and an optional `profile.md`
  career card (always prepended to answer context in M5). `.pdf` / `.md` /
  `.txt`, multi-select, embeddings cached by content hash (re-ingesting
  identical content is free).
- **Add job description** — same flow, tagged as JD. Several JDs can be
  stored; the active one (◎) drives gap analysis. Adding a JD triggers
  analysis automatically.
- **Skill gaps** — coverage bar (matched / partial / missing) + one row per
  requirement with its best evidence "bridge" from your CV/notes.
- **Settings** — Cloud / API routing + provider management (keys, presets,
  custom endpoints), then Whisper model, embedding model, language, overlay
  opacity, library folder.

The panic hotkey (`Ctrl+Shift+Space`) hides the overlay **and** the setup
window — one keystroke clears everything visible before you share your screen.

## Tests & verification

```bat
npm test                             :: unit tests
node scripts\test-audiotap.mjs 5000  :: live pipe smoke test (both audio sources must stream)
node scripts\probe-vad.mjs 16000     :: VAD end-to-end probe (speaks via Windows TTS, reports detections)
npm run probe:library                :: library end-to-end probe (ingest -> cache -> search -> gaps)
```

## Package (portable / installer) — build from source

> Just want to **use** the app? Grab a prebuilt installer from the
> [Releases page](https://github.com/akinbi7/Ai-Caller/releases/latest) — see the
> **Download** section at the top of this README. The commands below build it
> from source yourself.

```bat
npm run dist      :: portable x64 exe -> release\
npm run build:win :: NSIS installer + portable exe
```

Everything the app needs ships inside the package via electron-builder
`extraResources` — the AudioTap sidecar, the Silero VAD model, whisper.cpp
(CLI + model), and the MiniLM embeddings — so the installed app runs **offline,
out of the box** (~330 MB installer). Native modules (better-sqlite3,
onnxruntime-node) are rebuilt for the Electron ABI and unpacked from the asar.
The app resolves these at runtime in both dev and packaged layouts
(`electron/audio/paths.ts`).

**Releasing**: push a `v*` tag and `.github/workflows/release.yml` builds on
windows-latest and publishes both installers to a GitHub Release. The app is
**unsigned** (no code-signing certificate), so Windows SmartScreen shows a
"Weak publisher" / "run anyway" prompt on first launch — that's expected.

## Hotkeys (defaults)

| Hotkey | Action |
|---|---|
| `Ctrl+Shift+Space` | Panic — hide overlay instantly |
| `Ctrl+Shift+X` | Toggle click-through mode |
| `Ctrl+Alt+P` | Pause / resume the session |

## Content-protection caveats

- `WDA_EXCLUDEFROMCAPTURE` excludes the window from *capture APIs* (Teams/Zoom/Meet/
  Discord screen share, OBS, screenshot tools). It does **not** hide the window from
  a second person physically looking at your monitor, nor from remote-control tools
  that mirror the desktop framebuffer at the driver level.
- On Windows builds < 19041, capture shows a black rectangle.
- Always verify with the 3-app exclusion test before a real interview.

## Project layout

```
electron/          main process: overlay window, hotkeys, IPC, audio pipeline
  audio/           sidecar spawn + path resolution, pipe client, Silero VAD engine
  library/         M4: SQLite store, chunker, readers, MiniLM embedder, ingest,
                   search, gap analysis (Electron-free except the native DB)
src/renderer/      overlay UI + setup window (React, one bundle, ?win=setup)
src/shared/        typed IPC contract shared by main and renderer
sidecar/AudioTap/  .NET 8 + NAudio source: loopback + mic capture, format conversion
resources/         AudioTap.exe (built), Silero VAD model (committed),
                   whisper + embedding models (fetched, gitignored)
scripts/           build, fetch, and verification tooling
docs/              architecture + milestone notes
```

## Third-party components

Electron, React, Vite, TypeScript, NAudio, .NET, onnxruntime-node, and the
Silero VAD model — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the
full list with licenses.

## License

MIT — see [LICENSE](LICENSE).
