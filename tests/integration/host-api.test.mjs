import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { API_PREFIX } from '../../lib/contract.js'
import { assistant, attachment, deferred, error, eventually, host, human, owner, ownResource, structural, synthetic, testProfile, text, title, value } from '../fixtures/corpus.mjs'
import { fixtureServer, post, rpc } from '../fixtures/wire.mjs'

const previewEndpoint = 'index/preview'
const resolveEndpoint = 'quote/resolve'

test('owner Peer is required before calling source and expiry or cancellation aborts in-flight work', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  c.add('source', [human(0, 'unreturned content')])
  const api = host(t, c)
  const input = { sessionId: 'source', seq: 0 }
  error(await api.request(previewEndpoint, input), 'unauthenticated')
  error(await api.ask(previewEndpoint, input, owner('remote').peer), 'forbidden')
  const gone = owner()
  gone.controller.abort(new Error('hidden peer reason'))
  error(await api.ask(previewEndpoint, input, gone.peer), 'unauthenticated')
  assert.equal(c.calls.list, 0)
  for (const origin of ['peer', 'transport']) {
    const admitted = owner()
    const transport = new AbortController()
    const observed = deferred()
    c.hooks.observe = (_id, signal) => {
      observed.resolve(signal)
      return new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))
    }
    const request = api.ask(previewEndpoint, input, admitted.peer, transport.signal)
    const operation = await observed.promise
    const controller = origin === 'peer' ? admitted.controller : transport
    controller.abort(new Error('hidden disconnect reason'))
    error(await request, origin === 'peer' ? 'unauthenticated' : 'cancelled')
    assert(operation.aborted)
  }
  await eventually(() => c.calls.released, count => count === 2)
})

test('live preview uses a single fresh cut, includes allowed neighbors and hashes full normalized content', async t => {
  const c = synthetic(testProfile(t).profile)
  const first = [
    human(0, 'before'),
    structural(1),
    human(2, 'hidden', { source: 'injection' }),
    assistant(3, 'stale-index-body'),
    assistant(4, 'interrupted', { interrupted: true }),
    human(5, 'after A'),
    human(6, 'after B'),
    title(7, 'Title A'),
  ]
  c.add('visible', first, { live: false })
  c.spaces.push({ id: 'w', path: '/project', title: 'Project', sessionIds: ['visible'] })
  const api = host(t, c)
  await api.build()
  const names = Array.from({ length: 33 }, (_, i) => `file-${i}.txt`)
  const changed = [
    ...first.slice(0, 3),
    assistant(3, '', { content: [text(' 😀\r\nline\r'), text('tail '),
      { type: 'tool-call', name: 'hidden-tool', arguments: 'hidden-args' }, ...names.map(name => attachment(name))] }),
    ...first.slice(4, 7), title(7, 'Title B'),
  ]
  c.update('visible', changed)
  const beforeCalls = c.calls.observe.get('visible')
  const reply = value(await api.ask(previewEndpoint, { sessionId: 'visible', seq: 3 }))
  assert.equal(c.calls.observe.get('visible'), beforeCalls + 1)
  assert.equal(reply.liveVerified, true)
  assert.equal(reply.source.live, false)
  assert.equal(reply.source.title, 'Title B')
  assert.equal(reply.source.workspaceId, 'w')
  assert.deepEqual(reply.before.map(m => m.seq), [0])
  assert.deepEqual(reply.after.map(m => m.seq), [5, 6])
  assert.deepEqual(reply.contextCapped, { before: false, after: false })
  const full = ' 😀\nline\n\ntail '
  assert.equal(reply.message.text, full)
  assert.equal(reply.message.totalUtf16, full.length)
  assert.equal(reply.message.attachmentsCapped, true)
  assert.deepEqual(reply.message.attachments, names.slice(0, 32))
  const expected = 'sha256:' + createHash('sha256')
    .update(JSON.stringify(['visible', 3, 'a-3', 'assistant/message', 103, 'current', full, names])).digest('hex')
  assert.equal(reply.hash, expected)
  assert.equal(reply.hash, reply.message.hash)
  assert.equal(reply.surface, reply.message.surface)
  const tail = value(await api.ask(previewEndpoint, { sessionId: 'visible', seq: 3, textOffset: 3, after: 0 }))
  assert.equal(tail.message.text, full.slice(3))
  assert.equal(tail.message.start, 3)
  assert.equal(tail.hash, expected)
  assert.deepEqual(tail.after, [])
  error(await api.ask(previewEndpoint, { sessionId: 'visible', seq: 3, textOffset: 2 }), 'bad-range')
  error(await api.ask(previewEndpoint, { sessionId: 'visible', seq: 4 }), 'source-gone')
  const name = value(await api.ask(previewEndpoint, { sessionId: 'visible', seq: null }))
  assert.equal(name.source.title, 'Title B')
  assert.equal(name.message, null)
  assert.equal(name.hash, null)
  assert.equal(name.surface, null)
  assert.deepEqual(name.before, [])
})

test('preview preserves surface and bounded text segments and reports truncated raw context windows', async t => {
  const c = synthetic(testProfile(t).profile)
  const body = '😀'.repeat(16_390)
  const events = Array.from({ length: 107 }, (_, seq) => structural(seq))
  events[0] = human(0, 'too far behind')
  events[54] = human(54, body)
  events[55] = assistant(55, 'z'.repeat(2000), { surfaceOp: { op: 'replace', startSeq: 54, endSeq: 54 } })
  events[106] = human(106, 'too far ahead')
  c.add('source', events)
  const api = host(t, c)
  const preview = value(await api.ask(previewEndpoint, { sessionId: 'source', seq: 54 }))
  assert.equal(preview.surface, 'shadowed')
  assert.deepEqual(preview.contextCapped, { before: true, after: true })
  assert.equal(preview.after[0].surface, 'current')
  assert.equal(preview.after[0].text.length, 1024)
  assert.equal(preview.after[0].totalUtf16, 2000)
  assert.equal([...preview.message.text].length, 16_384)
  assert.equal(Buffer.byteLength(preview.message.text), 65_536)
  const last = value(await api.ask(previewEndpoint, { sessionId: 'source', seq: 54, textOffset: preview.message.end }))
  assert.equal([...last.message.text].length, 6)
  assert.equal(last.message.end, body.length)
  assert.equal(last.hash, preview.hash)
})

test('an unbuilt or already dirty live source cannot return a quote after its observation ages', async t => {
  const c = synthetic(testProfile(t).profile)
  const original = human(0, 'remember this')
  c.add('source', [original])
  const api = host(t, c)
  const input = { sessionId: 'source', seq: 0 }
  const before = value(await api.ask(previewEndpoint, input))
  api.lifecycle.markDirty('source')
  c.hooks.observe = () => {
    c.update('source', [original, assistant(1, 'new visible surface', {
      surfaceOp: { op: 'replace', startSeq: 0, endSeq: 0 },
    })])
    api.lifecycle.markDirty('source')
    c.hooks.observe = undefined
  }
  error(await api.ask(resolveEndpoint, { ...input, expectedHash: before.hash }), 'stale-result')
  const after = value(await api.ask(previewEndpoint, input))
  assert.equal(after.surface, 'shadowed')
  assert.notEqual(after.hash, before.hash)
})

test('a late search hit opens near the matching text and resolves only the selected passage', async t => {
  const corpus = synthetic(testProfile(t).profile)
  const text = 'line '.repeat(3700) + 'Unique late marker: quote only the tail.'
  corpus.add('long-source', [human(0, 'Before'), human(1, text), human(2, 'After')])
  const api = host(t, corpus)
  await api.build()
  const result = value(await api.ask('index/query', { query: 'Unique late marker', mode: 'exact' }))
  const hit = result.items[0]
  assert(hit.snippetStart > 16384)
  const location = { sessionId: hit.sessionId, seq: hit.seq }
  const preview = value(await api.ask(previewEndpoint, { ...location, textOffset: hit.snippetStart, before: 1, after: 1 }))
  assert.equal(preview.before[0].text, 'Before')
  assert.equal(preview.after[0].text, 'After')
  const passage = 'quote only the tail.'
  assert(preview.message.text.includes('Unique late marker'))
  const start = preview.message.start + preview.message.text.indexOf(passage)
  assert.equal(value(await api.ask(resolveEndpoint, { ...location, expectedHash: preview.hash,
    start, end: start + passage.length })).text, passage)
})

test('an official SQLite backend legacy cold source remains out of indexing and live reads', async t => {
  const c = synthetic(testProfile(t).profile)
  c.add('migratable', [human(0, 'old standalone file')], { live: false })
  c.add('migrated', [human(0, 'current durable row')], { live: false })
  class SqliteSessionPersistence {
    async list() { return Promise.all([...c.sources.keys()].map(id => this.stat(id))) }
    async stat(id) {
      const row = c.sources.get(id)
      return row && { ...row, formatStatus: 'current', ...(id === 'migratable' && { location: { kind: 'jsonl' } }) }
    }
  }
  c.services.set('sessionPersistence', new SqliteSessionPersistence())
  const api = host(t, c)
  const built = await api.build()
  assert.equal(built.coverage, 'partial')
  assert.equal(built.eligibleSessions, 2)
  assert.equal(built.messages, 1)
  for (const seq of [0, null]) error(await api.ask(previewEndpoint, { sessionId: 'migratable', seq }), 'source-unavailable')
  error(await api.ask(resolveEndpoint, { sessionId: 'migratable', seq: 0 }), 'source-unavailable')
  assert.equal(c.calls.observe.has('migratable'), false)
  const good = value(await api.ask(previewEndpoint, { sessionId: 'migrated', seq: 0 }))
  assert.equal(good.message.text, 'current durable row')
})

test('quote enforces current hash, selection boundaries, empty text and dual size limits without truncation', async t => {
  const c = synthetic(testProfile(t).profile)
  c.add('source', [
    human(0, ' a😀b '), human(1, 'k'.repeat(8000)), human(2, 'x'.repeat(8001)),
    human(3, '💡'.repeat(8193)), human(4, ' \r\n \t '),
    assistant(5, '', { content: [attachment('only-file.txt')] }),
  ])
  const api = host(t, c)
  const input = { sessionId: 'source', seq: 0 }
  error(await api.ask(resolveEndpoint, input), 'preview-required')
  await api.build()
  const first = value(await api.ask(resolveEndpoint, input))
  assert.equal(first.unchanged, true)
  assert.deepEqual(first.range, { start: 0, end: 6 })
  const count = c.calls.observe.get('source')
  const expectedHash = first.hash
  const select = value(await api.ask(resolveEndpoint, { ...input, expectedHash, start: 2, end: 4 }))
  assert.equal(c.calls.observe.get('source'), count + 1)
  assert.equal(select.text, '😀')
  assert.deepEqual(select.range, { start: 2, end: 4 })
  error(await api.ask(resolveEndpoint, { ...input, expectedHash, start: 3, end: 4 }), 'bad-range')
  error(await api.ask(resolveEndpoint, { ...input, expectedHash, start: 2, end: 50 }), 'bad-range')
  error(await api.ask(resolveEndpoint, { ...input, expectedHash, start: 0, end: 1 }), 'no-text')
  for (const seq of [4, 5]) error(await api.ask(resolveEndpoint, { ...input, seq }), 'no-text')
  const amount = value(await api.ask(resolveEndpoint, { ...input, seq: 1 }))
  assert.equal(amount.text.length, 8000)
  const textOver = error(await api.ask(resolveEndpoint, { ...input, seq: 2 }), 'quote-too-large')
  assert.deepEqual(textOver.details, { chars: 8001, bytes: 8001, maxChars: 8000, maxBytes: 32768 })
  const bytesOver = error(await api.ask(resolveEndpoint, { ...input, seq: 3 }), 'quote-too-large')
  assert.deepEqual(bytesOver.details, { chars: 8193, bytes: 32772, maxChars: 8000, maxBytes: 32768 })
  const large = value(await api.ask(previewEndpoint, { ...input, seq: 3 }))
  const limited = value(await api.ask(resolveEndpoint, { ...input, seq: 3, expectedHash: large.hash, start: 0, end: 16_000 }))
  assert.equal(Buffer.byteLength(limited.text), 32_000)
  const current = c.sources.get('source').events
  c.update('source', [human(0, 'changed!'), ...current.slice(1)])
  const previous = value(await api.ask(resolveEndpoint, { ...input, expectedHash, start: 2, end: 4 }))
  assert.equal(previous.unchanged, false)
  assert.equal(previous.text, null)
  assert.equal(previous.range, null)
  assert.notEqual(previous.hash, expectedHash)
  assert.equal(value(await api.ask(resolveEndpoint, input)).unchanged, false)
})

test('deletion or archive during observation never returns old preview or quote, and invalidates pagination/facets', async t => {
  const c = synthetic(testProfile(t).profile)
  c.add('gone', [human(0, 'shared q'), title(1, 'visible')])
  c.add('archived-later', [human(0, 'shared q')])
  c.add('safe', [assistant(0, 'shared q', { time: 10 })])
  c.spaces.push({ id: 'w1', path: '/one', title: 'One', sessionIds: ['gone'] },
    { id: 'w2', path: '/two', title: 'Two', sessionIds: ['archived-later'] })
  const api = host(t, c)
  await api.build()
  const who = owner().peer
  const q = { query: 'shared q', limit: 1 }
  const search = value(await api.ask('index/query', q, who))
  const facets = value(await api.ask('index/facets', { limit: 1 }))
  assert.equal(facets.workspaces[0].cwd, '/one')
  assert.equal(facets.hasMore, true)
  assert.deepEqual(facets.roles, [{ role: 'user', messages: 2 }, { role: 'assistant', messages: 1 }])
  c.hooks.observe = id => {
    if (id === 'gone') c.sources.delete(id)
    if (id === 'archived-later') c.archived.add(id)
  }
  error(await api.ask(previewEndpoint, { sessionId: 'gone', seq: 0 }), 'source-gone')
  error(await api.ask(resolveEndpoint, { sessionId: 'archived-later', seq: 0 }), 'source-gone')
  error(await api.ask('index/query', { ...q, searchId: search.searchId, offset: 1 }, who), 'stale-result')
  error(await api.ask('index/facets', { offset: 1, generation: facets.generation }), 'stale-result')
  assert.equal((await api.stats()).messages, 1)
  assert.deepEqual(value(await api.ask('index/query', q)).groups.map(g => g.sessionId), ['safe'])
})

test('fallback and RPC share errors, read payload and generation, and development endpoints stay disabled', async t => {
  const c = synthetic(testProfile(t).profile)
  c.add('source', [human(0, 'wire preview')])
  const liveOwner = owner().peer
  const badOwner = owner('guest').peer
  const wire = await fixtureServer(c, req => req.headers['x-peer'] === 'guest' ? badOwner
    : req.headers['x-peer'] === 'owner' ? liveOwner : undefined)
  ownResource(t, () => wire.close())
  await t.test('authorization and envelope', async () => {
    const body = { sessionId: 'source', seq: 0, requestId: 'r2' }
    const headers = { 'X-Peer': 'owner' }
    const unauthorized = await post(wire.base, API_PREFIX, previewEndpoint, body)
    assert.equal(unauthorized.status, 401)
    error(await unauthorized.json(), 'unauthenticated')
    const forbidden = (await (await rpc(wire.base, previewEndpoint, body, { 'X-Peer': 'guest' })).json()).result
    error(forbidden, 'forbidden')
    const http = await post(wire.base, API_PREFIX, previewEndpoint, body, headers)
    assert.equal(http.status, 200)
    assert.equal(http.headers.get('cache-control'), 'no-store')
    const actual = await http.json()
    assert.equal(value(actual).message.text, 'wire preview')
    const other = await rpc(wire.base, previewEndpoint, body, headers)
    assert.deepEqual((await other.json()).result, actual)
    const invalid = await post(wire.base, API_PREFIX, previewEndpoint, { ...body, secret: true }, headers)
    assert.equal(invalid.status, 400)
    assert.deepEqual((await (await rpc(wire.base, previewEndpoint, { ...body, secret: true }, headers)).json()).result, await invalid.json())
    for (const endpoint of ['seed', 'probe', 'bench', 'semantics', 'index/sessions']) {
      assert.equal((await post(wire.base, API_PREFIX, endpoint, {}, headers)).status, 404)
    }
  })
})

test('mounted Host follows create, append, dispose and archive notifications without manual builds', async t => {
  const c = synthetic(testProfile(t).profile)
  c.add('base', [human(0, 'first example')])
  const wire = await fixtureServer(c, () => owner().peer)
  ownResource(t, () => wire.close())
  const read = async (endpoint, payload) => {
    const response = await post(wire.base, API_PREFIX, endpoint, payload)
    const body = await response.json()
    return body.ok ? body.value : null
  }
  await eventually(() => read('index/stats', {}), s => s?.state === 'ready' && s.messages === 1)
  const first = human(0, 'fresh mounted event')
  c.add('new', [first])
  wire.emit('session/created', { id: 'new' })
  wire.emit('session/event', { id: 'new' }, first)
  await eventually(() => read('index/query', { query: 'fresh mounted', mode: 'exact' }), r => r?.items.length === 1)
  assert.equal(c.calls.observe.get('new'), 1)
  c.update('new', [first], false)
  wire.emit('session/disposed', { id: 'new' })
  await eventually(() => read('index/query', { query: 'fresh mounted', mode: 'exact' }), r => r?.groups[0]?.live === false)
  c.archived.add('new')
  wire.emit('workspace/session-archived', { sessionId: 'new' })
  const gone = await post(wire.base, API_PREFIX, previewEndpoint, { sessionId: 'new', seq: 0 })
  assert.equal(gone.status, 404)
  error(await gone.json(), 'source-gone')
  await eventually(() => read('index/stats', {}), s => s?.coverage === 'complete' && s.messages === 1)
})

test('title-only observation supports the official nested title snapshot in a read double', async t => {
  const c = synthetic(testProfile(t).profile)
  c.add('source', [title(0, 'Official shape')])
  const old = c.get('sessionQuery')
  let reads = 0
  c.services.set('sessionQuery', {
    listSessions: old.listSessions,
    async readTitleSnapshot(id, signal) {
      reads += 1
      assert(signal instanceof AbortSignal)
      return { session: c.sources.get(id).header, title: { title: 'Official shape', eventSeq: 0, updatedAt: 100 } }
    },
  })
  const api = host(t, c)
  const preview = value(await api.ask(previewEndpoint, { sessionId: 'source', seq: null }))
  assert.equal(preview.source.title, 'Official shape')
  assert.equal(preview.liveVerified, true)
  assert.equal(reads, 1)
})

test('three query modes enforce their deadline and the global queue rejects excess work', async t => {
  const c = synthetic(testProfile(t).profile)
  c.add('source', [human(0, 'budget fixture')])
  const api = host(t, c)
  await api.build()
  c.hooks.list = signal => delay(1900, undefined, { signal })
  const read = start => api.ask('index/query', { query: 'budget', mode: start })
  const before = performance.now()
  const work = [read('exact'), read('smart'), read('fuzzy'), read('smart'), read('exact'), read('fuzzy')]
  error(await read('smart'), 'rate-limited')
  for (const result of await Promise.all(work)) error(result, 'timeout')
  assert(performance.now() - before < 1850)
})
