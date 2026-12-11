import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createHostApi } from '../../lib/index.js'
import { profileScope } from '../../lib/storage-path.js'

export const repository = fs.realpathSync.native(fileURLToPath(new URL('../../', import.meta.url)))
const owners = new WeakMap()

export function workDirectory(name) {
  assert.match(name, /^recall-[a-z-]+$/u)
  const work = path.join(repository, 'work')
  const group = path.join(work, name)
  for (const folder of [work, group]) {
    try { fs.mkdirSync(folder, { mode: 0o700 }) } catch (fault) { if (fault.code !== 'EEXIST') throw fault }
    assert(fs.lstatSync(folder).isDirectory() && fs.realpathSync.native(folder) === folder)
  }
  return group
}

export function testProfile(t) {
  const configured = process.env.DSH_RECALL_TEST_CACHE_PARENT
  const parent = configured ? fs.realpathSync.native(configured) : workDirectory('recall-tests')
  const run = fs.mkdtempSync(path.join(parent, 'case-'))
  const home = path.join(run, 'home')
  const dir = path.join(home, 'profiles', 'web')
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const profile = { home, dir }
  const indexRoot = path.join(home, 'cache', 'dsh-recall-search', profileScope(profile).key)
  const disposals = []
  owners.set(t, disposals)
  t.after(async () => {
    for (const dispose of disposals) await dispose()
    assert.equal(fs.realpathSync.native(run), run)
    assert.equal(path.dirname(run), parent)
    fs.rmSync(run, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
  return { run, home, dir, profile, indexRoot, indexFile: path.join(indexRoot, 'index.sqlite') }
}

export function text(value) { return { type: 'text', text: value } }
export function attachment(name, type = 'file') { return { type, attachment: { name, id: 'opaque-test-id', path: 'hidden-attachment-path' } } }

export function human(seq, value, { time = 100 + seq, source = 'user', content = [text(value)], ...extra } = {}) {
  return { seq, time, type: 'user/message', surfaceOp: 'append', data: { id: `u-${seq}`, role: 'user', source: { kind: source }, content }, ...extra }
}

export function assistant(seq, value, { time = 100 + seq, interrupted = false, content = [text(value)], ...extra } = {}) {
  return { seq, time, type: 'assistant/message', surfaceOp: 'append',
    data: { message: { id: `a-${seq}`, role: 'assistant', source: { kind: 'agent' }, content }, interrupted, stream: [{ arguments: 'hidden-stream' }] }, ...extra }
}

export function title(seq, value, time = 100 + seq) {
  return { seq, time, type: 'session/title', data: { title: value, messageSeqs: [], source: 'manual' } }
}

export function structural(seq, type = 'turn/start', data = { text: 'hidden-structural' }) {
  return { seq, time: 100 + seq, type, data }
}

export function synthetic(profile) {
  const sources = new Map()
  const archived = new Set()
  const spaces = []
  const calls = { list: 0, stat: 0, observe: new Map(), released: 0, filter: 0 }
  const hooks = {}
  let version = 0
  const sessionQuery = {
    identity: Symbol('query'),
    async listSessions(signal) {
      calls.list += 1
      const override = await hooks.list?.(signal, calls.list)
      signal?.throwIfAborted()
      return override ?? [...sources.values()].map(({ header, live }) => ({ header, live, persisted: !live }))
    },
    async observeSession(id, { signal, projectionMode }) {
      assert.equal(projectionMode, 'none')
      assert(signal instanceof AbortSignal)
      calls.observe.set(id, (calls.observe.get(id) ?? 0) + 1)
      const row = sources.get(id)
      if (!row) throw Object.assign(new Error('private-source-path'), { code: 'SESSION_QUERY_SESSION_NOT_FOUND' })
      const events = structuredClone(row.events)
      const { header, live, revision } = row
      await hooks.observe?.(id, signal, row)
      return { header, events, source: live ? 'live' : 'prepared', revision: live ? undefined : revision,
        [Symbol.dispose]() { calls.released += 1 } }
    },
    async filterEvents() { calls.filter += 1; throw new Error('The projection includes tool payloads') },
  }
  const persistence = {
    identity: Symbol('persistence'),
    async hasStoredJsonl(id) {
      if (hooks.exists) return hooks.exists(id)
      return sources.has(id)
    },
    async stat(id, { signal }) {
      calls.stat += 1
      await hooks.stat?.(id, signal)
      signal?.throwIfAborted()
      return sources.get(id)
    },
  }
  const registry = { get archivedSessionIds() { return [...archived] }, list() { return spaces } }
  const services = new Map(Object.entries({ profileContext: profile, sessionQuery, sessionPersistence: persistence, workspaceRegistry: registry }))
  return {
    services, sources, archived, spaces, hooks, calls, get: key => services.get(key),
    add(id, events, { live = true, ...properties } = {}) {
      const header = { id, createdAt: 5, isSeeded: false, ...properties }
      sources.set(id, { header, events, live, revision: `r${++version}` })
      return id
    },
    update(id, events, live = sources.get(id).live) {
      const row = sources.get(id)
      sources.set(id, { ...row, events, live, revision: `r${++version}` })
    },
  }
}

export function owner(kind = 'owner') {
  const controller = new AbortController()
  return { peer: { principal: { kind }, signal: controller.signal }, controller }
}

export function deferred() {
  const { promise, resolve, reject } = Promise.withResolvers()
  return { promise, resolve, reject }
}

export function value(result) {
  assert.equal(result.ok, true, result.error?.code)
  return result.value
}

export function error(result, code) {
  assert.equal(result.ok, false)
  assert.equal(result.error.code, `recall/${code}`)
  assert.equal(result.error.message, result.error.code)
  return result.error
}

export async function eventually(read, predicate, message = 'Timed out waiting for expected state', timeout = 20_000) {
  const deadline = performance.now() + timeout
  do {
    const result = await read()
    if (predicate(result)) return result
    await delay(85)
  } while (performance.now() < deadline)
  assert.fail(message)
}

export function host(t, corpus, timing = {}) {
  const api = createHostApi(corpus, { reconcileMs: 60_000, coalesceMs: 30_000, ...timing })
  ownResource(t, () => api.lifecycle.dispose())
  return {
    ...api,
    // A new owner is convenient for focused tests. Pagination callers pass a shared Peer.
    ask: (endpoint, payload = {}, peer = owner().peer, signal) => api.request(endpoint, payload, signal, peer),
    async stats() { return value(await api.request('index/stats', {}, undefined, owner().peer)) },
    async settled(id) {
      await eventually(() => api.lifecycle.build, build => build && (!id || build.id === id) && build.finishedAt !== null)
      return value(await api.request('index/stats', {}, undefined, owner().peer))
    },
    async build(options) {
      const accepted = value(await api.request('index/build', options ?? {}, undefined, owner().peer))
      assert.equal(accepted.build.status, 'running')
      await eventually(() => api.lifecycle.build, build => build?.id === accepted.build.id && build.finishedAt !== null)
      return value(await api.request('index/stats', {}, undefined, owner().peer))
    },
  }
}

export function ownResource(t, dispose) {
  if (owners.has(t)) owners.get(t).push(dispose)
  else t.after(dispose)
}
