import * as fs from 'node:fs'
import * as path from 'node:path'

/**
 * Local text embedder: all-MiniLM-L6-v2 ONNX + BERT WordPiece tokenizer.
 *
 * Pure module (no Electron imports) so it runs under plain node for tests and
 * probes. Vectors are mean-pooled and L2-normalized, so cosine similarity is
 * a plain dot product. Deliberately dependency-light: no transformers.js, no
 * network at runtime - model + vocab are local files (scripts/fetch-embedder.ps1).
 *
 * Swapping models: point EMBEDDING_MODEL / the embeddingModel setting at
 * another <dir> containing {model.onnx, vocab.txt} (same BERT-style
 * contract: input_ids/attention_mask/token_type_ids -> last_hidden_state).
 *
 * NOTE: keep this file ASCII-only - raw control characters in the regexes
 * below would corrupt the source file.
 */

export interface Embedder {
  /** Stable identity used to namespace the embedding cache (local:<dir> | cloud:<provider>:<model>). */
  readonly id: string
  readonly dim: number
  readonly describe: string
  embed(texts: string[]): Promise<Float32Array[]>
  dispose(): void
}

/* eslint-disable @typescript-eslint/no-explicit-any */

const CLS = '[CLS]'
const SEP = '[SEP]'
const UNK = '[UNK]'
const PUNCT = '!"#$%&\'()*+,./:;<=>?@[\\]^_`{|}~'
// Hiragana/Katakana, CJK ext-A, CJK unified, Hangul syllables.
const CJK = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/
const MAX_SEQ = 512

function basicTokenize(text: string): string[] {
  const cleaned = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '') // strip combining marks (accents)
    .toLowerCase()
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
  const tokens: string[] = []
  let cur = ''
  const flush = () => {
    if (cur) tokens.push(cur)
    cur = ''
  }
  for (const ch of cleaned) {
    if (/\s/.test(ch)) {
      flush()
    } else if (PUNCT.includes(ch)) {
      flush()
      tokens.push(ch)
    } else if (CJK.test(ch)) {
      flush()
      tokens.push(ch)
    } else {
      cur += ch
    }
  }
  flush()
  return tokens
}

function wordPieceIds(word: string, vocab: Map<string, number>): number[] {
  const unk = vocab.get(UNK) ?? 100
  const truncated = word.length > 100 ? word.slice(0, 100) : word
  const out: number[] = []
  let start = 0
  while (start < truncated.length) {
    let end = truncated.length
    let found = false
    while (start < end) {
      let piece = truncated.slice(start, end)
      if (start > 0) piece = `##${piece}`
      const id = vocab.get(piece)
      if (id !== undefined) {
        out.push(id)
        found = true
        break
      }
      end--
    }
    if (!found) {
      out.push(unk)
      break
    }
    start = end
  }
  if (!out.length) out.push(unk)
  return out
}

export async function createEmbedder(modelDir: string): Promise<Embedder> {
  const onnxPath = path.join(modelDir, 'model.onnx')
  const vocabPath = path.join(modelDir, 'vocab.txt')
  if (!fs.existsSync(onnxPath)) throw new Error(`embedding model not found: ${onnxPath}`)
  if (!fs.existsSync(vocabPath)) throw new Error(`embedding vocab not found: ${vocabPath}`)

  const vocab = new Map<string, number>()
  const vocabLines = fs.readFileSync(vocabPath, 'utf8').split('\n')
  for (let i = 0; i < vocabLines.length; i++) {
    const tok = vocabLines[i]
    if (tok) vocab.set(tok, i) // BERT vocab.txt: 0-based line index = token id
  }
  const clsId = vocab.get(CLS) ?? 101
  const sepId = vocab.get(SEP) ?? 102

  const ort = (await import('onnxruntime-node')) as any
  const session = await ort.InferenceSession.create(onnxPath, {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
  })

  const name = path.basename(modelDir)
  let dim = 0

  function encode(text: string): { ids: bigint[]; seq: number } {
    const pieces = basicTokenize(text)
    const ids: number[] = [clsId]
    for (const p of pieces) {
      if (ids.length >= MAX_SEQ - 1) break
      ids.push(...wordPieceIds(p, vocab))
    }
    while (ids.length > MAX_SEQ - 1) ids.pop()
    ids.push(sepId)
    return { ids: ids.map((n) => BigInt(n)), seq: ids.length }
  }

  // Warm-up run: validates the ONNX contract and fixes the output dim.
  {
    const { ids, seq } = encode('warmup')
    const res = await session.run({
      input_ids: new ort.Tensor('int64', BigInt64Array.from(ids), [1, seq]),
      attention_mask: new ort.Tensor('int64', BigInt64Array.from(ids.map(() => 1n)), [1, seq]),
      token_type_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(() => 0n)), [1, seq]),
    })
    const hs = res.last_hidden_state
    dim = hs.dims[2]
  }

  return {
    id: `local:${name}`,
    dim,
    describe: `${name} (${dim}d, wordpiece)`,
    async embed(texts: string[]): Promise<Float32Array[]> {
      const out: Float32Array[] = []
      for (const text of texts) {
        const { ids, seq } = encode(text)
        const res = await session.run({
          input_ids: new ort.Tensor('int64', BigInt64Array.from(ids), [1, seq]),
          attention_mask: new ort.Tensor('int64', BigInt64Array.from(ids.map(() => 1n)), [1, seq]),
          token_type_ids: new ort.Tensor('int64', BigInt64Array.from(ids.map(() => 0n)), [1, seq]),
        })
        const hs = res.last_hidden_state as { data: ArrayLike<number>; dims: number[] }
        const d = hs.dims[2]
        const pooled = new Float64Array(d)
        for (let i = 0; i < seq; i++) {
          const base = i * d
          for (let k = 0; k < d; k++) pooled[k] += hs.data[base + k]
        }
        const vec = new Float32Array(d)
        let norm = 0
        for (let k = 0; k < d; k++) {
          const v = pooled[k] / seq
          vec[k] = v
          norm += v * v
        }
        norm = Math.sqrt(norm) || 1
        for (let k = 0; k < d; k++) vec[k] /= norm
        out.push(vec)
      }
      return out
    },
    dispose(): void {
      try {
        session.release?.()
      } catch {
        /* already released */
      }
    },
  }
}
