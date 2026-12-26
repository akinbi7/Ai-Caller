// Embedder sanity probe: checks the similarity structure and timing of the
// local embedding model. Usage: node scripts/probe-embed.mjs [modelDir]
import { createEmbedder } from '../electron/library/embedder.ts'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const modelDir = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.join(ROOT, 'resources', 'models', 'embeddings', 'all-MiniLM-L6-v2')

const dot = (a, b) => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

const emb = await createEmbedder(modelDir)
console.log(`model: ${emb.describe} (dim=${emb.dim})`)

const texts = [
  'How do I cook pasta at home',
  'Italian pasta recipe ideas for dinner',
  'Kubernetes cluster administration and Helm charts',
  'Senior backend engineer with 5 years of Go experience',
]
const t0 = Date.now()
const vecs = await emb.embed(texts)
const ms = Date.now() - t0
console.log(`embedded ${texts.length} texts in ${ms} ms (${Math.round(ms / texts.length)} ms/text)`)

const sim = (i, j) => dot(vecs[i], vecs[j])
console.log('similarity matrix:')
for (let i = 0; i < texts.length; i++) {
  const row = []
  for (let j = 0; j < texts.length; j++) row.push(sim(i, j).toFixed(3))
  console.log(`  [${i}] ${texts[i].slice(0, 44).padEnd(46)} ${row.join('  ')}`)
}

const checks = [
  ['self-similarity is 1.0', Math.abs(sim(0, 0) - 1) < 1e-3],
  ['related texts score higher', sim(0, 1) > sim(0, 2)],
  ['unrelated gap is clear', sim(0, 1) - sim(0, 2) > 0.1],
  ['norm is 1', Math.abs(Math.sqrt(dot(vecs[1], vecs[1])) - 1) < 1e-3],
]
let ok = true
for (const [name, pass] of checks) {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}`)
  if (!pass) ok = false
}
emb.dispose()
process.exit(ok ? 0 : 1)