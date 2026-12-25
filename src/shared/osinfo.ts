/** Shared OS capability helpers (main process + tests). */

/** WDA_EXCLUDEFROMCAPTURE requires Win10 2004+ (build 19041). */
export const CONTENT_PROTECTION_MIN_BUILD = 19041

/** Windows build from os.release(), e.g. "10.0.26200" -> 26200 */
export function parseOsBuild(release: string): number {
  const parts = release.split('.')
  return parseInt(parts[2] ?? '0', 10) || 0
}

export function contentProtectionSupported(release: string): boolean {
  return parseOsBuild(release) >= CONTENT_PROTECTION_MIN_BUILD
}