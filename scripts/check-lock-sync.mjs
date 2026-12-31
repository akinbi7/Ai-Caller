// Non-destructive check: does package-lock.json's root package match
// package.json's dependencies? (npm ci enforces this strictly.)
import { readFileSync } from 'node:fs'

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const root = lock.packages?.[''] ?? {}

console.log(`lockfileVersion: ${lock.lockfileVersion}`)
const fields = ['dependencies', 'devDependencies', 'optionalDependencies']
let issues = 0
for (const f of fields) {
  const inPkg = pkg[f] ?? {}
  const inLock = root[f] ?? {}
  for (const [name, range] of Object.entries(inPkg)) {
    if (!(name in inLock)) {
      console.log(`MISSING in lock: ${name}@${range}  (${f})`)
      issues++
    } else if (inLock[name] !== range) {
      console.log(`RANGE mismatch: ${name}: package.json="${range}" lock="${inLock[name]}"`)
      issues++
    }
  }
  for (const name of Object.keys(inLock)) {
    if (!(name in inPkg)) {
      console.log(`EXTRA in lock (not in package.json): ${name}  (${f})`)
      issues++
    }
  }
}
console.log(issues === 0 ? 'RESULT: lock is IN SYNC with package.json (top-level)' : `RESULT: ${issues} sync issue(s)`)