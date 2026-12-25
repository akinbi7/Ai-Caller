/**
 * Pure audio/text helpers for the STT path — no Electron imports so they can
 * be unit-tested under plain `node --test`.
 */

/** WAV header (16 kHz mono s16le) + PCM, ready for whisper-cli -f. */
export function buildWav(pcm: Int16Array): Buffer {
  const dataBytes = pcm.length * 2
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataBytes, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16) // PCM fmt chunk size
  header.writeUInt16LE(1, 20) // format: PCM
  header.writeUInt16LE(1, 22) // channels: mono
  header.writeUInt32LE(16000, 24) // sample rate
  header.writeUInt32LE(32000, 28) // byte rate
  header.writeUInt16LE(2, 32) // block align
  header.writeUInt16LE(16, 34) // bits per sample
  header.write('data', 36)
  header.writeUInt32LE(dataBytes, 40)
  return Buffer.concat([header, Buffer.from(pcm.buffer, pcm.byteOffset, dataBytes)])
}

/**
 * Normalizes whisper-cli stdout to a single line of text: strips segment
 * timestamp markers (" [00:00:01.230 --> 00:00:03.450]") defensively even
 * though -nt is passed, collapses whitespace, trims.
 */
export function cleanWhisperOutput(stdout: string): string {
  return stdout
    .replace(/\[\d{2}:\d{2}:\d{2}[.,]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[.,]\d{3}\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}