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
                                    STT (local whisper.cpp tiny.en via CLI
                                    subprocess - no API keys, per-source queue)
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

- `better-sqlite3` (pinned v12 + `npm run fix:sqlite`): documents / chunks /
  embeddings / gaps / settings; embeddings cached by chunk-text sha256;
  retrieval is in-process brute-force cosine (no sqlite-vec — m4-plan delta 4).
  DB at `<userData>/library.sqlite`; original files copied to
  `<userData>/library/`.
- API keys: none required so far — M3 STT runs local whisper.cpp. If a future
  cloud feature is added (M5 LLM), keys go through onboarding + Electron
  `safeStorage` (DPAPI on Windows) — never plaintext JSON, never in the repo.
  (Spec pinned `keytar`; keytar is archived upstream, safeStorage is the
  maintained DPAPI equivalent.)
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

## M3 notes (local speech-to-text + live transcript)

- **No cloud STT, no API keys.** The original plan (Deepgram Nova-3 / Groq
  fallback) is replaced by **local whisper.cpp** per product constraint.
  `whisper-cli.exe` runs as a subprocess per utterance — subprocess (not a
  native binding) keeps model swapping trivial, isolates crashes, and works
  with any stock whisper.cpp build.
- **Flow**: VAD `speech_end` (utterance PCM incl. 500 ms pre-roll) → temp WAV
  (16 kHz mono s16) → `whisper-cli -m <model> -f <wav> -l en -nt -np -t 4` →
  timestamp-stripped text → `transcript:update` IPC → overlay lines labelled
  Interviewer (them) / You (me). Per-source serial queues (speakers overlap);
  a failed utterance is dropped and logged — transcription never stalls
  capture. Latency ≈ 1.2–1.5 s per utterance (tiny.en, CPU). Pipe reconnect
  lives in the M2 pipeline; renderer resyncs missed state on page load.
- **Model swap (no code change)**: default `resources/whisper/models/ggml-tiny.en.bin`.
  Override via `WHISPER_EXE` / `WHISPER_MODEL` / `WHISPER_LANG` env vars or
  `<userData>/whisper-config.json` (`{"model": "models/ggml-small.en.bin"}`;
  relative paths resolve against `resources/whisper/`). Fetch alternates with
  `scripts/fetch-whisper.ps1 -Model ggml-small.en.bin`.
- **Provisioning**: whisper binaries are gitignored; `scripts/fetch-whisper.ps1`
  downloads a pinned build (commit-tagged release `b5907`, `whisper-bin-x64.zip`
  — version-tagged releases ship source only) plus the model.
- **Quality notes (tiny.en)**: drops some words on fast/soft speech; pre-roll
  can duplicate a boundary word across two utterance lines; `[BLANK_AUDIO]`
  hallucinations on silence fragments are filtered. `ggml-small.en.bin` is a
  one-command swap for noticeably better accuracy.
- **Limitation**: transcript lines are utterance-level finals (no word-level
  interims yet); the build also ships `whisper-stream.exe` for a future
  streaming pass.
- **Packaging**: whisper binaries are not in `extraResources` yet (dev-first
  milestone); M7 will bundle or fetch them.

## M4 notes (library, embeddings, gap analysis, setup window)

- **Library stack** (`electron/library/`, Electron-free except the native DB):
  readers (md/txt/pdf) → section-pure chunker (~600-char target; chunks never
  mix sections — mixed chunks give ambiguous labels and diluted embeddings) →
  hash-cached embeddings → SQLite. Gap extraction reads the **original stored
  file** (chunk normalization destroys the line structure its bullet/heading
  heuristics need; PDFs fall back to chunk text).
- **Embedder**: all-MiniLM-L6-v2 ONNX + hand-rolled BERT WordPiece tokenizer on
  the existing onnxruntime-node — no transformers.js (dep risk; the
  `scripts/probe-embed.mjs` probe validates similarity structure: related
  ≈ 0.69 vs unrelated ≈ 0.01). Mean-pooled + L2-normalized, so cosine = dot.
- **Retrieval**: brute-force cosine over chunk vectors (sub-ms at library
  scale); `topK(query, k)` API ready for M5; profile-card chunks always
  prepended. No sqlite-vec (see docs/m4-plan.md, delta 4).
- **Gap analysis (no LLM)**: heuristic requirement extraction from the active
  JD (Requirements/Qualifications/Skills/Nice-to-have zones; bullets + short
  lines; whole-doc bullet fallback) → per-requirement top-1 similarity →
  matched ≥ 0.38 / partial ≥ 0.25 / missing. Thresholds **calibrated against
  the fixture probe** — MiniLM dilutes short requirements against multi-topic
  chunks, so the generic 0.55/0.35 range under-matched real CVs. Evidence
  snippets become "bridges"; missing rows get learning-plan guidance. M5 can
  upgrade bridges to generated talking points.
- **Setup window**: normal (non-stealth) 960×660 window, same bundle via
  `?win=setup`; sections Add CV / Add job description / Skill gaps / Settings.
  Auto-opens on first run with an empty library; overlay ⚙ reopens it; the
  panic hotkey hides both windows. Settings writes M3's `whisper-config.json`
  + an embedding-model kv — model swapping stays click-away.
- **Native dep**: better-sqlite3 pinned v12 (v13+ ships Node-ABI-only bundled
  prebuilds and this machine has no C++ toolchain); `npm run fix:sqlite`
  installs the official Electron-125 prebuild after every npm install (the
  loader prefers `build/Release` over bundled prebuilds). pdf-parse is v2
  (class API, Apache-2.0).
- **Tooling**: `npm run probe:library` (ingest → cache → search → gaps
  verification inside Electron) and `npm run seed:library` (fixture JD+CV into
  the real library for UI testing).

## Cloud / API foundation (local + api)

Adds an optional cloud layer on top of the local-only M1–M4 stack — **no
rewrite**: local stays the default, cloud is opt-in per capability with
automatic fallback.

- **Generic OpenAI-compatible client** (`electron/providers/openaiCompatible.ts`):
  chat / embeddings / audio-transcriptions against any OpenAI-dialect endpoint.
  Covers OpenAI, Groq, OpenRouter, Anthropic (compat), Mistral, Together,
  Fireworks, DeepSeek, xAI and local servers (Ollama, LM Studio, vLLM,
  llama.cpp-server) by base-URL + model alone — "any AI API key" in practice.
  Providers with a different wire shape plug in as extra adapters in the
  registry (e.g. Deepgram native STT). Unit-tested with a mocked fetch.
- **SecureStore** (`electron/secureStore.ts`): API keys encrypted with
  Electron `safeStorage` (Windows DPAPI) before touching the SQLite file; only
  the main process decrypts, the renderer sees a `hasKey` flag, never key
  material.
- **ProviderService**: per-capability routing (`local` | `cloud` + provider +
  model), preset/custom provider configs, key management, client resolution.
  Local is the default for every capability.
- **Wiring**: STT routes cloud→local (`transcribeUtterance`); embeddings pick a
  cloud or local embedder (`getEmbedder`). Embedding cache keys are namespaced
  by embedder identity (`local:<dir>` / `cloud:<provider>:<model>`) and gap
  search filters to the active embedder's dimension — switching models never
  reuses stale/mixed vectors.
- **Settings UI → Cloud / API**: capability routing + provider management
  (presets + custom, key entry, connection Test).
- **Chat/completions client** — now wired by M5, including streaming
  `chatStream` over SSE. No new npm dependencies (global fetch/FormData).

## M5 notes (answer engine)

The answer engine turns the interviewer's questions into streamed cue cards,
consuming the Cloud/API foundation (provider routing + OpenAI-compatible client)
and the M4 library (retrieval). All logic lives in `electron/answer/`.

- **Flow**: interviewer utterance → question detection → answer cache →
  retrieve (profile prepended) → assemble `prompts/system-prompt.md` → LLM
  stream → parse bullets → overlay answer card → cache write.
- **Detection (option B)** (`answer/detect.ts`): answer genuine interview
  questions, skip small talk / filler / logistics. Small talk is filtered
  *before* the question test, so "Can you hear me?" / "How are you?" never fire,
  but "Okay, so tell me about your background" is not swallowed by the filler
  filter. Precision-first: when in doubt, skip.
- **Auto-only trigger**: no manual hotkey. Recent interviewer utterances are
  buffered and debounced (~1.2 s of silence); the combined text is evaluated and,
  if it's a question, answered. The debounce lets multi-utterance questions
  combine and avoids firing mid-sentence.
- **Interviewer-only**: the candidate's mic is not captured. The sidecar runs
  `--no-mic` (mic never opened), the pipeline drops any "me" frames, and the
  overlay hides the YOU dot. `capabilities.interviewerOnly` drives the UI.
- **Retrieval** (`answer/retrieve.ts`): embed the question, top-k library chunks,
  profile-card chunks always prepended. k=6 cloud / 3 local (prompt budget).
- **Prompt assembly** (`answer/prompt.ts`): fills the versioned
  `prompts/system-prompt.md` template and trims each section to a character
  budget so local models stay inside their prompt-size limit.
- **Streaming** (`providers/openaiCompatible.ts` `chatStream`): SSE deltas flow
  through `onDelta` as tokens arrive; the card renders bullets live. An abort
  signal backs the timeout (12 s cloud / 30 s local).
- **Answer cache** (SQLite `answers` table): keyed by question+model hash; a hit
  serves instantly without an LLM call.
- **Engine** (`answer/engine.ts`): orchestrates the above with injected deps
  (db, embedder, providers, transcript, JD, emit) so it is unit-testable with a
  mock client. Cloud error / timeout surfaces what streamed, else the error.
- **pipetag resync fix**: the renderer now *pulls* current pipeline/VAD/transcript
  state on mount (`state:get`), because main's `did-finish-load` resync and the
  pipeline's live events could fire before the renderer subscribed — which left
  the status tag stuck on "stopped".

## M6 notes (session lifecycle + hotkey)

M6 gates capture behind an explicit session so the copilot only listens during a
real interview — replacing the always-on demo behavior where ambient audio got
transcribed and answered.

- **State machine** (`idle → live → paused → ended`) in `electron/main.ts`;
  capture and answering are active only in `live`. A fresh launch is `idle`
  (nothing captured) until a session is started.
- **Pipeline split**: `prepare()` (load VAD + connect the sidecar, at launch) vs
  `setCapturing()` (start/stop frame streaming). The pipe connection persists
  across pause/resume so resuming is instant, and the capture gate is re-applied
  automatically on reconnect.
- **IPC**: `session:start/pause/resume/end/get` + a `session:state` push event.
  A new session clears the (ephemeral, never-persisted) transcript.
- **Overlay**: a session bar (state dot + Start/Pause/Resume/End) plus a
  pause/resume hotkey (`Ctrl+Alt+P`, chosen to avoid VS Code's Ctrl+Shift+P).
  The renderer pulls session state on mount — the same race fix as the pipetag.
- **Scope narrowed by the user**: export and the cost meter were dropped as
  unnecessary, so M6 is lifecycle + hotkey only.

## M7 notes (packaging, onboarding, publishing)

M7 turns the dev app into a distributable product and adds a first-run guide.

- **Bundled installers**: electron-builder produces a portable exe + NSIS
  installer. `extraResources` ships the sidecar, Silero VAD, whisper.cpp (CLI +
  model), and the MiniLM embeddings, so the packaged app runs offline out of the
  box (~330 MB installer). Native modules (better-sqlite3, onnxruntime-node) are
  rebuilt for the Electron ABI and unpacked from the asar (`asarUnpack`).
- **App icon**: `build/icon.ico` (7 sizes) generated by `scripts/make-icon.mjs`
  — procedural, no external image tooling.
- **Verified**: the packaged `win-unpacked` app was smoke-tested — resources
  resolve in the packaged layout, native modules load, the session lifecycle runs.
- **Onboarding**: the setup window opens on a "Get started" section — welcome +
  privacy, a setup checklist (CV / JD / optional cloud), and a system check
  (capture, VAD, Whisper, embeddings, audio device) so a first-timer knows it is
  ready. Light by design (no heavy wizard).
- **Publishing**: `.github/workflows/release.yml` builds on a `v*` tag and
  publishes both installers to a GitHub Release via the automatic GITHUB_TOKEN.
  Unsigned (no code-signing cert) → SmartScreen shows a "run anyway" prompt.
- **Scope narrowed by the user**: skip signing; bundle everything; light
  onboarding; publish to GitHub Releases. Export / cost meter were dropped back
  in M6 and stay out.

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
3. M3 — STT + transcript + reconnect ✅ (2026-12-25, local whisper.cpp — no cloud APIs)
4. M4 — ingestion + retrieval + profile card + gap analysis ✅ (2026-12-26, local MiniLM embeddings + SQLite + setup window)
5. M5 — answer engine ✅ (2026-12-27, question detection + retrieval + streamed cue cards; cloud LLM verified on Groq)
6. M6 — session lifecycle + pause/resume hotkey ✅ (2026-12-27; export + cost meter dropped by user)
7. M7 — packaging + onboarding + publishing ✅ (2026-12-27; bundled installers, generated icon, release workflow)
