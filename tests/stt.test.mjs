import test from 'node:test'
import assert from 'node:assert'
// wav.ts is pure (no Electron imports) — Node's type stripping runs it directly.
import { buildWav, cleanWhisperOutput } from '../electron/audio/wav.ts'

test('cleanWhisperOutput strips timestamps and collapses whitespace', () => {
  assert.strictEqual(
    cleanWhisperOutput(
      ' [00:00:00.000 --> 00:00:02.500]   Hello   world \n [00:00:02.500 --> 00:00:04.000]  how are you',
    ),
    'Hello world how are you',
  )
  assert.strictEqual(cleanWhisperOutput('plain text with no timestamps'), 'plain text with no timestamps')
  assert.strictEqual(cleanWhisperOutput(''), '')
})

test('buildWav writes a valid 16 kHz mono s16 header', () => {
  const pcm = new Int16Array([1000, -2000, 3000])
  const wav = buildWav(pcm)
  assert.strictEqual(wav.toString('ascii', 0, 4), 'RIFF')
  assert.strictEqual(wav.toString('ascii', 8, 12), 'WAVE')
  assert.strictEqual(wav.readUInt32LE(24), 16000) // sample rate
  assert.strictEqual(wav.readUInt16LE(22), 1) // mono
  assert.strictEqual(wav.readUInt32LE(40), 6) // data size = 3 samples * 2 bytes
  assert.strictEqual(wav.length, 44 + 6)
  assert.strictEqual(wav.readInt16LE(44), 1000)
})