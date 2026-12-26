import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { databaseFault } from '../../lib/index-store.js'
import { IndexDisk } from '../../lib/index-worker.js'
import { indexSession } from '../../lib/indexer.js'
import { SessionSource } from '../../lib/session-source.js'
import { profileScope } from '../../lib/storage-path.js'
import { assistant, attachment, deferred, error, eventually, host, human, owner, structural, synthetic, testProfile, text, title, value, ownResource } from '../fixtures/corpus.mjs'

const activeQuery = 'index/query'

test('startup observes allowed events once and excludes injection, tool data, interrupted output and hidden sessions', async t => {
  const fixture = testProfile(t)
  const c = synthetic(fixture.profile)
  c.add('visible', [
    human(0, 'VisibleAlpha', { content: [text('VisibleAlpha'), attachment('photo.png', 'image')] }),
    assistant(1, '', { content: [text('VisibleBeta'), { type: 'reasoning', text: 'PRIVATE_REASONING' },
      { type: 'tool-call', name: 'PRIVATE_TOOL_NAME', arguments: 'PRIVATE_ARGUMENT' }, attachment('allowed.txt')] }),
    assistant(2, 'PRIVATE_INTERRUPTED', { interrupted: true }),
    human(3, 'PRIVATE_INJECTION', { source: 'context' }),
    structural(4, 'system/message', { content: [text('PRIVATE_SYSTEM')] }),
    structural(5, 'developer/message', { content: [text('PRIVATE_DEVELOPER')] }),
    title(6, 'IndependentLabel'),
  ])
  c.add('fork', [human(0, 'ParentHeaderAllowed')], { parentSession: 'visible', isSeeded: true })
  c.add('agent', [human(0, 'PRIVATE_SUBAGENT')], { origin: 'subagent' })
  c.add('archived', [human(0, 'PRIVATE_ARCHIVED')])
  c.archived.add('archived')
  const api = host(t, c, { coalesceMs: 65 })
  await api.lifecycle.start()
  const done = await api.settled()
  assert.equal(done.build.trigger, 'startup')
  assert.equal(done.coverage, 'complete')
  assert.equal(done.eligibleSessions, 2)
  assert.equal(done.sessions, 2)
  assert.equal(done.messages, 3)
  assert(done.bytes > 0)
  assert.equal(done.schemaVersion, 1)
  const db = new DatabaseSync(fixture.indexFile, { readOnly: true })
  try {
    const checkpoint = db.prepare('SELECT generation, checkpoint, coverage FROM sync_state').get()
    assert.match(checkpoint.generation, /^[\w-]{22}$/u)
    assert.equal(checkpoint.checkpoint, 2)
    assert.equal(checkpoint.coverage, 'complete')
  } finally { db.close() }
  assert(!done.storageLocation.includes(fixture.home))
  assert.equal(c.calls.filter, 0)
  assert.equal(c.calls.released, 2)
  assert.deepEqual([...c.calls.observe.entries()].sort(), [['fork', 1], ['visible', 1]])
  for (const query of ['VisibleAlpha', 'VisibleBeta', 'photo.png', 'allowed.txt', 'IndependentLabel', 'ParentHeaderAllowed']) {
    assert.equal(value(await api.ask(activeQuery, { query, mode: 'exact' })).items.length, 1, query)
  }
  assert.deepEqual(value(await api.ask(activeQuery, { query: 'PRIVATE_', mode: 'exact' })).items, [])
  assert.deepEqual(value(await api.ask(activeQuery, { query: 'hidden-stream', mode: 'exact' })).items, [])
})

test('rapid dirty events coalesce and reconcile same-seq changes, title renames, live state and cold revisions', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  c.add('live', [human(0, 'original'), title(1, 'OldTitle')])
  c.add('cold', [assistant(0, 'cold original')], { live: false })
  const api = host(t, c, { coalesceMs: 70 })
  await api.lifecycle.start()
  const first = await api.settled()
  assert.equal(first.build.status, 'succeeded')
  c.update('live', [human(0, 'replacement'), title(1, 'Renamed')])
  for (let n = 0; n < 20; n += 1) api.lifecycle.markDirty('live')
  const next = await eventually(() => api.lifecycle.build, b => b?.id !== first.build.id && b.finishedAt !== null)
  const second = await api.settled(next.id)
  assert.equal(second.build.trigger, 'auto')
  assert.equal(second.build.done, 1)
  assert.equal(c.calls.observe.get('live'), 2)
  assert.equal(c.calls.observe.get('cold'), 1)
  assert.deepEqual(value(await api.ask(activeQuery, { query: 'OldTitle', mode: 'exact' })).groups, [])
  const renamed = value(await api.ask(activeQuery, { query: 'Renamed', mode: 'exact' }))
  assert.equal(renamed.items[0].seq, null)
  assert.equal(renamed.groups[0].title, 'Renamed')

  c.update('cold', [assistant(0, 'cold replacement')])
  c.update('live', c.sources.get('live').events, false)
  api.lifecycle.reconcile()
  const third = await eventually(() => api.lifecycle.build, b => b?.id !== next.id && b.finishedAt !== null)
  assert.equal(third.status, 'succeeded')
  assert.equal(c.calls.observe.get('cold'), 2)
  assert.equal(value(await api.ask(activeQuery, { query: 'replacement', mode: 'exact' })).groups.every(g => !g.live), true)
  api.lifecycle.reconcile()
  await eventually(() => api.lifecycle.build, b => b?.id !== third.id && b.finishedAt !== null)
  assert.equal(c.calls.observe.get('cold'), 2, 'same service and cold revision skip text re-observation')
})

test('failed or malformed enumeration cannot purge durable rows and recovery tombstones only authoritative removals', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  c.add('retained', [human(0, 'kept')])
  c.add('removed', [human(0, 'will disappear')])
  const api = host(t, c)
  assert.equal((await api.build()).sessions, 2)
  c.hooks.list = () => { throw new Error('raw private path and SQL') }
  const failed = await api.build()
  assert.equal(failed.build.status, 'failed')
  assert.equal(failed.build.code, 'recall/source-unavailable')
  assert.equal(failed.eligibleSessions, null)
  assert.equal(failed.sessions, 0)
  assert.deepEqual((await api.lifecycle.call('catalog', null)).sort(), ['removed', 'retained'])
  const retained = c.sources.get('retained')
  c.hooks.list = () => [{ ...retained }, { ...retained }]
  assert.equal((await api.build()).build.code, 'recall/source-unavailable')
  assert.deepEqual((await api.lifecycle.call('catalog', null)).sort(), ['removed', 'retained'])
  c.hooks.list = undefined
  c.sources.delete('removed')
  c.hooks.observe = id => { if (id === 'retained') throw new Error('temporary private read failure') }
  const partial = await api.build()
  assert.equal(partial.build.status, 'failed')
  assert.equal(partial.coverage, 'partial')
  assert.deepEqual(await api.lifecycle.call('catalog', null), ['retained'])
  c.hooks.observe = undefined
  assert.equal((await api.build()).coverage, 'complete')
  assert.equal(value(await api.ask(activeQuery, { query: 'kept' })).items.length, 1)
})

test('Cordis-scoped proxies preserve stable source identity and cold revision changes fence candidates, facets and snapshots', async t => {
  const c = synthetic(testProfile(t).profile)
  c.add('live', [human(0, 'scope-signature baseline')])
  c.add('cold', [human(0, 'scope-signature original')], { live: false })
  delete c.services.get('sessionQuery').identity
  const get = c.get
  c.get = key => {
    const service = get(key)
    return key === 'sessionQuery' || key === 'workspaceRegistry' ? new Proxy(service, {
      get(target, property, receiver) {
        return property === Symbol.for('cordis.original') ? target : Reflect.get(target, property, receiver)
      },
    }) : service
  }
  const api = host(t, c)
  assert.equal((await api.build()).coverage, 'complete')
  const who = owner().peer
  const q = { query: 'scope-signature', mode: 'exact', limit: 1 }
  const before = value(await api.ask(activeQuery, q, who))
  assert.equal(before.hasMore, true)
  const beforeCount = c.calls.observe.get('cold')
  c.update('cold', [human(0, 'unseen revision'), human(1, 'extra body')], false)
  const old = value(await api.ask(activeQuery, { query: 'scope-signature', mode: 'exact' }))
  assert.deepEqual(old.items.map(item => item.sessionId), ['live'])
  assert.equal(old.coverage, 'partial')
  const fresh = value(await api.ask(activeQuery, { query: 'unseen revision', mode: 'exact' }))
  assert.equal(fresh.coverage, 'partial')
  assert.equal(fresh.items.length, 0)
  const stats = await api.stats()
  assert.equal(stats.messages, 1)
  assert.equal(stats.coverage, 'partial')
  const facets = value(await api.ask('index/facets'))
  assert.deepEqual(facets.roles, [{ role: 'user', messages: 1 }, { role: 'assistant', messages: 0 }])
  assert.equal(facets.coverage, 'partial')
  error(await api.ask(activeQuery, { ...q, searchId: before.searchId, offset: 1 }, who), 'stale-result')
  assert.equal(c.calls.observe.get('cold'), beforeCount)
  assert.equal((await api.build()).messages, 3)
  assert.equal(value(await api.ask(activeQuery, { query: 'unseen revision', mode: 'exact' })).items[0].sessionId, 'cold')
})

test('unmounted persistence or unreadable stored headers hide derived text without publishing a lossy rebuild', async t => {
  const c = synthetic(testProfile(t).profile)
  c.add('stable', [human(0, 'stable session')])
  c.add('cold', [human(0, 'undisclosed prior projection')], { live: false })
  const api = host(t, c)
  assert.equal((await api.build()).messages, 2)
  const persistence = c.services.get('sessionPersistence')
  const live = c.sources.get('stable')
  c.hooks.list = () => [{ header: live.header, live: true }]
  c.services.delete('sessionPersistence')
  const limited = await api.build()
  assert.equal(limited.build.status, 'partial')
  assert.equal(limited.coverage, 'partial')
  assert.equal(limited.eligibleSessions, null)
  assert.deepEqual((await api.lifecycle.call('catalog', null)).sort(), ['cold', 'stable'])
  c.services.set('sessionPersistence', persistence)
  const refused = await api.build({ full: true })
  assert.equal(refused.build.code, 'recall/source-unavailable')
  assert.deepEqual((await api.lifecycle.call('catalog', null)).sort(), ['cold', 'stable'])
  assert.deepEqual(value(await api.ask(activeQuery, { query: 'undisclosed', mode: 'exact' })).items, [])
  c.sources.delete('cold')
  assert.equal((await api.build()).coverage, 'complete')
  assert.deepEqual(await api.lifecycle.call('catalog', null), ['stable'])
})

test('failed atomic shadow rename reopens the same active file and preserves its query view', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  const key = 'scope'
  c.add(key, [human(0, 'expected-old')])
  const source = new SessionSource(c)
  const signal = new AbortController().signal
  const observe = async () => indexSession(source, (await source.scope(signal)).records.get(key), signal)
  const epoch = new Int32Array(new SharedArrayBuffer(8))
  const disk = new IndexDisk(profileScope(f.profile), epoch)
  try {
    assert.equal(disk.initialize().opened, true)
    disk.sync({ epoch: 0, full: false, batch: [await observe()], removed: [] })
    c.update(key, [human(0, 'shadow-content')])
    disk.prepare({ epoch: 0, full: true })
    disk.sync({ epoch: 0, full: true, batch: [await observe()], removed: [] })
    const replace = disk.storage.replace.bind(disk.storage)
    disk.storage.replace = (from, to, guard) => {
      if (from === 'shadow.sqlite' && to === 'index.sqlite') {
        guard()
        throw Object.assign(new Error('synthetic rename failure'), { code: 'EACCES' })
      }
      return replace(from, to, guard)
    }
    const rejected = disk.publish({ epoch: 0, full: true, reconcile: true, time: 1,
      generation: 'g'.repeat(22), checkpoint: 1, coverage: 'complete' })
    assert.equal(rejected.failedPublish, 'index-unavailable')
    assert.equal(rejected.opened, true)
    assert.equal(rejected.reason, null)
    const store = disk.store(false)
    assert.equal(store.candidates([key], { query: 'expected-old', mode: 'exact' }, Date.now() + 1000).candidates.length, 1)
    assert.equal(store.candidates([key], { query: 'shadow-content', mode: 'exact' }, Date.now() + 1000).candidates.length, 0)
    assert.equal(fs.existsSync(f.indexFile), true)
  } finally { disk.close() }
})

test('cancel during the last authoritative batch keeps the active database and prevents a full shadow publish', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  c.add('stable', [human(0, 'stabletoken')])
  const api = host(t, c)
  await api.build()
  c.add('late', [human(0, 'latetoken')])
  const reading = deferred()
  const release = deferred()
  c.hooks.observe = async (id, signal) => {
    if (id === 'late') {
      reading.resolve(signal)
      await release.promise
    }
  }
  const accepted = value(await api.ask('index/build', { full: true }))
  const signal = await reading.promise
  try {
    const busy = error(await api.ask('index/build'), 'index-busy')
    assert.equal(busy.details.buildId, accepted.build.id)
    error(await api.ask('index/cancel', { buildId: 'q'.repeat(22) }), 'stale-build')
    const cancel = value(await api.ask('index/cancel', { buildId: accepted.build.id }))
    assert.equal(cancel.cancelRequested, true)
    assert.equal(cancel.paused, false)
    assert(signal.aborted)
  } finally { release.resolve() }
  const done = await api.settled(accepted.build.id)
  assert.equal(done.build.status, 'cancelled')
  assert.equal(done.build.code, 'recall/cancelled')
  assert.equal(done.sessions, 1)
  assert.deepEqual(value(await api.ask(activeQuery, { query: 'latetoken', mode: 'exact' })).items, [])
  assert.equal(value(await api.ask(activeQuery, { query: 'stabletoken', mode: 'exact' })).items.length, 1)
  assert(!fs.existsSync(path.join(f.indexRoot, 'shadow.sqlite')))
})

test('clear fences the last incremental read, drains it, checkpoints an empty replacement and survives restart paused', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  c.add('initial', [human(0, 'data retained by source')])
  const api = host(t, c)
  await api.build()
  const sentinel = path.join(f.indexRoot, 'unrelated.txt')
  fs.writeFileSync(sentinel, 'keep this file')
  c.add('late', [human(0, 'would be a late write')])
  const reading = deferred()
  const release = deferred()
  c.hooks.observe = async (id, signal) => {
    if (id === 'late') {
      reading.resolve(signal)
      await release.promise
    }
  }
  const accepted = value(await api.ask('index/build'))
  const signal = await reading.promise
  const clear = api.ask('index/clear')
  try {
    await eventually(() => {
      const file = path.join(f.indexRoot, 'state.json')
      return fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).clearIntent
    }, Boolean)
    assert(signal.aborted)
    error(await api.ask('index/build'), 'index-busy')
    error(await api.ask(activeQuery, { query: 'data retained' }), 'index-unavailable')
  } finally { release.resolve() }
  assert.equal(value(await clear).cleared, true)
  assert.equal((await api.settled(accepted.build.id)).build.status, 'cancelled')
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.indexRoot, 'state.json'), 'utf8')),
    { clearIntent: false, paused: true, recoveryAttempted: false })
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'keep this file')
  await api.lifecycle.dispose()
  for (const suffix of ['-wal', '-shm']) assert(!fs.existsSync(f.indexFile + suffix))
  const db = new DatabaseSync(f.indexFile, { readOnly: true })
  try { assert.equal(db.prepare('SELECT count(*) AS n FROM documents').get().n, 0) } finally { db.close() }
  const resumed = host(t, c, { coalesceMs: 40 })
  const paused = await resumed.stats()
  assert.equal(paused.state, 'paused')
  assert.equal(paused.sessions, 0)
  await delay(140)
  assert.equal((await resumed.stats()).build, null)
  const refreshed = await resumed.build()
  assert.equal(refreshed.paused, false)
  assert.equal(refreshed.sessions, 2)
})

test('a busy WAL fails closed and the durable clear intent resumes when the lock is released and the plugin restarts', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  c.add('initial', [human(0, 'busywal')])
  const api = host(t, c)
  await api.build()
  const reader = new DatabaseSync(f.indexFile, { readOnly: true })
  try {
    reader.exec('BEGIN')
    assert.equal(reader.prepare('SELECT count(*) AS n FROM documents').get().n, 1)
    error(await api.ask('index/clear'), 'clear-failed')
    const during = await api.stats()
    assert.equal(during.sessions, 0)
    assert.equal(during.paused, true)
    assert.equal(JSON.parse(fs.readFileSync(path.join(f.indexRoot, 'state.json'), 'utf8')).clearIntent, true)
  } finally { reader.close() }
  await api.lifecycle.dispose()
  const next = host(t, c, { coalesceMs: 20 })
  const paused = await next.stats()
  assert.equal(paused.state, 'paused')
  assert.equal(paused.build, null)
  assert.equal(paused.sessions, 0)
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.indexRoot, 'state.json'), 'utf8')).clearIntent, false)
})

test('startup resumes restrictive clear state fsynced just before the state rename', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  c.add('source', [human(0, 'durably indexed')])
  const first = host(t, c)
  assert.equal((await first.build()).messages, 1)
  await first.lifecycle.dispose()
  fs.writeFileSync(path.join(f.indexRoot, 'state.tmp'),
    JSON.stringify({ paused: true, clearIntent: true, recoveryAttempted: false }), { flag: 'wx', mode: 0o600 })
  const second = host(t, c, { coalesceMs: 60 })
  assert.equal((await second.stats()).state, 'paused')
  assert.deepEqual(await second.lifecycle.call('catalog', null), [])
  assert(!fs.existsSync(path.join(f.indexRoot, 'state.tmp')))
  assert.equal((await second.stats()).messages, 0)
})

test('a damaged index degrades, is safely rebuilt once, and unload releases the profile lock', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  c.add('rebuild', [human(0, 'recoveredtoken')])
  const api = host(t, c)
  await api.build()
  const lockProbe = host(t, c)
  assert.equal((await lockProbe.stats()).reason, 'recall/index-unavailable')
  await lockProbe.lifecycle.dispose()
  await api.lifecycle.dispose()
  fs.writeFileSync(f.indexFile, Buffer.alloc(8192, 77))
  const reading = deferred()
  const release = deferred()
  c.hooks.observe = async () => { reading.resolve(); await release.promise }
  const recovery = host(t, c, { coalesceMs: 45 })
  try {
    const degraded = await recovery.stats()
    assert.equal(degraded.state, 'degraded')
    assert.equal(degraded.reason, 'recall/index-degraded')
    await reading.promise
    const requesting = await recovery.stats()
    assert.equal(requesting.build.mode, 'full')
    assert.equal(requesting.sessions, 0)
  } finally { release.resolve() }
  const ready = await recovery.settled()
  assert.equal(ready.state, 'ready')
  assert.equal(ready.build.status, 'succeeded')
  assert.equal(value(await recovery.ask(activeQuery, { query: 'recoveredtoken' })).items.length, 1)
  await recovery.lifecycle.dispose()
  const reopened = host(t, c)
  assert.equal((await reopened.stats()).reason, null)
  assert.equal(databaseFault({ errcode: 0x10b }).corrupt, true)
  assert.equal(databaseFault({ errcode: 5 }).corrupt, false)
  assert.equal(databaseFault({ errcode: 13 }).corrupt, false)
})

test('failed automatic corruption recovery stays degraded across restarts until an explicit rebuild', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  c.add('source', [human(0, 'existing source')])
  const first = host(t, c)
  await first.build()
  await first.lifecycle.dispose()
  fs.writeFileSync(f.indexFile, 'invalid sqlite file')
  c.hooks.observe = () => { throw new Error('offline source') }
  const broken = host(t, c, { coalesceMs: 45 })
  await broken.lifecycle.start()
  const failed = await broken.settled()
  assert.equal(failed.build.status, 'failed')
  assert.equal(failed.state, 'degraded')
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.indexRoot, 'state.json'), 'utf8')).recoveryAttempted, true)
  await broken.lifecycle.dispose()
  c.hooks.observe = undefined
  const retry = host(t, c, { coalesceMs: 45 })
  await retry.stats()
  await delay(180)
  assert.equal((await retry.stats()).build, null)
  assert.equal((await retry.build({ full: true })).build.status, 'succeeded')
})

test('long profile paths support private directory creation, SQLite locking and indexed reads', async t => {
  const { run } = testProfile(t)
  const home = path.join(run, 'workspace-'.repeat(10), 'nested-'.repeat(12))
  const dir = path.join(home, 'profiles', 'web')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const c = synthetic({ home, dir })
  c.add('deep', [human(0, 'long path sample')])
  const api = host(t, c)
  assert.equal((await api.stats()).reason, null)
  assert.equal((await api.build()).messages, 1)
  const result = value(await api.ask(activeQuery, { query: 'sample' }))
  assert.deepEqual(result.items.map(hit => hit.sessionId), ['deep'])
})

test('profile paths reject traversal, junction or symlink redirection and hard-linked artifacts', async t => {
  const f = testProfile(t)
  assert.throws(() => profileScope({ home: f.home, dir: path.join(f.home, 'profiles', '..', '..', 'unexpected') }),
    { kind: 'storage-unsafe' })
  const c = synthetic(f.profile)
  const target = path.join(f.run, 'escape')
  fs.mkdirSync(target)
  fs.writeFileSync(path.join(target, 'sentinel'), 'untouched')
  const dirlink = path.join(f.home, 'cache')
  fs.symlinkSync(target, dirlink, process.platform === 'win32' ? 'junction' : 'dir')
  const unsafe = host(t, c)
  assert.equal((await unsafe.stats()).reason, 'recall/storage-unsafe')
  error(await unsafe.ask('index/build'), 'storage-unsafe')
  await unsafe.lifecycle.dispose()
  fs.unlinkSync(dirlink)
  const api = host(t, c)
  await api.build()
  await api.lifecycle.dispose()
  const hardlink = path.join(target, 'inode-copy')
  fs.linkSync(f.indexFile, hardlink)
  const refused = host(t, c)
  assert.equal((await refused.stats()).reason, 'recall/storage-unsafe')
  assert.equal(fs.readFileSync(path.join(target, 'sentinel'), 'utf8'), 'untouched')
})

test('a private configured cache remains usable when the profile path grants another principal deletion', async t => {
  const f = testProfile(t)
  if (process.platform === 'win32') {
    const icacls = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'icacls.exe')
    execFileSync(icacls, [f.home, '/grant', '*S-1-15-2-1:(DC,DE)'], { windowsHide: true, stdio: 'pipe' })
  } else {
    fs.chmodSync(f.home, 0o770)
  }
  const c = synthetic(f.profile)
  c.add('test-session', [human(0, 'private searchable text')])
  const defaults = host(t, c)
  assert.equal((await defaults.stats()).reason, 'recall/storage-unsafe')
  await defaults.lifecycle.dispose()

  const deniedCache = path.join(f.home, 'denied-cache')
  const rejected = host(t, c, { cacheDirectory: deniedCache })
  assert.equal((await rejected.stats()).reason, 'recall/storage-unsafe')
  assert.equal(fs.existsSync(deniedCache), false)
  await rejected.lifecycle.dispose()

  const cacheParent = process.env.DSH_RECALL_TEST_CACHE_PARENT ?? f.run
  const cacheDirectory = path.resolve(cacheParent, 'recall-cache-' + path.basename(f.run))
  assert.equal(fs.existsSync(cacheDirectory), false)
  const fresh = host(t, c, { cacheDirectory })
  const configured = host(t, c, { cacheDirectory })
  ownResource(t, () => {
    if (!fs.existsSync(cacheDirectory)) return
    assert.equal(fs.realpathSync.native(cacheDirectory), cacheDirectory)
    fs.rmSync(cacheDirectory, { recursive: true, maxRetries: 5, retryDelay: 100 })
  })
  assert.equal((await fresh.stats()).state, 'paused')
  await fresh.lifecycle.dispose()

  assert.equal((await configured.stats()).state, 'paused')
  const built = await configured.build()
  assert.equal(built.build.status, 'succeeded')
  assert.match(built.storageLocation, /^<cacheDirectory>\//u)
  const index = path.join(cacheDirectory, 'dsh-recall-search', profileScope(f.profile).key, 'index.sqlite')
  assert.equal(fs.statSync(index).isFile(), true)
  assert.deepEqual(value(await configured.ask(activeQuery, { mode: 'exact', query: 'searchable' }))
    .groups.map(group => group.sessionId), ['test-session'])
})

test('profile scope isolates separate indexes and their search generations', async t => {
  const f = testProfile(t)
  const secondProfile = { home: f.home, dir: path.join(f.home, 'profiles', 'isolated-two') }
  fs.mkdirSync(secondProfile.dir, { mode: 0o700 })
  assert.notEqual(profileScope(f.profile).key, profileScope(secondProfile).key)
  const first = synthetic(f.profile)
  first.add('same-id', [human(0, 'profile-One')])
  const second = synthetic(secondProfile)
  second.add('same-id', [human(0, 'profile-Two')])
  const a = host(t, first)
  const b = host(t, second)
  await Promise.all([a.build(), b.build()])
  const who = owner().peer
  const q = { query: 'profile-One', mode: 'exact' }
  const aPage = value(await a.ask(activeQuery, q, who))
  assert.equal(aPage.items.length, 1)
  assert.deepEqual(value(await b.ask(activeQuery, q, who)).items, [])
  error(await b.ask(activeQuery, { ...q, searchId: aPage.searchId }, who), 'stale-result')
  const meta = value(await b.ask('index/preview', { sessionId: 'same-id', seq: 0 }))
  assert.equal(meta.message.text, 'profile-Two')
})
