import { spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import { resolveBundledResource } from './paths'

/**
 * Locates and manages the AudioTap.exe sidecar.
 *
 * Dev:      <repo root>/resources/AudioTap/AudioTap.exe  (scripts/build-sidecar.ps1)
 * Packaged: <install>/resources/AudioTap/AudioTap.exe    (electron-builder extraResources)
 *
 * The sidecar is a named-pipe server; nothing is captured until a client sends
 * {"cmd":"start"}, so spawning it at launch is cheap and keeps first-use
 * latency at zero. M3 wires the pipe client (audio/pipeClient.ts) to
 * SIDECAR_PIPE.
 */

export const SIDECAR_PIPE = String.raw`\\.\pipe\openaicaller-audio`

export interface SidecarInfo {
  exePath: string
  exists: boolean
  running: boolean
}

let child: ChildProcess | null = null

// Interviewer-only by default: the candidate mic tap is skipped (the mic is
// never opened) unless explicitly re-enabled. Mirrors pipeline.interviewerOnly.
let noMic = true
export function setSidecarNoMic(on: boolean): void {
  noMic = on
}

export function resolveSidecarExe(): string {
  return resolveBundledResource('AudioTap', 'AudioTap.exe')
}

export function sidecarInfo(): SidecarInfo {
  const exePath = resolveSidecarExe()
  return {
    exePath,
    exists: fs.existsSync(exePath),
    running: child != null && child.exitCode == null && !child.killed,
  }
}

export function spawnSidecar(): ChildProcess | null {
  const info = sidecarInfo()
  if (!info.exists) {
    console.warn(`[sidecar] AudioTap.exe not found at ${info.exePath} — run scripts/build-sidecar.ps1`)
    return null
  }
  if (child != null && child.exitCode == null) return child

  const args = ['--pipe', SIDECAR_PIPE]
  if (noMic) args.push('--no-mic')
  child = spawn(info.exePath, args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    windowsHide: true,
  })
  child.stderr?.on('data', (d: Buffer) => process.stdout.write(`[sidecar] ${d}`))
  child.on('exit', (code, signal) => {
    console.log(`[sidecar] AudioTap exited (code=${code} signal=${signal})`)
    child = null
  })
  child.on('error', (err) => {
    console.error(`[sidecar] failed to start AudioTap: ${err.message}`)
    child = null
  })
  console.log(`[sidecar] spawned ${info.exePath} (pipe ${SIDECAR_PIPE})`)
  return child
}

export function killSidecar(): void {
  if (child == null) return
  try {
    child.kill()
  } catch {
    /* already gone */
  }
  child = null
}
