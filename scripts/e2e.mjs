import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { API_PREFIX, RPC_CHANNEL, WIRE_BYTES } from '../lib/contract.js'
import { error, eventually, host, human, owner, synthetic, testProfile, title, value } from '../tests/fixtures/corpus.mjs'
import { post, rpc, transmit } from '../tests/fixtures/wire.mjs'
import { identify, instanceAt, launch, makeHeaders, parsePort } from './dev-sync.mjs'
import { inspectIndex } from './inspect-index.mjs'

async function smoke(instance) {
  assert.equal(await identify(instance), true, 'the loopback server must prove instance ownership')
  const { base } = instance
  const headers = makeHeaders(instance)
  let count = 0
  let previous = -Infinity
  async function request(endpoint, payload = {}, status = 200) {
    const wait = 135 - (performance.now() - previous)
    if (wait > 0) await delay(wait)
    previous = performance.now()
    const reply = await post(base, API_PREFIX, endpoint, payload, headers)
    count += 1
    if (endpoint === 'index/stats' && reply.status === 409) {
      error(await reply.json(), 'stale-result')
      return null
    }
    assert.equal(reply.status, status, endpoint)
    assert.equal(reply.headers.get('cache-control'), 'no-store')
    return reply.json()
  }

  const anonymous = await post(base, API_PREFIX, 'index/stats', {})
  assert.equal(anonymous.status, 401)
  const forged = await post(base, API_PREFIX, 'index/stats', {}, { Authorization: 'Bearer ' + '0'.repeat(64) })
  assert.equal(forged.status, 401)
  const guest = await post(base, API_PREFIX, 'index/stats', {}, makeHeaders(instance, 'guest'))
  assert.equal(guest.status, 403)
  error(await guest.json(), 'forbidden')
  count += 3

  const waiting = await eventually(async () => {
    const result = await request('index/stats')
    return result && value(result)
  }, s => s && (s.state === 'paused' || s.state === 'ready'), 'initial indexing did not settle')
  if (waiting.paused) {
    value(await request('index/build', { full: true }, 202))
  }
  const stats = await eventually(async () => {
    const result = await request('index/stats')
    return result && value(result)
  }, s => s?.state === 'ready' && s.coverage === 'complete', 'initial complete coverage not reached')
  assert.equal(stats.sessions, 2)
  assert.equal(stats.messages, 3)

  const exact = value(await request('index/query', { query: 'C++', mode: 'exact', requestId: 'test-exact', cwd: '/synthetic/workspace' }))
  assert.equal(exact.requestId, 'test-exact')
  assert.equal(exact.items.length, 1)
  assert(exact.items[0].ranges.some(r => exact.items[0].snippet.slice(r.start, r.end) === 'C++'))
  const expanded = value(await request('index/query/group', { searchId: exact.searchId, sessionId: exact.groups[0].sessionId }))
  assert.equal(expanded.totalHits, 1)
  assert.deepEqual(expanded.items, exact.items)
  const titleOnly = value(await request('index/query', { query: 'Nebula', mode: 'exact', field: 'title' }))
  assert.equal(titleOnly.items.length, 1)
  assert.equal(titleOnly.items[0].seq, null)
  const messages = value(await request('index/query', { query: 'Nebula', field: 'text' }))
  assert.deepEqual(messages.items.map(hit => hit.sessionId), ['recall-background'])
  const files = { query: 'reference', field: 'attachment', roles: ['assistant'], since: 101, until: 101 }
  const filePage = value(await request('index/query', files))
  assert.deepEqual(filePage.items.map(hit => [hit.snippet, hit.attachmentIndex]), [['reference.md', 0]])
  const fileRpc = await rpc(base, 'index/query', files, headers)
  assert.deepEqual(value((await fileRpc.json()).result).items, filePage.items)
  count += 1
  error(await request('index/query', { ...files, field: 'text', searchId: filePage.searchId }, 409), 'stale-result')
  const typo = value(await request('index/query', { query: 'memroy', mode: 'fuzzy' }))
  assert.equal(typo.items[0].matchType, 'fuzzy')
  for (const query of ['excluded-private', 'private-fixture-tool']) {
    assert.deepEqual(value(await request('index/query', { query, mode: 'exact' })).items, [])
  }

  const selection = { sessionId: 'recall-sample', seq: 1 }
  const fallback = await request('index/preview', selection)
  const preview = value(fallback)
  assert.equal(preview.liveVerified, true)
  assert.equal(preview.before[0].seq, 0)
  assert.deepEqual(preview.message.attachments, ['reference.md'])
  const official = await rpc(base, 'index/preview', selection, headers)
  assert.equal(official.status, 200)
  assert.equal(official.headers.get('cache-control'), 'no-store')
  assert.deepEqual((await official.json()).result, fallback)
  count += 1
  const start = preview.message.text.indexOf('😀')
  const quote = value(await request('quote/resolve', { ...selection, expectedHash: preview.hash, start, end: start + 2 }))
  assert.equal(quote.text, '😀')
  assert.equal(quote.unchanged, true)
  const changed = value(await request('quote/resolve', { ...selection, expectedHash: 'sha256:' + '0'.repeat(64) }))
  assert.equal(changed.unchanged, false)
  assert.equal(changed.text, null)
  error(await request('quote/resolve', { ...selection, start, end: start + 1, expectedHash: preview.hash }, 422), 'bad-range')
  error(await request('seed', {}, 404), 'endpoint-not-found')

  const wireLimit = await transmit(base, RPC_CHANNEL + '/index/stats', { headers: { ...headers, 'Content-Length': String(WIRE_BYTES + 1) } })
  assert.equal(wireLimit.status, 413)
  error(wireLimit.body, 'payload-too-large')
  const wireMismatch = await post(base, RPC_CHANNEL, 'index/stats', {
    type: 'client-request', rpcId: 'safe-frame', method: 'private-method-value', payload: {},
  }, headers)
  assert.equal(wireMismatch.status, 200)
  const malformed = await wireMismatch.json()
  error(malformed.result, 'invalid-argument')
  assert(!JSON.stringify(malformed).includes('private-method-value'))
  count += 2

  const cleared = value(await request('index/clear'))
  assert.equal(cleared.cleared && cleared.paused, true)
  const paused = value(await request('index/stats'))
  assert.equal(paused.state, 'paused')
  assert.equal(paused.messages, 0)
  assert.equal(inspectIndex(instance).documents, 0)
  const stillLive = value(await request('index/preview', selection))
  assert.equal(stillLive.hash, preview.hash)
  error(await request('quote/resolve', selection, 409), 'preview-required')
  console.log(`Isolated E2E passed ${count} requests (${instance.marker.flavor}).`)
}

async function benchmark() {
  const suites = {
    exact: { max: 150, queries: ['C++', 'src/index.ts', 'snapshot', '==='] },
    smart: { max: 150, queries: ['插件 开发', 'session workspace', 'snapshot', '显存'] },
    fuzzy: { max: 300, queries: ['memroy', '插件开法', 'snapsoht', 'procesosr'] },
  }
  for (const size of [100, 1000, 10_000]) {
    const disposals = []
    const context = { after: dispose => disposals.push(dispose) }
    const { profile } = testProfile(context)
    try {
      const c = synthetic(profile)
      const marker = 'C++ === src/index.ts 与 插件开发 memory processor 显存'
      const each = Array.from({ length: 20 }, (_, i) => ({
        id: `workspace-${i}`, path: `/synthetic/project-${i}`, title: `Project ${i}`, sessionIds: [],
      }))
      c.spaces.push(...each)
      for (let i = 0; i < size; i += 1) {
        const id = `bench-${i.toString().padStart(5, '0')}`
        const event = i % 29 === 0 ? marker : `workspace ${i % 20} generated session snapshot #${i}`
        c.add(id, [human(0, event, { time: i }), title(1, `Synthetic meeting ${i}`, i)])
        each[i % each.length].sessionIds.push(id)
      }
      const api = host(context, c, { reconcileMs: 180_000, coalesceMs: 180_000 })
      const accepted = value(await api.ask('index/build'))
      await eventually(() => api.lifecycle.build, b => b?.id === accepted.build.id && b.finishedAt !== null,
        'benchmark build did not finish', 110_000)
      const stats = await api.stats()
      assert.equal(stats.sessions, size)
      assert.equal(stats.coverage, 'complete')
      for (const [mode, suite] of Object.entries(suites)) {
        const probes = suite.queries.map(query => ({ query, mode, limit: 20 }))
        for (const probe of probes) await api.ask('index/query', probe, owner().peer)
        const samples = []
        let capped = 0
        for (let round = 0; round < 8; round += 1) {
          for (const query of probes) {
            const result = value(await api.ask('index/query', query))
            assert.equal(result.coverage, 'complete')
            assert(result.items.length > 0)
            samples.push(result.elapsedMs)
            capped += Number(result.candidateCapped)
          }
        }
        samples.sort((a, b) => a - b)
        const p95 = samples[Math.ceil(samples.length * 0.95) - 1]
        console.log(JSON.stringify({ sessions: size, mode, count: samples.length, p95Ms: +p95.toFixed(2),
          capped, coverage: stats.coverage }))
        assert(p95 <= suite.max, `${mode} P95 above stage-one budget`)
      }
    } finally {
      for (const dispose of disposals) await dispose()
    }
  }
}

try {
  const args = process.argv.slice(2)
  if (args[0] === '--self-contained' && args.length <= 3) {
    const native = args.includes('--native')
    const port = parsePort(args.slice(1).find(arg => arg !== '--native') ?? 5519)
    await launch(port, { fresh: true, native, verify: smoke })
  } else if (args.length > 1) {
    throw new Error('invalid isolated command')
  } else if (args[0] === '--benchmark') {
    await benchmark()
  } else {
    await smoke(instanceAt(parsePort(args[0])))
  }
} catch (fault) {
  // CLI output is suitable for logs. A transport exception can include a URL
  // or response body, so print only declared assertion names that are fixed.
  console.error('Isolated E2E assertion failed.')
  const at = String(fault.stack ?? '').split('\n').find(line => /\be2e\.mjs:\d+/u.test(line))
  if (at) console.error(at.trim().replace(/^.*e2e\.mjs:/u, 'e2e.mjs:'))
  process.exitCode = 1
}
