# Ai Caller — private interview copilot (Windows)

Live transcript + cue-card answers for your own interviews, rendered in an overlay
that is invisible to screen share, hidden from the taskbar/Alt-Tab, and one panic
hotkey away from gone.

> Status: early development. **M1 (stealth overlay)** and **M2 (audio capture +
> voice activity detection)** are complete and working. See
> [docs/architecture.md](docs/architecture.md) for the design and roadmap.

## What it does

- Taps **both sides of the call**: the interviewer's audio (WASAPI loopback on the
  default render device) and your own voice (default microphone), via a small
  .NET sidecar (`AudioTap.exe`) that streams 16 kHz mono frames over a named pipe.
- Runs **voice activity detection locally** (Silero VAD on onnxruntime-node):
  400 ms endpointing, 500 ms pre-roll so sentence onsets aren't clipped.
- Transcribes **both sides locally** with whisper.cpp (`tiny.en` by default):
  live transcript lines labelled **Interviewer** / **You**, ~1.5 s per utterance
  on CPU. **No API keys, no cloud, nothing leaves the machine.** The model is a
  one-command swap (below).
- Shows a **live "speaking" indicator** in the overlay — THEM / YOU dots plus a
  listening/reconnecting status tag.
- Planned (M3+): labelled live transcript, retrieval-augmented answer cards,
  question-gap analysis against the job description.

## Milestones

| # | Milestone | Status |
|---|---|---|
| M1 | Shell + stealth overlay (capture-excluded, no taskbar/Alt-Tab, panic hotkey) | ✅ done |
| M2 | AudioTap sidecar + Silero VAD + live speaking indicator | ✅ done |
| M3 | STT + transcript + reconnect (local whisper.cpp, no API keys) | ✅ done |
| M4 | Ingestion + retrieval + profile card + gap analysis | planned |
| M5 | Answer engine | planned |
| M6 | Hotkeys, lifecycle, export, cost meter | planned |
| M7 | Packaging + onboarding | planned |

## Privacy

- **M1/M2 are fully local.** No audio is written to disk, nothing leaves your
  machine, and there are no API keys anywhere in the codebase — none are needed.
- Future milestones (STT/LLM) will use **your own API keys**, entered at
  first-run onboarding and stored via Windows DPAPI (Electron `safeStorage`) —
  never plaintext, never in the repository.

## Requirements

- Windows 10 x64 build 19041+ (Win10 2004+). On older builds the overlay still
  works but screen capture shows a **black rectangle** instead of full exclusion.
- Node.js 20+ and npm (development)
- .NET 8 SDK (development, only to rebuild `AudioTap.exe`; built binaries are
  not committed)

## Getting started (development)

```bat
npm install
pwsh -File scripts\build-sidecar.ps1  :: build AudioTap.exe -> resources\AudioTap\
pwsh -File scripts\fetch-whisper.ps1  :: whisper.cpp CLI + tiny.en model -> resources\whisper\
npm run dev                           :: Vite + Electron with hot reload
```

The Silero VAD model is committed under `resources\models\`. If it is missing,
restore it with `pwsh -File scripts\fetch-silero.ps1`. Whisper binaries are
never committed (gitignored) — `fetch-whisper.ps1` downloads them.

### Swapping the Whisper model

No code changes required. Fetch a different model, e.g.:

```bat
pwsh -File scripts\fetch-whisper.ps1 -Model ggml-small.en.bin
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

## Tests & verification

```bat
npm test                             :: unit tests
node scripts\test-audiotap.mjs 5000  :: live pipe smoke test (both audio sources must stream)
node scripts\probe-vad.mjs 16000     :: VAD end-to-end probe (speaks via Windows TTS, reports detections)
```

## Package (portable / installer)

```bat
npm run dist      :: portable x64 exe -> release\
npm run build:win :: NSIS installer + portable exe
```

The sidecar and the VAD model ship inside the package via electron-builder
`extraResources`; the app resolves them at runtime in both dev and packaged
layouts (`electron/audio/paths.ts`). Whisper binaries are **not** bundled yet
(M7 scope): the packaged overlay warns and runs without transcripts until they
are placed under the install's `resources\whisper\`.

## Hotkeys (defaults)

| Hotkey | Action |
|---|---|
| `Ctrl+Shift+Space` | Panic — hide overlay instantly |
| `Ctrl+Shift+X` | Toggle click-through mode |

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
src/renderer/      overlay UI (React)
src/shared/        typed IPC contract shared by main and renderer
sidecar/AudioTap/  .NET 8 + NAudio source: loopback + mic capture, format conversion
resources/         AudioTap.exe (built), Silero VAD model (committed)
scripts/           build, fetch, and verification tooling
docs/              architecture + milestone notes
```

## Third-party components

Electron, React, Vite, TypeScript, NAudio, .NET, onnxruntime-node, and the
Silero VAD model — see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the
full list with licenses.

## License

MIT — see [LICENSE](LICENSE).