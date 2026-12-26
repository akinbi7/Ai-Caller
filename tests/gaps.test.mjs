import test from 'node:test'
import assert from 'node:assert'
import { extractRequirements, classifyScore, GAP_THRESHOLDS } from '../electron/library/gaps.ts'

test('classifyScore respects the calibrated thresholds', () => {
  assert.strictEqual(classifyScore(0.9), 'matched')
  assert.strictEqual(classifyScore(GAP_THRESHOLDS.matched), 'matched')
  assert.strictEqual(classifyScore(GAP_THRESHOLDS.matched - 0.01), 'partial')
  assert.strictEqual(classifyScore(GAP_THRESHOLDS.partial), 'partial')
  assert.strictEqual(classifyScore(0.0), 'missing')
  assert.ok(GAP_THRESHOLDS.matched > GAP_THRESHOLDS.partial)
})

test('extractRequirements finds bullets under requirement headings', () => {
  const jd = [
    '# Engineer',
    '## Requirements',
    '- Five years of backend experience with distributed systems',
    '- Experience with Kubernetes and container orchestration at scale',
    '## Responsibilities',
    '- Lead code reviews and mentor junior engineers',
    '## Nice to have',
    '- Open source contributions to related projects',
  ].join('\n')
  const reqs = extractRequirements(jd)
  assert.ok(reqs.length >= 2)
  assert.ok(reqs.every((r) => r.text.length >= 25))
  assert.ok(reqs.some((r) => /kubernetes/i.test(r.text)))
  assert.ok(!reqs.some((r) => /code reviews/i.test(r.text)), 'Responsibilities zone must be excluded')
  assert.ok(reqs.some((r) => /open source/i.test(r.text)), 'Nice-to-have zone must be included')
})

test('extractRequirements falls back to bullets without headings', () => {
  const jd = 'We are hiring.\n\n- Strong Go skills required for the role\n- Distributed systems experience a plus for us\n'
  const reqs = extractRequirements(jd)
  assert.ok(reqs.length >= 2)
  assert.ok(reqs.every((r) => r.section === 'Job description'))
})

test('extractRequirements dedupes identical items', () => {
  const line = '- Experience with distributed systems and microservices architecture'
  const reqs = extractRequirements(Array(50).fill(line).join('\n'))
  assert.strictEqual(reqs.length, 1)
})