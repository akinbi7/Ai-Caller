# M4 plan — ingestion, retrieval, gap analysis

> Sketch approved before implementation. Local-only: no API keys, no cloud,
> documents never leave the machine (consistent with M2/M3).

## Goal

Turn your documents (job description, resume, notes) into a local searchable
library, and answer "which JD requirements am I exposed on?" — feeding the
existing overlay gap panel and preparing context for the M5 answer engine.

## Scope

### In scope

1. **Ingestion** — Add-document button in the overlay (native file dialog,
   momentary and system-owned so stealth is not broken) + a library folder
   (`<userData>/library`). Formats: `.md`/`.txt` first-class, `.pdf` via a
   pure-JS extractor (decision point #2). Section-aware chunking
   (~400–800 chars, heading metadata kept), embeddings **cached by content
   hash** so re-ingesting is free and duplicates dedupe.
2. **Storage** — `better-sqlite3`: documents / chunks / embeddings / profile /
   gaps tables. Vector search = in-process cosine over the chunk table
   (decision point #3 — the architecture doc originally pinned `sqlite-vec`,
   but for a personal library of hundreds-to-thousands of chunks, brute force
   is <5 ms per query and removes a fiddly native extension from the build;
   the doc will be updated).
3. **Embeddings** — local ONNX model via the existing `onnxruntime-node` + a
   tokenizer lib (decision point #1). Same provisioning pattern as
   Whisper/Silero: fetch script, gitignored binary, config/env override to
   swap models.
4. **Retrieval API** — `search(query, topK=6)` returning labelled chunks;
   **profile card always prepended**. Exposed via IPC for M5 to consume; not
   user-facing itself in M4.
5. **Profile card** — `profile.md` (short career summary) stored and always
   included in retrieval context. Read-only in M4 (edit the file; overlay
   editor is M6/M7 polish).
6. **Gap analysis (no LLM)** — heuristic JD-requirement extraction
   (Requirements/Qualifications sections, bullet parsing) → embed each
   requirement → similarity-match against resume/library chunks →
   **matched / partial / missing** with a best-evidence "bridge" snippet.
   Feeds the **existing** overlay gap panel via the already-defined
   `gap:update` IPC — that UI was built in M1 and is currently dead; M4
   brings it alive.
7. **Docs + tests** — architecture M4 notes, README, brief tests (below).

### Out of scope (deferred)

- Question detection + answer generation (**M5**) — and note: since paid APIs
  are not an option, M5's "LLM streaming" will also need to be local
  (llama.cpp-class model). M4's similarity-based gap analysis is the no-LLM
  version; M5 can upgrade "bridges" to generated advice.
- `.docx` parsing, transcript-aware gap matching ("what the interviewer
  probed"), onboarding flow (M7), overlay document editor.

## Decision points

1. **Embedding model**: **all-MiniLM-L6-v2** (384-dim, fast on CPU, proven for
   small-library RAG) as default, **bge-small-en-v1.5** available as a
   one-line swap — same swap philosophy as Whisper. Tokenizer via
   `@huggingface/transformers` (MIT, uses our existing onnxruntime-node);
   fallback if it misbehaves in Electron: `fastembed`.
2. **PDF in M4**: **yes, include** (JDs are usually PDFs) via `pdf-parse`; if
   its import quirk causes trouble, ship `.md`/`.txt` first and PDF follows
   within the milestone.
3. **Vector search**: **better-sqlite3 + brute-force cosine**, skip
   `sqlite-vec` (doc updated accordingly). Revisit only if a library ever
   exceeds ~50k chunks.
4. **Gap thresholds**: start matched ≥ 0.55 / partial ≥ 0.35 cosine (tunable
   constants, fixture-tested).

## Risks

- `better-sqlite3` native module on Electron 31 — prebuilds exist for its
  ABI, but if not, node-gyp needs VS Build Tools. Mitigation: verify install
  early; fallback is a JSON store (worse, but unblocks).
- `@huggingface/transformers` is a sizable dep and pulls its own ORT
  expectations — mitigated by it reusing onnxruntime-node in Node; worst case,
  swap to `fastembed`.
- Gap-analysis quality without an LLM is heuristic — acceptable for "exposure
  radar"; M5 refines.
- Embedding a full JD takes ~1–3 s on CPU — async with a status indicator, no
  UX blocker.

## Testing (brief)

- Unit: chunker (headings, size bounds), gap classification thresholds on
  fixture text, hash-cache dedupe.
- One ingestion→retrieval smoke: embed a small fixture doc, query it, assert
  the right chunk ranks top.
- One live check: ingest a real JD + resume via the dialog, confirm the gap
  panel populates.

## Build order

storage+search → embeddings+fetch script → ingestion+UI button → retrieval
API → gap analysis+panel → docs/tests.

First implementation step: verify `better-sqlite3` installs cleanly against
Electron 31, since that is the riskiest assumption.

---

## Implementation deltas (2026-12-26 — what changed from this plan)

1. **Setup window replaces the overlay "Add document" button.** The approved UI
   sketch (Add CV / Add job description / Skill gaps / Settings) became a
   dedicated normal window (same bundle, `?win=setup`), auto-opening on first
   run with an empty library; the overlay keeps only the ⚙ button + live gap
   panel. The panic hotkey hides both windows.
2. **Embedder: hand-rolled BERT WordPiece + ONNX** (onnxruntime-node, already a
   dependency) instead of @huggingface/transformers — fewer deps, no ORT
   version coupling; `scripts/probe-embed.mjs` validates similarity structure
   (related 0.69 vs unrelated 0.01). Model: all-MiniLM-L6-v2 fp32 ONNX +
   vocab.txt via `scripts/fetch-embedder.ps1`.
3. **Gap thresholds calibrated: matched 0.38 / partial 0.25** (plan said
   0.55/0.35). The fixture probe showed MiniLM dilutes short requirements
   against multi-topic chunks (strong match ≈ 0.40, noise ≈ 0.20); generic
   thresholds under-matched real CVs.
4. **better-sqlite3 pinned v12** + `scripts/fix-sqlite-electron.ps1`: v13+
   ships only Node-ABI bundled prebuilds (no Electron assets) and the dev
   machine has no C++ toolchain; v12 publishes official Electron-125
   prebuilds. The fix script re-applies them after every `npm install`
   (install scripts are policy-gated in this environment). The plan's
   risk-1 materialized exactly as feared — and was resolved without build
   tools.
5. **pdf-parse v2** (class API `new PDFParse({data})` → `getText()`,
   Apache-2.0) — the plan-era v1 deep-import path no longer exists.
6. **Section-pure chunks**: the chunker never mixes heading sections in one
   chunk (found via unit tests: mixed chunks give ambiguous section labels and
   diluted embeddings — the root cause of the first calibration skew).
7. **Gap extraction reads the original stored file**, not chunk text
   (normalization destroys the line structure its heuristics need; PDFs fall
   back to chunk text).
8. **Tooling added**: `npm run probe:library` (Electron-ABI integration probe)
   and `npm run seed:library` (fixture data into the real library for UI
   verification).
