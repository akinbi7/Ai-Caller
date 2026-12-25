import test from 'node:test'
import assert from 'node:assert'
import { parseOsBuild, contentProtectionSupported, CONTENT_PROTECTION_MIN_BUILD } from '../src/shared/osinfo.ts'

test('parseOsBuild extracts the Windows build number', () => {
  assert.strictEqual(parseOsBuild('10.0.26200'), 26200)
  assert.strictEqual(parseOsBuild('10.0.19045'), 19045)
  assert.strictEqual(parseOsBuild('10.0.18363'), 18363)
  assert.strictEqual(parseOsBuild('garbage'), 0)
  assert.strictEqual(parseOsBuild(''), 0)
})

test('content protection threshold is build 19041 (Win10 2004+)', () => {
  assert.strictEqual(CONTENT_PROTECTION_MIN_BUILD, 19041)
  assert.strictEqual(contentProtectionSupported('10.0.19041'), true)
  assert.strictEqual(contentProtectionSupported('10.0.19042'), true)
  assert.strictEqual(contentProtectionSupported('10.0.18363'), false)
})