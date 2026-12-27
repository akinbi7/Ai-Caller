# M6 plan — session lifecycle + hotkeys (FINALIZED, narrowed)

> Locked 2026-12-27. Scope narrowed per user: **export** and **cost meter** are
> dropped ("not necessary"). M6 = session lifecycle + hotkeys, in two slices.

## Locked decisions

1. **Lifecycle on as described** — capture is OFF until a session is started;
   pause holds capture but keeps the transcript; end stops capture.
2. **Export dropped** — the user does not need to save transcripts. (Re-addable
   later if wanted; out of scope here.)
3. **Cost meter dropped** — the user does not think token/cost tracking is
   necessary. (Re-addable later; out of scope here.)
4. **Hotkeys** — add a session pause/resume hotkey; keep panic + click-through.
   Fixed set (configurable remapping deferred).
5. **Two slices** — lifecycle first, hotkeys second.

## Why lifecycle is the core

Today capture runs from launch, so ambient noise (music/TV) gets transcribed and
answered. Session gating means the copilot only listens during a real interview:
**start** = begin capturing, **pause** = hold, **end** = stop. Better privacy and
correct interview boundaries — and it removes the ambient-noise problem at the source.

## Session state machine

`idle → live → paused → ended`

- `session:start` — from idle/ended (or paused) → **live**: begin capturing, clear
  the transcript (a new interview starts fresh).
- `session:pause` — live → **paused**: stop capturing, keep the transcript.
- `session:resume` — paused → **live**: resume capturing, keep the transcript.
- `session:end` — live/paused → **ended**: stop capturing.

Capture and the answer engine are active **only** in `live`. The transcript is
ephemeral (cleared on a new session; never persisted — decision 2).

## Slice 1 — lifecycle

1. `src/shared/ipc.ts`: `SessionState` type + session IPC contract + `session:state` event.
2. `electron/audio/pipeline.ts`: split **prepare** (load VAD + connect the sidecar,
   at launch) from **setCapturing** (start/stop frame streaming, gated by session).
   The pipe connection persists across pause/resume; only frame streaming toggles.
3. `electron/main.ts`: session state machine + `session:start/pause/resume/end`
   handlers + `session:get`; gate pipeline capture and the answer engine on `live`;
   broadcast `session:state`; clear the transcript on a new session.
4. `src/renderer/App.tsx`: start/pause/end controls + a session-state readout;
   the overlay no longer implies always-on capture.
5. Typecheck + tests.

## Slice 2 — hotkeys

6. Register a pause/resume hotkey (e.g. `Ctrl+Shift+P`) + keep panic/click-through.
7. Overlay hint + tests + docs.

## Out of scope (this milestone)

- Export / transcript saving / PDF (dropped — decision 2).
- Cost meter / token tracking (dropped — decision 3).
- Configurable hotkey remapping.
- M5 polish (shorter/expand answer buttons) — separate.