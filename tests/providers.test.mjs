import test from 'node:test'
import assert from 'node:assert'
import {
  OpenAiCompatibleClient,
  normalizeBaseUrl,
} from '../electron/providers/openaiCompatible.ts'

const CONFIG = {
  id: 'testprov',
  kind: 'openai-compatible',
  label: 'Test',
  baseUrl: 'https://api.example.com/v1',
  defaultModel: 'test-model',
}

function withMockFetch(handler) {
  const calls = []
  const orig = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    return handler(String(url), init)
  }
  return { calls, restore: () => (globalThis.fetch = orig) }
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } })

function makeClient(getApiKey = () => 'sk-test-key') {
  return new OpenAiCompatibleClient({ config: CONFIG, getApiKey })
}

test('normalizeBaseUrl appends /v1 when missing and keeps existing versions', () => {
  assert.strictEqual(normalizeBaseUrl('https://api.openai.com'), 'https://api.openai.com/v1')
  assert.strictEqual(normalizeBaseUrl('https://api.openai.com/'), 'https://api.openai.com/v1')
  assert.strictEqual(normalizeBaseUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1')
  assert.strictEqual(normalizeBaseUrl('https://api.groq.com/openai/v1'), 'https://api.groq.com/openai/v1')
  assert.strictEqual(normalizeBaseUrl('http://localhost:11434'), 'http://localhost:11434/v1')
})

test('chat posts to /chat/completions with auth + parses content', async () => {
  const { calls, restore } = withMockFetch(() =>
    json({ choices: [{ message: { content: 'Hello from the model' } }] }),
  )
  try {
    const out = await makeClient().chat([{ role: 'user', content: 'hi' }])
    assert.strictEqual(out, 'Hello from the model')
    assert.strictEqual(calls.length, 1)
    assert.strictEqual(calls[0].url, 'https://api.example.com/v1/chat/completions')
    assert.strictEqual(calls[0].init.method, 'POST')
    assert.strictEqual(calls[0].init.headers.Authorization, 'Bearer sk-test-key')
    const body = JSON.parse(calls[0].init.body)
    assert.strictEqual(body.model, 'test-model')
    assert.deepStrictEqual(body.messages, [{ role: 'user', content: 'hi' }])
  } finally {
    restore()
  }
})

test('embed posts to /embeddings and preserves input order', async () => {
  // Server returns out-of-order data to verify index sorting.
  const { calls, restore } = withMockFetch(() =>
    json({
      model: 'test-embed',
      data: [
        { index: 1, embedding: [0.25, 0.125] },
        { index: 0, embedding: [0.5, 0.75] },
      ],
    }),
  )
  try {
    const res = await makeClient().embed(['a', 'b'])
    assert.strictEqual(res.length, 2)
    assert.strictEqual(res[0].dim, 2)
    assert.deepStrictEqual(Array.from(res[0].vec), [0.5, 0.75])
    assert.deepStrictEqual(Array.from(res[1].vec), [0.25, 0.125])
    assert.strictEqual(res[0].model, 'test-embed')
    const body = JSON.parse(calls[0].init.body)
    assert.deepStrictEqual(body.input, ['a', 'b'])
    assert.strictEqual(calls[0].url, 'https://api.example.com/v1/embeddings')
  } finally {
    restore()
  }
})

test('transcribe sends multipart with file + model and returns text', async () => {
  const { calls, restore } = withMockFetch(() => new Response('transcribed words'))
  try {
    const audio = Buffer.from([1, 2, 3, 4])
    const out = await makeClient().transcribe(audio, { language: 'en' })
    assert.strictEqual(out, 'transcribed words')
    assert.strictEqual(calls[0].url, 'https://api.example.com/v1/audio/transcriptions')
    const form = calls[0].init.body
    assert.ok(form instanceof FormData, 'body should be FormData')
    assert.strictEqual(form.get('model'), 'test-model')
    assert.strictEqual(form.get('language'), 'en')
    const file = form.get('file')
    assert.ok(file instanceof Blob)
    assert.strictEqual(file.size, 4)
  } finally {
    restore()
  }
})

test('transcribe falls back to parsing JSON text field', async () => {
  const { restore } = withMockFetch(() => json({ text: 'json transcript' }))
  try {
    const out = await makeClient().transcribe(Buffer.from([9]))
    assert.strictEqual(out, 'json transcript')
  } finally {
    restore()
  }
})

test('test() hits /models and reports ok', async () => {
  const { calls, restore } = withMockFetch(() => json({ data: [{ id: 'a' }, { id: 'b' }] }))
  try {
    const res = await makeClient().test()
    assert.strictEqual(res.ok, true)
    assert.match(res.detail, /2 model/)
    assert.strictEqual(calls[0].url, 'https://api.example.com/v1/models')
  } finally {
    restore()
  }
})

test('non-OK responses throw with status + server message', async () => {
  const { restore } = withMockFetch(() =>
    json({ error: { message: 'invalid api key' } }, 401),
  )
  try {
    await assert.rejects(
      () => makeClient().chat([{ role: 'user', content: 'x' }]),
      /401.*invalid api key/s,
    )
  } finally {
    restore()
  }
})

test('missing API key throws before any network call', async () => {
  const { calls, restore } = withMockFetch(() => json({}))
  try {
    await assert.rejects(
      () => makeClient(() => null).chat([{ role: 'user', content: 'x' }]),
      /no API key configured/,
    )
    assert.strictEqual(calls.length, 0)
  } finally {
    restore()
  }
})

test('chatStream parses SSE deltas and resolves full text', async () => {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Hello"}}]}\n\n'))
      controller.enqueue(encoder.encode(': keep-alive comment\n\n'))
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":" world"}}]}\n\n'))
      controller.enqueue(encoder.encode('data: [DONE]\n\n'))
      controller.close()
    },
  })
  const { calls, restore } = withMockFetch(() => new Response(stream))
  try {
    const deltas = []
    const full = await makeClient().chatStream([{ role: 'user', content: 'hi' }], {}, (d) =>
      deltas.push(d),
    )
    assert.strictEqual(full, 'Hello world')
    assert.deepStrictEqual(deltas, ['Hello', ' world'])
    assert.strictEqual(calls[0].url, 'https://api.example.com/v1/chat/completions')
    assert.strictEqual(calls[0].init.headers.Accept, 'text/event-stream')
    const body = JSON.parse(calls[0].init.body)
    assert.strictEqual(body.stream, true)
    assert.strictEqual(body.model, 'test-model')
  } finally {
    restore()
  }
})

test('chatStream buffers an SSE line split across chunk boundaries', async () => {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"ab'))
      controller.enqueue(encoder.encode('c"}}]}\n\ndata: [DONE]\n\n'))
      controller.close()
    },
  })
  const { restore } = withMockFetch(() => new Response(stream))
  try {
    const full = await makeClient().chatStream([{ role: 'user', content: 'x' }])
    assert.strictEqual(full, 'abc')
  } finally {
    restore()
  }
})
