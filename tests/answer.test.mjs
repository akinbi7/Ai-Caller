import test from 'node:test'
import assert from 'node:assert'
import { evaluateUtterance, classifyAnswerHead } from '../electron/answer/detect.ts'
import { parseBullets } from '../electron/answer/bullets.ts'

// ---- question detection (option B) ----

test('skips logistical / small-talk questions', () => {
  for (const t of [
    'Can you hear me?',
    'Can you hear me okay?',
    'How are you?',
    "How's it going?",
    'Is this working?',
    'Testing, testing.',
    'Are you there?',
    'Can you see my screen?',
  ]) {
    const v = evaluateUtterance(t)
    assert.strictEqual(v.answer, false, `should skip: "${t}" (got ${v.reason})`)
    assert.strictEqual(v.reason, 'small talk', `"${t}"`)
  }
})

test('skips standalone filler / acknowledgements', () => {
  for (const t of ['Okay.', 'Sure', 'Mm-hm', 'Great', 'Thanks', 'Next', 'Go ahead', 'Huh?']) {
    const v = evaluateUtterance(t)
    assert.strictEqual(v.answer, false, `should skip: "${t}"`)
    assert.ok(['small talk', 'too short'].includes(v.reason), `"${t}" -> ${v.reason}`)
  }
})

test('answers genuine interview questions', () => {
  for (const t of [
    "What's your experience with Go?",
    'Why do you want this role?',
    'Tell me about a challenging project.',
    'How do you handle conflict?',
    'So, how do you handle conflict?',
    'Describe a time you led a team.',
    'What are your strengths?',
  ]) {
    const v = evaluateUtterance(t)
    assert.strictEqual(v.answer, true, `should answer: "${t}" (got ${v.reason})`)
    assert.strictEqual(v.question, t.replace(/\s+/g, ' ').trim())
  }
})

test('answers prompt phrases even without a question mark', () => {
  assert.strictEqual(evaluateUtterance('Walk me through your resume.').answer, true)
  assert.strictEqual(evaluateUtterance('Explain your approach to debugging.').answer, true)
})

test('keeps prompts that start with a filler word', () => {
  const v = evaluateUtterance('Okay, so tell me about your background.')
  assert.strictEqual(v.answer, true, 'not swallowed by standalone "okay"')
  const v2 = evaluateUtterance('Next, tell me about your leadership experience.')
  assert.strictEqual(v2.answer, true, 'not swallowed by standalone "next"')
})

test('skips statements and fragments', () => {
  for (const t of [
    'I think that covers everything.',
    'The weather was nice today.',
    'Yeah I agree with that.',
    'Um',
  ]) {
    const v = evaluateUtterance(t)
    assert.strictEqual(v.answer, false, `should skip: "${t}"`)
  }
})

test('handles empty input', () => {
  const v = evaluateUtterance('   ')
  assert.strictEqual(v.answer, false)
  assert.strictEqual(v.reason, 'empty')
})

// ---- auto-answer SKIP classification (the LLM decides if it is a question) ----

test('classifyAnswerHead detects a SKIP at the head of the stream', () => {
  assert.strictEqual(classifyAnswerHead('SKIP'), 'skip')
  assert.strictEqual(classifyAnswerHead('skip'), 'skip')
  assert.strictEqual(classifyAnswerHead('  SKIP'), 'skip')
  assert.strictEqual(classifyAnswerHead('SKIP: small talk'), 'skip')
})

test('classifyAnswerHead waits on a partial SKIP instead of misfiring', () => {
  assert.strictEqual(classifyAnswerHead(''), 'partial-skip')
  assert.strictEqual(classifyAnswerHead('S'), 'partial-skip')
  assert.strictEqual(classifyAnswerHead('SK'), 'partial-skip')
  assert.strictEqual(classifyAnswerHead('SKI'), 'partial-skip')
})

test('classifyAnswerHead passes real answers through', () => {
  assert.strictEqual(classifyAnswerHead('- Led a payments migration'), 'answer')
  assert.strictEqual(classifyAnswerHead('Senior engineer with 8 years'), 'answer')
  assert.strictEqual(classifyAnswerHead("Sky's the limit"), 'answer')
})

// ---- bullet parsing ----

test('parseBullets strips dash / bullet / number markers', () => {
  assert.deepStrictEqual(parseBullets('- Led payments migration\n- Reduced latency 40%'), [
    'Led payments migration',
    'Reduced latency 40%',
  ])
  assert.deepStrictEqual(parseBullets('1. First thing\n2. Second thing'), ['First thing', 'Second thing'])
  assert.deepStrictEqual(parseBullets('• alpha\n• beta'), ['alpha', 'beta'])
})

test('parseBullets handles bare newlines and blanks', () => {
  assert.deepStrictEqual(parseBullets('First\n\nSecond\n'), ['First', 'Second'])
})

test('parseBullets caps the count and strips emphasis', () => {
  const out = parseBullets('- a\n- b\n- c\n- d\n- e\n- f\n- g', 4)
  assert.strictEqual(out.length, 4)
  assert.deepStrictEqual(parseBullets('- **Bold bullet**'), ['Bold bullet'])
})

test('parseBullets drops headings and empty input', () => {
  assert.deepStrictEqual(parseBullets('# Summary\n- real bullet'), ['real bullet'])
  assert.deepStrictEqual(parseBullets(''), [])
})