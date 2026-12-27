# M7 plan — packaging + onboarding + publishing (FINALIZED)

> Locked 2026-12-27. Decisions: bundle all models; skip code signing; generate a
> simple icon; light onboarding; publish the installer to GitHub Releases.

## Locked decisions

1. **Bundle every model** (whisper + embeddings + VAD + sidecar) → a ~350 MB
   installer that works offline, out of the box. No first-run download step.
2. **Skip code signing** — unsigned; document the SmartScreen "run anyway" step.
3. **Generate a simple app icon** — a procedural, regenerable script that writes
   `build/icon.ico` (no external image tooling needed).
4. **Light onboarding** — readiness check + short welcome + setup checklist +
   audio/device check. Not a heavy wizard.
5. **Publish to GitHub Releases** — a GitHub Actions workflow builds and attaches
   the installer when a version tag is pushed.

## Scope

### Packaging
- Bundle whisper (`resources/whisper`) and ensure embeddings
  (`resources/models/embeddings`) ship via `extraResources`.
- Generate `build/icon.ico`; reference it in the build config.
- Verify native modules (better-sqlite3, onnxruntime-node) rebuild for the
  runtime ABI and unpack from asar.
- Build portable + NSIS locally and **smoke-test the packaged app** (launch,
  audio capture, STT, library/gaps, answers, session lifecycle).
- Document install + the SmartScreen note.

### Onboarding (light)
- First-run readiness check (models/resources present).
- Short welcome (what it does + privacy).
- Setup checklist: Add CV → Add JD → optional cloud provider.
- Audio/device check (loopback + VAD responding) so a first-timer knows it is
  actually listening.

### Publishing
- `.github/workflows/release.yml`: on a `v*` tag → checkout → Node → `npm ci` →
  `fix:sqlite` → fetch models → build → electron-builder publishes to GitHub
  Releases via `GITHUB_TOKEN`.
- Document the release flow (bump version, tag, push → automatic release).

## Task list

1. Icon: `scripts/make-icon.mjs` → `build/icon.ico`.
2. Package config: bundle whisper + embeddings; set `win.icon`.
3. Local build + smoke-test the packaged app.
4. Onboarding: readiness + welcome + checklist + audio check.
5. Release workflow (Actions) + release docs.
6. Tests + docs; commit.

## Out of scope

- Code signing, auto-update, macOS/Linux builds, Microsoft Store.