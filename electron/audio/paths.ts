import { app } from 'electron'
import * as path from 'node:path'

/**
 * Resolves bundled-resource paths for both layouts:
 *
 * Dev:      <repo>/resources/<segments>       (repo working tree)
 * Packaged: <install>/resources/<segments>    (electron-builder extraResources)
 *
 * Native consumers (onnxruntime-node, AudioTap.exe) must read real files —
 * never place these behind asar.
 */
export function resolveBundledResource(...segments: string[]): string {
  const base = app.isPackaged ? process.resourcesPath : path.join(app.getAppPath(), 'resources')
  return path.join(base, ...segments)
}