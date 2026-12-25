import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const sha = text => createHash('sha256').update(text).digest('hex')

test('plugin metadata and notices ship the frozen MITNC-1.0 license', () => {
  const pkg = JSON.parse(read('package.json'))
  const lock = JSON.parse(read('package-lock.json'))
  assert.equal(pkg.license, 'SEE LICENSE IN LICENSE')
  assert.equal(lock.packages[''].license, pkg.license)
  const license = read('LICENSE')
  assert.match(license, /^MIT \+ NO CLAUDE License \(MITNC-1\.0\)\nSPDX-License-Identifier: LicenseRef-MITNC-1\.0/)
  assert.equal(sha(license), '01033da82cedc8f3f904c27f5c06a89b4830873476be77af30689a90231c667b')
  const manifest = JSON.parse(read('MANIFEST-v5.json'))
  for (const file of ['LICENSE', 'THIRD-PARTY-NOTICES.md']) {
    assert.ok(pkg.files.includes(file))
    assert.equal(manifest.files.find(entry => entry.path === file)?.sha256, sha(read(file)))
  }
  const original = read('THIRD-PARTY-NOTICES.md').split('## Earlier MIT-licensed code')[1]
  assert.equal(sha(original.slice(original.indexOf('MIT License\n'), original.lastIndexOf('\x60\x60\x60'))), 'd17aa79369437b4adce97129cb9796cd0dcd9ae92dde3e55950f7e927caf15c2')
})
