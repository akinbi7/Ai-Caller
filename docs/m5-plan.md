# M5 plan — answer engine (FINALIZED)

> Locked 2026-12-27 after planning Q&A. Builds on the local+cloud foundation
> (shipped): this milestone consumes its OpenAI-compatible client + provider
> routing. No code changes to local STT/embeddings beyond the interviewer-only
> switch below.

## Locked decisions

1. **Provider-agnostic** — any OpenAI-compatible API + model works (OpenAI, Groq,
   OpenRouter, **NVIDIA NIM**, Mistral, Together, custom endpoints, local servers).
   NVIDIA NIM added as a built-in preset; the custom-provider field covers the rest.
   "Any model" = the user types whatever model name their provider serves.
2. **Cloud-first default** — the answer engine uses cloud whenever a key is
   configured (recommended: Groq — fast/cheap; or OpenAI). Local LLM is a
   power-user option (Ollama / LM Studio / llama-server), fully configurable
   (model, timeout, prompt budget), and deliberately **not** tuned to any one
   machine. No LLM runtime is embedded — the app detects a running local server.
3. **Auto-only, no manual hotkey** — the AI detects the interviewer's question and
   answers automatically, fast. The manual-answer hotkey is dropped from the core
   flow (`answerNow` IPC stays internal).
4. **Detection = option B** — answer only genuine interview questions; skip small
   talk / filler / logistical chatter ("How are you?", "Can you hear me?",
   "okay, um, next…"). It never misses a real question — it only skips non-questions.
5. **Interviewer-only ("them")** — the candidate's own voice ("me") is no longer
   captured or shown. The overlay drops the YOU dot; VAD / STT / transcript run on
   the interviewer (loopback) only. **Mic capture defaults OFF** (the sidecar won't
   open the microphone), with an optional Settings toggle for anyone who wants it.
   Benefit: less processing → faster answers, plus better privacy.

## Flow

```
transcript (them only)
  → question detection (option B)
  → question cache (hash of question+model)   [hit → serve instantly]
  → miss: embed question → retrieval top-k (profile chunks prepended + active JD;
          k=6 cloud / 2–3 local)
  → assemble prompts/system-prompt.md (profile · jd · transcript · question)
  → LLM stream (cloud provider | local server), cloud→local fallback
  → parse 3–5 bullets → overlay answer card (streaming deltas) → write cache
```

Timeout: 12 s cloud (fall back / show partial); local timeout configurable (~30 s default).

## Speed budget (cloud-first — the primary path)

Detection fires on the question endpoint; retrieval + prompt kept tight so prefill is
fast; streaming renders bullets live. Target: first tokens ~1 s, full card ~1–3 s on cloud.

## Task list

1. **Streaming in the OpenAI-compatible client** (`chatStream` + SSE parse) — started.
2. **Answer cache table** (`answers`: hash → question/bullets/provider/model/ts) + migration.
3. **Question detection (option B)** — interrogative + interview-intent heuristic, skip
   small talk; combine consecutive them-utterances; pure + unit-tested.
4. **Retrieval integration** — embed question → topK (profile prepended + JD), k tuned local/cloud.
5. **Prompt assembly** — load `prompts/system-prompt.md`, substitute placeholders, budget-trim.
6. **Answer engine** — orchestrate detect→cache→retrieve→assemble→stream→parse→emit→cache;
   timeouts + cloud→local fallback + partial-on-timeout.
7. **Bullet parsing** — 3–5 bullets from LLM output (STAR for behavioural).
8. **Wire answer IPC** — implement stubbed `answer:now/shorter/expand/mode`; push
   `answer:delta`/`answer:done` to the overlay.
9. **Interviewer-only** — pipeline skips "me"; overlay drops YOU dot; sidecar mic-off
   default (`--no-mic`) + rebuild; optional Settings toggle.
10. **LLM provider selection** — `clientFor('llm')`/`modelFor('llm')`; NVIDIA NIM +
    llama-server presets; optional local-server detection.
11. **Auto-only** — manual hotkey out of the core flow.
12. **Tests** — detection, bullet parsing, prompt assembly, cache, streaming (mocked SSE),
    retrieval order, timeout/fallback.
13. **Docs** — architecture M5 notes, README (answer engine + provider setup), milestone.

## Out of scope

- Embedding an LLM runtime (detect local servers instead).
- Manual answer hotkey (dropped — decision 3).
- Capturing / transcribing the candidate ("me") (removed — decision 5).
- Tuning/benchmarking local LLM on the dev machine (local is for other users — decision 2).