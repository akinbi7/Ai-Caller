# Meeting Notes — free, private interview copilot for Windows

[![Latest release](https://img.shields.io/github/v/release/akinbi7/Ai-Caller?color=2ea44f&label=release)](https://github.com/akinbi7/Ai-Caller/releases/latest)

**A free, open-source alternative to Parakeet AI** — live transcript and
cue-card answers for your own interviews, rendered in an overlay that is
invisible to screen share, hidden from the taskbar/Alt-Tab, and one panic hotkey
away from gone. On top of the live copilot it ships a full **career workspace**:
resume library, skill-gap analysis, roles, and call scheduling — no
subscription, no account, and nothing leaves your machine unless you explicitly
connect a cloud API.

> **v0.2.5 is out** — region snip (drag around the question, answer just that)
> and verdict-first multiple-choice answers. See
> [What's new](#whats-new-in-025). Grab the installer below, or read
> [docs/architecture.md](docs/architecture.md) for the design.

## ⬇️ Download for Windows

**[⬇️ Download the latest release](https://github.com/akinbi7/Ai-Caller/releases/latest)**

The release ships **one file**: `Meeting-Notes-Setup-<version>.exe`, the
installer. Everything it needs — whisper.cpp, the embedding + VAD models, the
audio sidecar — is bundled, so it runs **fully offline**, out of the box.

> **First launch:** the app isn't code-signed, so Windows SmartScreen may show
> *"Windows protected your PC"* — choose **More info → Run anyway**. That's
> normal for unsigned software. Your audio, CV, and notes never leave your
> machine.

## Why a free alternative to Parakeet AI?

- **Free and open source** — MIT licensed. No seats, no tiers, no feature
  paywall. Audit it, extend it, fork it.
- **Private by construction** — local speech-to-text and local embeddings by
  default, an overlay excluded from screen capture, and API keys encrypted with
  Windows DPAPI. Cloud providers are optional, per task.
- **More than live help** — the same app holds your resume library, skill-gap
  analysis, saved roles, and scheduled calls, so preparation and the interview
  itself live in one place.
- **Your models, your machine** — run everything local, or point any task at any
  OpenAI-compatible provider (OpenAI, Groq, OpenRouter, Ollama, LM Studio, …).

## What's new in 0.2.5

- **Region snip** — `Ctrl+Alt+S` or the camera button freezes the screen into a
  capture-excluded, non-focusable overlay; drag a box around the question and
  only that crop is answered. "Full screen" captures everything in one click;
  right-click or ✕ cancels. The overlay never appears on a shared screen and
  the app never moves your mouse.
- **Verdict-first MCQ answers** — multiple-choice, true/false, and pick-all
  questions now answer with the correct option (letter + text) on the first
  line, then why — no echoing the question back.

## What's new in 0.2.4

- **Screenshot answers, any model** — text-only answer endpoints reject image
  payloads; the app now falls back to reading the screenshot's text locally
  (optional Python + RapidOCR dependency) and answers from that, while
  vision-capable models keep the full-image path.

## What's new in 0.2.3

- **Screenshot answers** — capture the whole screen with `Ctrl+Alt+S` or the
  camera button on the overlay; the shot appears on its own answer card and the
  AI answers whatever it shows — assessment questions, code, diagrams, anything
  on screen. Works with your configured answer routing, cloud **or** local; the
  answer model needs to be vision-capable (e.g. gpt-4o, llama3.2-vision).
  Screenshots are ephemeral: sent to your answer model, never stored.
- **Cursors behave** — overlay and dock buttons keep the plain arrow (no hand
  cursor), and only the top bar drags the card, so the rest of the overlay acts
  like a normal window again.
- **Long titles truncate cleanly** — stepper, sidebar, rail, library rows, and
  the role menu clip long document titles with an ellipsis instead of letting
  them overflow into neighbouring cards.

## What's new in 0.2.2

- **Dock, both choices always** — after closing the card (✕), **"Back to
  call"** and **"End call"** are both available — even when no call is
  running. "End call" ends an active call, or simply returns you to the main
  window when idle.

## What's new in 0.2.1

- **Dock controls, plain words** — the closed-card dock offers **"Back to
  call"** (reopen the card) and **"End call"** (end and return to the main
  window) instead of "Open card" / "New session".
- **Packaging fix** — the installed app now actually contains the AudioTap
  audio sidecar. The binary was gitignored, so CI silently packaged without
  it; it is committed now, and the release workflow fails loudly if it is
  ever missing again.

## What's new in 0.2.0

- **Rebuilt interface** — the setup window is now a guided career workspace
  (sidebar, active-role switcher, step-by-step flow, explanation rails) and the
  overlay is a clean **two-lane card**: live transcript on the left, stacked
  cue-card answers on the right.
- **Call sessions** — a new section records every call (when it ran, duration,
  transcript lines, answers given — **counts only, never audio**) and lets you
  **schedule calls ahead of time**; the app raises a Windows reminder while it
  is running. The **Start meeting** button lives here.
- **Docked overlay** — closing the card (✕) **docks** it instead of hiding the
  session: the call keeps running, answers are kept, and you reopen or end from
  the dock. **End session** from the dock returns you to the main window.
- **Answer button** — the overlay top bar has an explicit **Answer** button
  (same action as `Ctrl+Alt+A`) while a session is live.
- **Add documents your way** — resumes, notes, and roles can be **pasted as
  text** or added through an in-app file dialog, each with a title and optional
  company. A new role becomes active immediately, so the next analysis is
  always fresh.
- **Richer skill-gap analysis** — every gap carries a **priority**, how often
  the role mentions it, and **one concrete next action**. Results show a match
  score, matched skills, gap cards, and a "do this first" card. Analysis is
  **explicit** ("Analyze now") and results clear automatically when your
  documents or active role change.
- **Settings reworked** — task-first routing (Speech to text / Embeddings /
  Answers — each *On this device* or *Cloud API*) and provider cards with
  Connected / No-key state, Test, and Remove.
- **Single release artifact** — releases now ship **one installer**; the old
  setup + portable pair is gone.

## What it does

- Taps the **interviewer's audio** (WASAPI loopback on the default render device)
  via a small .NET sidecar (`AudioTap.exe`) that streams 16 kHz mono frames over a
  named pipe. **Session-gated** — capture only runs while a session is started
  (start / pause / resume / end), so nothing is heard between interviews.
  **Interviewer-only** — your own mic is never opened.
- Runs **voice activity detection locally** (Silero VAD on onnxruntime-node):
  2.5 s endpointing so a whole question stays in one utterance — natural pauses
  no longer chop it into fragments — plus 500 ms pre-roll so onsets aren't clipped.
- Transcribes the interviewer **locally** with whisper.cpp (`tiny.en` by default):
  live transcript lines, ~1.5 s per utterance on CPU. **No API keys, no cloud,
  nothing leaves the machine.** The model is a one-command swap (below), or route
  STT to a cloud provider (e.g. Groq Whisper) in Settings.
- **Auto answer engine**: waits for the interviewer to finish a question, then the
  LLM judges whether it's a genuine one — **however it's phrased** — and answers it
  (small talk and statements are skipped). It retrieves the most relevant parts of
  your library (profile card always prepended) and streams **cue-card bullets**
  onto the overlay, grounded in your real CV/JD. Trigger it automatically or with
  the Answer button / `Ctrl+Alt+A`.
- **Career workspace** — a local document library (resumes, supporting notes,
  job descriptions), chunked, embedded with a local MiniLM model, stored in
  SQLite — plus **skill-gap analysis** that compares your primary resume with the
  active role and explains every match and gap with evidence.
- **Call sessions** — every session is recorded locally (counts only); schedule
  upcoming calls and get a reminder while the app runs.
- **Local + cloud, your choice**: every AI feature — STT, embeddings, and answers
  — runs on free local models by default, or on any OpenAI-compatible cloud API
  you point it at (OpenAI, Groq, OpenRouter, NVIDIA NIM, Anthropic, Mistral,
  Together, Ollama, LM Studio, …). Keys are stored encrypted; failed cloud calls
  fall back to local automatically.

## Career workspace

The setup window (the app's home) is a guided workspace with five sections:

- **Skill gaps** — a 3-step flow (resume → role → gaps). *Analyze now* compares
  your primary resume with the active role and returns the match score, matched
  skills, prioritized gap cards, and the first thing to fix.
- **Resumes & notes** — your primary resume (starred) plus supporting notes;
  add by paste or file.
- **Job descriptions** — saved roles; the active one drives the analysis.
- **Call sessions** — Start meeting, schedule ahead, review past calls.
- **Settings** — per-task routing (local/cloud) and provider keys.

The overlay's **Setup** button reopens the workspace anytime. The panic hotkey
(`Ctrl+Shift+Space`) hides the overlay **and** the workspace — one keystroke
clears everything visible before you share your screen.

## Privacy & providers

- **Local by default.** Voice detection, speech-to-text (whisper.cpp), and
  embeddings (MiniLM) all run on-device — no audio is written to disk, documents
  never leave your machine, and no API keys are needed.
- **Cloud APIs are optional.** Settings routes each task — speech-to-text,
  embeddings, answers — to this device or a cloud provider. You paste your own
  key; it's encrypted via Windows DPAPI (Electron `safeStorage`) — never
  plaintext, never in the repo. The renderer only ever sees a "key stored" flag.
  If a cloud call fails, the app falls back to local automatically.
- **Call history stays put.** Past calls keep counts only — length, transcript
  lines, answers — never audio, and only on your machine.

## Requirements

- Windows 10 x64 build 19041+ (Win10 2004+). On older builds the overlay still
  works but screen capture shows a **black rectangle** instead of full exclusion.
- Node.js 20+ and npm (development)
- .NET 8 SDK (development, only to rebuild `AudioTap.exe` — the prebuilt
  self-contained binary is committed, and the packaged app needs no .NET)

## Getting started (development)

```bat
npm install
npm run fix:sqlite      :: Electron-ABI native binding for better-sqlite3 (required after every npm install)
npm run fetch:whisper   :: whisper.cpp CLI + tiny.en model -> resources\whisper\
npm run fetch:embedder  :: MiniLM embedding model -> resources\models\embeddings\
npm run dev             :: Vite + Electron with hot reload (opens the workspace on first run)
```

The audio sidecar (`resources\AudioTap\AudioTap.exe`, self-contained — no .NET
runtime needed on target machines) is committed. Rebuild it with
`pwsh -File scripts\build-sidecar.ps1` only after changing the sidecar source
(needs the .NET 8 SDK).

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
at higher latency. The workspace's **Settings** section exposes the model
picker — no env vars or config files needed for normal use.

## Tests & verification

```bat
npm test                             :: unit tests
node scripts\test-audiotap.mjs 5000  :: live pipe smoke test (both audio sources must stream)
node scripts\probe-vad.mjs 16000     :: VAD end-to-end probe (speaks via Windows TTS, reports detections)
npm run probe:library                :: library end-to-end probe (ingest -> cache -> search -> gaps)
```

## Package — build from source

> Just want to **use** the app? Grab the prebuilt installer from the
> [Releases page](https://github.com/akinbi7/Ai-Caller/releases/latest) — see the
> **Download** section at the top. The commands below build it from source.

```bat
npm run build:win :: NSIS installer -> release\
```

Everything the app needs ships inside the package via electron-builder
`extraResources` — the AudioTap sidecar, the Silero VAD model, whisper.cpp
(CLI + model), and the MiniLM embeddings — so the installed app runs **offline,
out of the box** (~330 MB installer). Native modules (better-sqlite3,
onnxruntime-node) are rebuilt for the Electron ABI and unpacked from the asar.
The app resolves these at runtime in both dev and packaged layouts
(`electron/audio/paths.ts`).

**Releasing**: bump the version in `package.json`, push a matching `v*` tag, and
`.github/workflows/release.yml` builds on windows-latest and publishes the
single installer to a GitHub Release. The app is **unsigned** (no code-signing
certificate), so Windows SmartScreen shows a "Weak publisher" / "run anyway"
prompt on first launch — that's expected.

## Hotkeys (defaults)

| Hotkey | Action |
|---|---|
| `Ctrl+Shift+Space` | Panic — hide overlay instantly |
| `Ctrl+Shift+X` | Toggle click-through mode |
| `Ctrl+Alt+P` | Pause / resume the session |
| `Ctrl+Alt+A` | Answer the latest question now |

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
  library/         SQLite store, chunker, readers, MiniLM embedder, ingest,
                   search, gap analysis (Electron-free except the native DB)
src/renderer/      workspace + overlay UI (React, one bundle, ?win=setup)
src/shared/        typed IPC contract shared by main and renderer
sidecar/AudioTap/  .NET 8 + NAudio source: loopback + mic capture, format conversion
resources/         AudioTap.exe + Silero VAD model (committed),
                   whisper + embedding models (fetched, gitignored)
scripts/           build, fetch, and verification tooling
docs/              architecture + milestone notes
```

## Third-party components

Electron, React, Vite, TypeScript, NAudio, .NET, onnxruntime-node, IBM Plex
(SIL Open Font License), and the Silero VAD model — see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) for the full list with licenses.

## License

MIT — see [LICENSE](LICENSE).
