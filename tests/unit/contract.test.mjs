import assert from 'node:assert/strict'
import test from 'node:test'
import { API_PREFIX, BODY_BYTES, RPC_CHANNEL, WIRE_BYTES, RecallError, failure, httpErrors, requireOwner, validate } from '../../lib/contract.js'
import { scalarBoundary } from '../../lib/search-text.js'
import { owner, synthetic, error, value } from '../fixtures/corpus.mjs'
import { fixtureServer, post, rpc, transmit } from '../fixtures/wire.mjs'

const id = 'x'.repeat(22)
const expectedHash = 'sha256:' + 'c'.repeat(64)
const examples = {
  'index/stats': {},
  'index/build': { full: false },
  'index/cancel': { buildId: id, pause: true },
  'index/clear': {},
  'index/facets': { limit: 100, offset: 1, generation: id },
  'index/query': { query: 'C++', mode: 'exact', cwd: null, currentCwd: '/w', offset: 1, searchId: id,
    roles: ['user', 'assistant'], since: 0, until: 10 },
  'index/query/group': { searchId: id, sessionId: 'synthetic/a', limit: 1, offset: 500 },
  'index/preview': { sessionId: 'synthetic/a', seq: 0, before: 0, after: 5, textOffset: 10, generation: id },
  'quote/resolve': { sessionId: 'synthetic/a', seq: 6, start: 0, end: 1, expectedHash, generation: id },
}

function fails(endpoint, payload, kind = 'invalid-argument') {
  assert.throws(() => validate(endpoint, payload), fault => fault instanceof RecallError && fault.kind === kind)
}

test('all endpoint schemas accept the frozen forms and reject extra or inherited fields', () => {
  for (const [endpoint, payload] of Object.entries(examples)) {
    const withId = { ...payload, requestId: 'query-03_x' }
    assert.deepEqual(validate(endpoint, withId), withId)
    fails(endpoint, { ...payload, randomPrivateInput: true })
    fails(endpoint, { ...payload, requestId: '中文' })
    fails(endpoint, { ...payload, requestId: 'x'.repeat(65) })
    fails(endpoint, null)
    fails(endpoint, [])
    fails(endpoint, Object.assign(Object.create({ requestId: 'shadow' }), payload))
  }
  fails('index/sessions', {}, 'endpoint-not-found')
  fails('index/build', { full: 'false' })
  fails('index/cancel', { buildId: 'not-an-id', pause: false })
  fails('index/facets', { offset: 1 })
  fails('index/preview', { sessionId: 'x', seq: null, before: 0 })
})

test('query limits apply to Unicode scalar count, word count and strict filter types', () => {
  assert.equal(validate('index/query', { query: '🔎'.repeat(256) }).query.length, 512)
  for (const query of ['🔎'.repeat(257), '\ud800', 'hidden\0x', 'key '.repeat(17), 56]) fails('index/query', { query })
  for (const filters of [{ offset: 1 }, { limit: 101 }, { limit: '1' }, { roles: [] },
    { cwd: 5 }, { cwd: '' }, { since: -0 }, { since: 5, until: 3 },
    { roles: ['user', 'user'] }, { roles: ['system'] }, { mode: 'regex' }]) fails('index/query', { query: 'ok', ...filters })
  assert.equal(validate('index/query', { query: '　\n ', cwd: null }).cwd, null)
  fails('index/query', { query: 'x', hidden: 'z'.repeat(BODY_BYTES) }, 'payload-too-large')
  const cycle = {}
  cycle.data = cycle
  fails('index/stats', cycle, 'invalid-json')
})

test('search accepts a single known field and only applies role filters to messages', () => {
  for (const field of ['title', 'text', 'attachment']) {
    const input = { query: 'plan', field, ...(field !== 'title' && { roles: ['user'] }) }
    assert.doesNotThrow(() => validate('index/query', input))
  }
  for (const field of ['body', 'attachments', 'all', '', null, false, ['text']]) {
    fails('index/query', { query: 'plan', field })
  }
  fails('index/query', { query: 'plan', field: 'title', roles: ['assistant'] })
})

test('quote and preview reject impossible coordinates and retain UTF-16 scalar boundaries', () => {
  for (const payload of [{ seq: -0 }, { seq: 1.2 }, { seq: '1' }, { sessionId: 'x\u007f' },
    { sessionId: '🔎'.repeat(129) }, { textOffset: -1 }, { after: 6 }, { before: Infinity }]) {
    fails('index/preview', { sessionId: 'id', seq: 0, ...payload })
  }
  const input = { sessionId: 'id', seq: 0 }
  assert.deepEqual(validate('index/preview', { ...input, seq: null }), { ...input, seq: null })
  fails('quote/resolve', { ...input, seq: null })
  fails('quote/resolve', { ...input, start: 0, expectedHash })
  fails('quote/resolve', { ...input, start: 0, end: 1 })
  fails('quote/resolve', { ...input, start: 5, end: 5, expectedHash }, 'bad-range')
  fails('quote/resolve', { ...input, expectedHash: expectedHash.toUpperCase() })
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => scalarBoundary('a😀b', i)), [true, true, false, true, true, false])
})

test('all public error codes redact arbitrary text and details', () => {
  for (const kind of Object.keys(httpErrors)) {
    const payload = failure(new RecallError(kind, { privatePath: 'C:\\private\\session', field: 'DROP TABLE', chars: 2, bytes: 4 }))
    assert.equal(payload.error.code, `recall/${kind}`)
    assert.equal(payload.error.code, payload.error.message)
    assert(!JSON.stringify(payload).includes('private'))
    assert(!JSON.stringify(payload).includes('DROP TABLE'))
  }
  assert.deepEqual(failure(new Error('raw SQL, title and credentials')).error, {
    code: 'recall/internal', message: 'recall/internal', details: {},
  })
  assert.deepEqual(failure(new RecallError('quote-too-large', { chars: 8090, bytes: 32360, maxBytes: 1 })).error.details,
    { chars: 8090, bytes: 32360, maxChars: 8000, maxBytes: 32768 })
  assert.throws(() => requireOwner(), { kind: 'unauthenticated' })
  assert.throws(() => requireOwner({ principal: { kind: 'owner' } }), { kind: 'unauthenticated' })
  assert.throws(() => requireOwner(owner('delegate').peer), { kind: 'forbidden' })
})

test('authenticated fallback rejects methods, query parameters, encodings, bad JSON and oversize streaming input', async t => {
  const { peer } = owner()
  const web = await fixtureServer(synthetic(), () => peer)
  t.after(() => web.close())
  const at = web.base + API_PREFIX + '/index/stats'
  const get = await fetch(at)
  assert.equal(get.status, 405)
  assert.equal(get.headers.get('allow'), 'POST')
  error(await get.json(), 'method-not-allowed')
  const query = await post(web.base, API_PREFIX, 'index/stats?q=private', {})
  assert.equal(query.status, 400)
  error(await query.json(), 'invalid-argument')
  error(await (await post(web.base, API_PREFIX, 'index/stats', {}, { 'Content-Type': 'text/plain' })).json(), 'unsupported-media-type')
  error(await (await post(web.base, API_PREFIX, 'index/stats', {}, { Origin: 'https://untrusted.test' })).json(), 'forbidden')
  error(await (await post(web.base, API_PREFIX, 'index/stats', '{')).json(), 'invalid-json')
  error(await (await post(web.base, API_PREFIX, 'index/stats', {} , { 'Content-Encoding': 'gzip' })).json(), 'unsupported-media-type')
  error(await (await post(web.base, API_PREFIX, 'index/stats', { z: 'a'.repeat(BODY_BYTES) })).json(), 'payload-too-large')
  const streaming = await transmit(web.base, API_PREFIX + '/index/stats', {
    chunks: [Buffer.alloc(BODY_BYTES, 120), Buffer.from('x')], headers: { 'Transfer-Encoding': 'chunked' },
  })
  assert.equal(streaming.status, 413)
  error(streaming.body, 'payload-too-large')
  const malformed = await transmit(web.base, API_PREFIX + '/index/stats', { chunks: [Buffer.from([0xc0, 0xaf])] })
  error(malformed.body, 'invalid-json')
  const timed = await transmit(web.base, API_PREFIX + '/index/stats', {
    chunks: ['{'], unfinished: true, headers: { 'Transfer-Encoding': 'chunked' },
  })
  assert.equal(timed.status, 504)
  error(timed.body, 'timeout')
})

test('RPC declares length before the buffering carrier, and keeps the application response envelope', async t => {
  const web = await fixtureServer(synthetic(), () => owner().peer)
  t.after(() => web.close())
  const large = await transmit(web.base, RPC_CHANNEL + '/index/query', { headers: { 'Content-Length': String(WIRE_BYTES + 1) } })
  assert.equal(large.status, 413)
  error(large.body, 'payload-too-large')
  assert.equal(web.calls.carrier, 0)
  const chunked = await transmit(web.base, RPC_CHANNEL + '/index/query', {
    chunks: ['{}'], headers: { 'Transfer-Encoding': 'chunked' },
  })
  assert.equal(chunked.status, 411)
  error(chunked.body, 'length-required')
  assert.equal(web.calls.carrier, 0)
  const response = await rpc(web.base, 'index/stats', { requestId: 'stats' })
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  const frame = await response.json()
  assert.equal(frame.type, 'server-response')
  assert.equal(value(frame.result).requestId, 'stats')
  assert.equal(web.calls.carrier, 1)
  const rejected = await rpc(web.base, 'index/stats', { secret: 'synthetic-secret' })
  const fault = error((await rejected.json()).result, 'invalid-argument')
  assert.deepEqual(fault.details, {})
})

test('malformed authenticated RPC frames never expose a method, payload or decoder exception', async t => {
  const web = await fixtureServer(synthetic(), () => owner().peer)
  t.after(() => web.close())
  const mismatch = await post(web.base, RPC_CHANNEL, 'index/stats', {
    type: 'client-request', rpcId: 'correlation', method: 'private-input', payload: { private: true },
  })
  assert.equal(mismatch.status, 200)
  const frame = await mismatch.json()
  assert.equal(frame.rpcId, 'correlation')
  assert.deepEqual(error(frame.result, 'invalid-argument').details, {})
  assert(!JSON.stringify(frame).includes('private'))
  const malformed = await post(web.base, RPC_CHANNEL, 'index/stats', '{')
  assert.equal(malformed.status, 400)
  error(await malformed.json(), 'invalid-json')
  const invalidUtf8 = await transmit(web.base, RPC_CHANNEL + '/index/stats', {
    chunks: [Buffer.from([0xc0, 0xaf])], headers: { 'Content-Length': '2' },
  })
  error(invalidUtf8.body, 'invalid-json')
  const secureOrigin = web.base.replace(/^http:/u, 'https:')
  const proxyAuthorised = await rpc(web.base, 'index/stats', {}, { Origin: secureOrigin })
  assert.equal(proxyAuthorised.status, 200)
  assert.equal(value((await proxyAuthorised.json()).result).contractVersion, 1)
})

test('per-Peer burst is shared by transports and another owner has an independent bucket', async t => {
  const first = owner().peer
  const second = owner().peer
  const web = await fixtureServer(synthetic(), req => req.headers['x-other'] === '1' ? second : first)
  t.after(() => web.close())
  const replies = await Promise.all(Array.from({ length: 15 }, (_, i) =>
    i % 2 ? post(web.base, API_PREFIX, 'index/stats', { invalid: true }).then(r => r.json())
      : rpc(web.base, 'index/stats', { invalid: true }).then(async r => (await r.json()).result),
  ))
  assert(replies.some(item => item.error.code === 'recall/rate-limited'))
  assert(replies.some(item => item.error.code === 'recall/invalid-argument'))
  const result = await post(web.base, API_PREFIX, 'index/stats', { invalid: true }, { 'x-other': '1' })
  error(await result.json(), 'invalid-argument')
})
