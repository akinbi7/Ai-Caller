// Seeds the REAL user library (<userData>/library.sqlite) with fixture CV +
// JD documents and runs gap analysis. Used to verify the live app UI without
// driving native file dialogs. Run via scripts\run-electron-task.ps1.
module.exports = async function seed() {
  const path = require('node:path')
  const fs = require('node:fs')
  const os = require('node:os')
  const { app } = require('electron')
  const PROJECT = process.env.PROBE_PROJECT
  if (!PROJECT) throw new Error('PROBE_PROJECT not set')

  const DIST = path.join(PROJECT, 'dist-electron', 'electron', 'library')
  const { LibraryDb } = require(path.join(DIST, 'db.js'))
  const { createEmbedder } = require(path.join(DIST, 'embedder.js'))
  const { ingestFile } = require(path.join(DIST, 'ingest.js'))
  const { analyzeGaps } = require(path.join(DIST, 'analyze.js'))

  // IMPORTANT: app.getPath('userData') here would resolve against the
  // throwaway task app's package name - use the REAL app's identity
  // (productName from the project package.json) instead.
  const pkg = JSON.parse(fs.readFileSync(path.join(PROJECT, 'package.json'), 'utf8'))
  const appName = pkg.productName || pkg.name
  const userData = path.join(app.getPath('appData'), appName)
  fs.mkdirSync(userData, { recursive: true })
  const dbFile = path.join(userData, 'library.sqlite')
  const libraryDir = path.join(userData, 'library')

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm4seed-'))
  const jdPath = path.join(tmp, 'acme-backend-jd.md')
  const cvPath = path.join(tmp, 'my-cv.md')
  fs.writeFileSync(
    jdPath,
    [
      '# Senior Backend Engineer - Acme Corp',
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

  const db = new LibraryDb(dbFile)
  const embedder = await createEmbedder(
    path.join(PROJECT, 'resources', 'models', 'embeddings', 'all-MiniLM-L6-v2'),
  )
  try {
    const jd = await ingestFile({ db, embedder, libraryDir, filePath: jdPath, kind: 'jd' })
    const cv = await ingestFile({ db, embedder, libraryDir, filePath: cvPath, kind: 'cv' })
    console.log('seeded jd:', JSON.stringify(jd))
    console.log('seeded cv:', JSON.stringify(cv))
    const gaps = await analyzeGaps({ db, embedder })
    console.log('gaps:', gaps ? JSON.stringify(gaps.summary) : 'NULL')
    db.close()
  } finally {
    embedder.dispose()
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  return 0
}