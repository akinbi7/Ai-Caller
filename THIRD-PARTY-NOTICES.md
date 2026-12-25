# Third-party notices

Ai Caller incorporates the following third-party components, libraries, and
machine-learning models. Each remains under its own license; this file
identifies them and where to find the full license texts.

## Machine-learning model

| Component | Version / source | License |
|---|---|---|
| Silero VAD (`resources/models/silero_vad_16k_sequence.onnx`) | [snakers4/silero-vad](https://github.com/snakers4/silero-vad), sequence ONNX export; fetched via `scripts/fetch-silero.ps1` | MIT License — Copyright (c) 2020-present Silero Team |

## Runtime dependencies (npm)

| Component | License |
|---|---|
| [onnxruntime-node](https://www.npmjs.com/package/onnxruntime-node) (Microsoft) | MIT |

Electron (below) bundles Chromium (BSD-3-Clause) and Node.js (MIT); see
[Electron's attribution page](https://www.electronjs.org/docs/latest/tutorial/license-chromium)
for the complete list of bundled components.

## Development dependencies (npm)

| Component | License |
|---|---|
| [electron](https://www.electronjs.org/) | MIT |
| [electron-builder](https://www.electron.build/) | MIT |
| [react](https://react.dev/) / [react-dom](https://react.dev/) | MIT |
| [vite](https://vite.dev/) | MIT |
| [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react) | MIT |
| [typescript](https://www.typescriptlang.org/) | Apache-2.0 |
| [typescript-eslint](https://typescript-eslint.io/) | MIT |
| [eslint](https://eslint.org/) / [@eslint/js](https://github.com/eslint/eslint) | MIT |
| [concurrently](https://github.com/open-cli-tools/concurrently) | MIT |
| [cross-env](https://github.com/kentcdodds/cross-env) | MIT |
| [wait-on](https://github.com/jeffbsu/wait-on) | MIT |
| [@types/node](https://github.com/DefinitelyTyped/DefinitelyTyped), [@types/react](https://github.com/DefinitelyTyped/DefinitelyTyped), [@types/react-dom](https://github.com/DefinitelyTyped/DefinitelyTyped) | MIT |

## Audio sidecar (native, `sidecar/AudioTap/`)

| Component | License |
|---|---|
| [.NET 8](https://dotnet.microsoft.com/) (Microsoft) | MIT |
| [NAudio 2.2.1](https://github.com/naudio/NAudio) | MIT |

The sidecar is built with `scripts/build-sidecar.ps1` and is not committed
as a binary (`*.exe` is gitignored).

## Trademarks

All product, company, and project names mentioned are the property of their
respective owners. Electron, React, Vite, TypeScript, NAudio, Silero, and
Microsoft names are used for identification only.