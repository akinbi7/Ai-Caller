import test from 'node:test'
import assert from 'node:assert'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { renderPrompt, loadPromptTemplate, stripComments } from '../electron/answer/prompt.ts'

// NOTE: the AnswerEngine itself is NOT unit-tested here. It has runtime
// relative imports (./retrieve, ./prompt, ./bullets) that tsc-CJS resolves in
// production but Node's ESM type-stripping cannot, so importing engine.ts under
// `node --test` fails. Engine orchestration is covered by the live app run and
// (optionally) an Electron probe over the compiled dist-electron bundle. The
// pure pieces the engine composes — detect, bullets, prompt — are unit-tested
// in answer.test.mjs / here.

const REPO = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const TEMPLATE = path.join(REPO, 'prompts', 'system-prompt.md')

test('renderPrompt fills placeholders, marks profile, labels speakers', () => {
  const tpl =
    'PROFILE: {{retrieved_chunks}}\nJD: {{jd}}\nTRANSCRIPT: {{transcript}}\nQUESTION: {{question}}'
  const out = renderPrompt(tpl, {
    question: 'Why this role?',
    retrievedChunks: [
      { title: 'My CV', section: 'Exp', text: 'Led a Go migration', profile: false },
      { title: 'Profile', section: '', text: 'Senior engineer', profile: true },
    ],
    jdText: 'We need Go experience.',
    transcriptLines: [
      { source: 'them', text: 'Why this role?' },
      { source: 'me', text: 'I love backend work.' },
    ],
  })
  assert.match(out, /QUESTION: Why this role\?/)
  assert.match(out, /\[PROFILE\] Senior engineer/)
  assert.match(out, /\[My CV › Exp\] Led a Go migration/)
  assert.match(out, /Interviewer: Why this role\?/)
  assert.match(out, /You: I love backend work\./)
  assert.ok(!out.includes('{{'), 'no unfilled placeholders')
})

test('renderPrompt trims long sections to budget', () => {
  const out = renderPrompt(
    'JD: {{jd}}\nCHUNKS: {{retrieved_chunks}}',
    {
      question: 'q',
      retrievedChunks: [{ title: 'T', section: '', text: 'x'.repeat(500), profile: false }],
      jdText: 'y'.repeat(2000),
      transcriptLines: [],
    },
    { maxChunkChars: 100, maxJdChars: 200 },
  )
  const jdLine = out.split('\n').find((l) => l.startsWith('JD:'))
  const chunkLine = out.split('\n').find((l) => l.startsWith('CHUNKS:'))
  assert.ok(jdLine.length < 260, `jd trimmed (got ${jdLine.length})`)
  assert.ok(chunkLine.length < 160, `chunk trimmed (got ${chunkLine.length})`)
})

test('loadPromptTemplate reads the real template and strips comments', () => {
  const tpl = loadPromptTemplate(TEMPLATE)
  assert.ok(tpl.includes('live interview copilot'))
  assert.ok(!tpl.includes('<!--'), 'comment header stripped')
  assert.ok(tpl.includes('{{question}}'), 'placeholders preserved for renderPrompt')
  assert.strictEqual(stripComments('a<!--x-->b'), 'ab')
})