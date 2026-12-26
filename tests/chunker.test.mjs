import test from 'node:test'
import assert from 'node:assert'
import { createHash } from 'node:crypto'
import { chunkDocument } from '../electron/library/chunker.ts'

test('chunks preserve heading sections', () => {
  const text = '# Title\n\nIntro paragraph here.\n\n## Requirements\n- bullet one\n- bullet two\n'
  const chunks = chunkDocument(text)
  assert.ok(chunks.length >= 1)
  assert.ok(chunks.some((c) => c.section.includes('Requirements')))
})

test('chunk text is whitespace-normalized', () => {
  const chunks = chunkDocument('- first   bullet\n\n- second\tbullet\n')
  assert.ok(chunks.length >= 1)
  assert.ok(chunks.every((c) => !/\n|\t/.test(c.text)))
  assert.ok(chunks.every((c) => c.text === c.text.trim()))
})

test('long documents split near the target size', () => {
  const para = 'x'.repeat(200)
  const text = Array.from(
    { length: 10 },
    (_, i) => `## Section ${i}\n\n${para} sentence ${i}.\n\n${para} more ${i}.\n`,
  ).join('\n')
  const chunks = chunkDocument(text, { targetChars: 300, maxChars: 450 })
  assert.ok(chunks.length >= 6, `expected several chunks, got ${chunks.length}`)
  assert.ok(chunks.every((c) => c.text.length <= 600))
})

test('hash is the sha256 of the normalized chunk text', () => {
  const chunks = chunkDocument('hello world\n')
  assert.strictEqual(chunks[0].hash, createHash('sha256').update(chunks[0].text, 'utf8').digest('hex'))
})