import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { nativePath, profileScope, StoragePaths } from '../lib/storage-path.js'
import { instanceAt, parsePort, readRun } from './dev-sync.mjs'

export function inspectIndex(instance) {
  const { home, dir } = readRun(instance.id, instance.port, { credential: false })
  const scope = profileScope({ home, dir })
  const file = path.join(home, 'cache', 'dsh-recall-search', scope.key, 'index.sqlite')
  if (!fs.existsSync(file)) throw new Error('no isolated index')
  const storage = new StoragePaths(scope)
  assert.equal(storage.database('index.sqlite', true), file)
  const db = new DatabaseSync(nativePath(file), { readOnly: true, allowExtension: false })
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA busy_timeout=100;')
    const version = db.prepare('PRAGMA user_version').get().user_version
    assert.equal(version, 1)
    const counts = Object.fromEntries(['sessions', 'documents', 'fields', 'chunks']
      .map(table => [table, db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n]))
    return { schemaVersion: version, bytes: storage.bytes(), ...counts }
  } finally { db.close() }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length > 3) throw new Error('invalid arguments')
    console.log(JSON.stringify(inspectIndex(instanceAt(parsePort(process.argv[2]), { credential: false }))))
  } catch {
    console.error('Could not verify the isolated index.')
    process.exitCode = 1
  }
}
