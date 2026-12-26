// M4 library integration probe (runs INSIDE Electron - better-sqlite3 needs
// the Electron ABI; see scripts/run-probe-library.ps1). Ingests fixture docs
// into a temp library, verifies the embedding hash cache, search ranking, and
// gap-analysis structure + persistence. Exports an async function returning an
// exit code; printed markers: CACHE_OK/FAIL, SEARCH_OK/FAIL, GAPS_OK/FAIL.
module.exports = async function run() {
  const path = require('node:path')
  const fs = require('node:fs')
  const os = require('node:os')
  const PROJECT = process.env.PROBE_PROJECT
  if (!PROJECT) throw new Error('PROBE_PROJECT not set')

  const DIST = path.join(PROJECT, 'dist-electron', 'electron', 'library')
  const { LibraryDb } = require(path.join(DIST, 'db.js'))
  const { createEmbedder } = require(path.join(DIST, 'embedder.js'))
  const { ingestFile } = require(path.join(DIST, 'ingest.js'))
  const { analyzeGaps } = require(path.join(DIST, 'analyze.js'))
  const { topK } = require(path.join(DIST, 'search.js'))

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm4probe-'))
  const jdPath = path.join(tmp, 'jd.md')
  const cvPath = path.join(tmp, 'cv.md')
  fs.writeFileSync(
    jdPath,
    [
      '# Senior Backend Engineer',
      '',
      '## Requirements',
      '- 5+ years of professional backend experience with Go or Python',
      '- Deep knowledge of Kubernetes and Helm charts',
      '- Experience with ClickHouse or similar real-time analytics stores',
      '- Strong system design skills for high-traffic services',
      '',
      '## Nice to have',
      '- Frontend experience with React',
      '',
    ].join('\n'),
  )
  fs.writeFileSync(
    cvPath,
    [
      '# My CV',
      '',
      '## Experience',
      '- Led a payments API migration in Go for 8 years, scaling services tenfold',
      '- Built Docker-based CI pipelines; run a homelab k3s cluster, CKA in progress',
      '- Built reporting dashboards with PostgreSQL and Grafana',
      '',
    ].join('\n'),
  )

  const dbFile = path.join(tmp, 'library.sqlite')
  const db = new LibraryDb(dbFile)
  const embedder = await createEmbedder(
    path.join(PROJECT, 'resources', 'models', 'embeddings', 'all-MiniLM-L6-v2'),
  )
  console.log('embedder:', embedder.describe)

  const libraryDir = path.join(tmp, 'library')
  const jd = await ingestFile({ db, embedder, libraryDir, filePath: jdPath, kind: 'jd' })
  const cv = await ingestFile({ db, embedder, libraryDir, filePath: cvPath, kind: 'cv' })
  console.log('ingest jd:', JSON.stringify(jd))
  console.log('ingest cv:', JSON.stringify(cv))

  // Re-ingest the CV: every chunk hash should be reused (cache).
  const cv2 = await ingestFile({
    db, embedder, libraryDir, filePath: cvPath, kind: 'cv', replaceDocId: cv.docId,
  })
  const cacheOk = cv2.reused === cv2.chunks && cv2.embedded === 0
  console.log('re-ingest cv:', JSON.stringify(cv2), cacheOk ? 'CACHE_OK' : 'CACHE_FAIL')

  // Search: a Kubernetes question should rank the k3s/CKA CV chunk first.
  const q = await embedder.embed(['How much Kubernetes experience do you have?'])
  const cands = db
    .chunkVecs()
    .filter((c) => c.doc_id !== jd.docId)
    .map((c) => ({ docId: c.doc_id, kind: c.kind, title: c.title, section: c.section, text: c.text, vec: c.vec }))
  const hits = topK(q[0], cands, 3)
  hits.forEach((h, i) => console.log(`hit[${i}] score=${h.score.toFixed(3)} kind=${h.kind} text="${h.text.slice(0, 70)}"`))
  const searchOk = hits.length > 0 && /kubernetes|k3s|cka|docker|ci/i.test(hits[0].text)

  // Gaps: structure + persistence + one soft quality check.
  const gaps = await analyzeGaps({ db, embedder })
  let gapsOk = false
  if (gaps) {
    console.log('gaps summary:', JSON.stringify(gaps.summary))
    gaps.rows.forEach((r, i) => {
      const score = gaps.scores[i] != null ? gaps.scores[i].toFixed(3) : '  ?  '
      console.log(`  [${r.status} ${score}] ${r.requirement.slice(0, 55)} -> ${(r.bridge || '').slice(0, 55)}`)
    })
    const persisted = db.latestGaps(gaps.jdId)
    const counts = { matched: 0, partial: 0, missing: 0 }
    for (const r of gaps.rows) counts[r.status]++
    const goRow = gaps.rows.find((r) => /go or python|backend experience/i.test(r.requirement))
    gapsOk =
      gaps.rows.length >= 4 &&
      gaps.summary.total === gaps.rows.length &&
      gaps.summary.matched + gaps.summary.partial + gaps.summary.missing === gaps.rows.length &&
      persisted.length === gaps.rows.length &&
      !!goRow && goRow.status !== 'missing'
  }
  console.log(searchOk ? 'SEARCH_OK' : 'SEARCH_FAIL')
  console.log(gapsOk ? 'GAPS_OK' : 'GAPS_FAIL')

  db.close()
  embedder.dispose()
  fs.rmSync(tmp, { recursive: true, force: true })
  return cacheOk && searchOk && gapsOk ? 0 : 1
}