import assert from 'node:assert/strict'
import test from 'node:test'
import { IndexStore } from '../../lib/index-store.js'
import { indexSession } from '../../lib/indexer.js'
import { fuzzyWindow, rankCandidates } from '../../lib/search.js'
import { normalizeText, scalarBoundary } from '../../lib/search-text.js'
import { SessionSource } from '../../lib/session-source.js'
import { assistant, attachment, host, human, owner, synthetic, testProfile, text, title, value, error } from '../fixtures/corpus.mjs'

async function storeOf(t, corpus) {
  const source = new SessionSource(corpus)
  const signal = new AbortController().signal
  const scope = await source.scope(signal)
  const db = new IndexStore(':memory:', 'unit-profile', { memory: true })
  t.after(() => db.close())
  const rows = await Promise.all([...scope.records.values()].map(entry => indexSession(source, entry, signal)))
  db.sync(rows, [], () => {})
  const ids = [...scope.records.keys()]
  return { db, ids, search(query, eligible = ids) {
    const deadline = Date.now() + 3000
    const selected = db.candidates(eligible, query, deadline)
    const groups = rankCandidates(selected.candidates, query, deadline)
    return { groups, hits: groups.flatMap(group => group.hits), capped: selected.candidateCapped }
  } }
}

test('exact retains case, spaces, slashes, dots, punctuation and a pure symbol', async t => {
  const c = synthetic()
  c.add('literal', [human(0, 'C++ src/index.ts ===  Red  Blue')])
  c.add('different', [human(0, 'configuration src-index/ts == red Blue c++')])
  const { search } = await storeOf(t, c)
  for (const query of ['C++', 'src/index.ts', '===', '  Red  ']) {
    const result = search({ query, mode: 'exact' })
    assert.deepEqual(result.hits.map(hit => hit.sessionId), ['literal'], query)
    assert.equal(result.hits[0].matchType, 'exact')
    assert(result.hits[0].ranges.some(({ start, end }) => result.hits[0].snippet.slice(start, end) === query))
  }
  assert.deepEqual(search({ query: 'c++', mode: 'exact' }).hits.map(hit => hit.sessionId), ['different'])
  assert.equal(search({ query: 'Red Blue', mode: 'exact' }).hits.length, 0)
})

test('one/two CJK scalars, normalized CJK spacing and full-width characters', async t => {
  const c = synthetic()
  c.add('one', [human(0, '我的显卡')])
  c.add('two', [human(0, '显存 占用')])
  c.add('dev', [human(0, '插件开发 ＡＢＣ')])
  const { search } = await storeOf(t, c)
  assert.deepEqual(search({ query: '显' }).hits.map(hit => hit.sessionId), ['one', 'two'])
  assert.deepEqual(search({ query: '显存' }).hits.map(hit => hit.sessionId), ['two'])
  assert.equal(search({ query: '插件开发' }).hits[0].matchType, 'exact')
  assert.equal(search({ query: '插件 开发' }).hits[0].matchType, 'phrase')
  assert.equal(search({ query: 'abc' }).hits[0].matchType, 'phrase')
  assert.deepEqual(search({ query: '显村', mode: 'fuzzy' }).hits, [])
})

test('hard rank tiers beat current workspace/time and partial ranks by distinct coverage', async t => {
  const c = synthetic()
  c.add('literal', [human(0, 'red blue green', { time: 0 })])
  c.add('phrase', [human(0, 'RED   blue green', { time: 1 })])
  c.add('reverse', [human(0, 'green then blue then red', { time: 10 })])
  c.add('partial', [human(0, 'red plus green', { time: 99 })], { cwd: '/current' })
  c.add('less', [human(0, 'red', { time: 100 })])
  c.add('typo', [human(0, 'rex blue greex', { time: 200 })])
  c.spaces.push({ id: 'w', path: '/current', title: 'Current', sessionIds: ['partial', 'typo'] })
  const { search } = await storeOf(t, c)
  const result = search({ query: 'red blue green', currentCwd: '/current' })
  assert.deepEqual(result.hits.map(h => [h.sessionId, h.matchType]), [
    ['literal', 'exact'], ['phrase', 'phrase'], ['reverse', 'all_terms'], ['partial', 'partial'], ['typo', 'fuzzy'],
  ])
})

test('current workspace reorders equal-tier hits while an unknown path leaves time order intact', async t => {
  const c = synthetic()
  c.add('older', [human(0, 'C++', { time: 10 })])
  c.add('newer', [human(0, 'C++', { time: 90 })])
  c.spaces.push({ id: 'known', path: '/w', title: 'Workspace', sessionIds: ['older'] })
  const { search } = await storeOf(t, c)
  for (const [currentCwd, ids] of [['/w', ['older', 'newer']], ['/unknown', ['newer', 'older']], [null, ['newer', 'older']]]) {
    assert.deepEqual(search({ query: 'C++', mode: 'exact', currentCwd }).hits.map(hit => hit.sessionId), ids)
  }
})

test('Damerau continuous windows support swaps, CJK typo and two edits only when permitted', async t => {
  const c = synthetic()
  c.add('memory', [human(0, 'memory and 插件开发 as intact phrases')])
  c.add('double', [human(0, 'prefix abcdefgh suffix')])
  c.add('scattered', [human(0, 'm----e----m----o----r----y')])
  const { search } = await storeOf(t, c)
  for (const mode of ['smart', 'fuzzy']) {
    assert.deepEqual(search({ mode, query: 'memroy' }).hits.map(hit => hit.sessionId), ['memory'])
    assert.equal(search({ mode, query: '插件开法' }).hits[0].matchType, 'fuzzy')
    assert.equal(search({ mode, query: 'abxdefgy' }).hits[0].sessionId, 'double')
    assert.deepEqual(search({ mode, query: 'abxdefy' }).hits, [])
  }
  const repeated = fuzzyWindow(normalizeText('zzABCertainty'), 'zzcaertainty', () => {})
  assert.equal(repeated.distance, 2) // transpose CA and insert B
})

test('word-wise fuzzy is opt-in and terms cannot be pooled between fields', async t => {
  const c = synthetic()
  c.add('word', [human(0, 'processor and memory')])
  c.add('split', [human(0, '', { content: [text('memory'), attachment('processor')] })])
  const { search } = await storeOf(t, c)
  const query = 'memroy processro'
  assert.deepEqual(search({ query, mode: 'smart' }).hits, [])
  const result = search({ query, mode: 'fuzzy' })
  assert.equal(result.hits.find(hit => hit.sessionId === 'word')?.matchType, 'fuzzy')
  // With two terms the quorum is one. With three, one per field is insufficient.
  assert(!search({ query: 'memroy processro unrelated', mode: 'fuzzy' }).hits.some(hit => hit.sessionId === 'split'))
})

test('a strong fuzzy match survives hundreds of newer incidental seed collisions', async t => {
  const c = synthetic()
  c.add('relevant', [human(0, 'processor', { time: 0 })])
  c.add('irrelevant', Array.from({ length: 540 }, (_, i) => human(i, 'workspace generated session snapshot')))
  const { search } = await storeOf(t, c)
  const result = search({ query: 'procesosr' })
  assert.equal(result.capped, true)
  assert.deepEqual(result.hits.map(hit => [hit.sessionId, hit.matchType]), [['relevant', 'fuzzy']])
})

test('independent titles, source merge, role/title time rules and attachment matches', async t => {
  const c = synthetic()
  c.add('title-only', [human(0, 'different'), title(1, 'Needle one', 400)])
  c.add('both', [
    human(0, 'Needle body', { time: 150 }),
    assistant(1, '', { time: 160, content: [attachment('Needle.txt')] }),
    title(2, 'Needle two', 240),
  ])
  const { search } = await storeOf(t, c)
  const result = search({ query: 'Needle', mode: 'exact' })
  const titleHit = result.groups.find(g => g.sessionId === 'title-only')
  assert.equal(titleHit.totalHits, 1)
  assert.deepEqual(titleHit.titleRanges, [{ start: 0, end: 6 }])
  assert.equal(titleHit.hits[0].seq, null)
  assert.equal(titleHit.hits[0].kind, 'title')
  const merged = result.groups.find(g => g.sessionId === 'both')
  assert.equal(merged.totalHits, 2)
  assert(merged.hits.every(hit => hit.matchSource === 'both'))
  assert.equal(merged.hits.find(hit => hit.snippetField === 'attachment').attachmentIndex, 0)
  assert.deepEqual(search({ query: 'Needle', roles: ['assistant'] }).groups.map(g => g.sessionId), ['both'])
  assert.equal(search({ query: 'Needle', since: 150, until: 155 }).hits[0].matchSource, 'content')
  assert.deepEqual(search({ query: 'Needle', since: 300 }).groups.map(g => g.sessionId), ['title-only'])
})

test('matching fields stay independent within a message and never borrow title rank', async t => {
  const c = synthetic()
  c.add('shared', [
    human(0, '', { content: [text('Plan body'), attachment('other.txt'), attachment('Plan.pdf')], time: 10 }),
    assistant(1, 'Plan revision', { time: 11 }),
    title(2, 'Plan for Friday', 30),
  ])
  c.add('newer', [human(0, 'Plan checklist', { time: 20 })])
  const { search } = await storeOf(t, c)
  for (const mode of ['exact', 'smart', 'fuzzy']) {
    const query = { query: 'Plan', mode }
    const titles = search({ ...query, field: 'title' })
    assert.deepEqual(titles.hits.map(hit => [hit.sessionId, hit.kind, hit.seq]), [['shared', 'title', null]])
    assert.deepEqual(titles.groups[0].titleRanges, [{ start: 0, end: 4 }])
    assert.deepEqual(search({ ...query, field: 'title', until: 29 }).hits, [])
    const messages = search({ ...query, field: 'text' })
    assert.deepEqual(messages.hits.map(hit => hit.snippet), ['Plan checklist', 'Plan revision', 'Plan body'])
    assert(messages.hits.every(hit => hit.matchSource === 'content'))
    assert(messages.groups.every(group => group.titleRanges.length === 0))
    const files = search({ ...query, field: 'attachment', roles: ['user'], since: 10, until: 10 })
    assert.deepEqual(files.hits.map(hit => [hit.snippet, hit.attachmentIndex, hit.matchSource]), [['Plan.pdf', 1, 'content']])
    assert.deepEqual(files.groups[0].titleRanges, [])
    assert.deepEqual(search({ ...query, field: 'attachment', roles: ['assistant'] }).hits, [])
  }
})

test('the field filter precedes the candidate cap even when other fields contain exact matches', async t => {
  const c = synthetic()
  c.add('files', [human(0, '', { time: 0, content: [text('notes'), attachment('Budget.pdf')] })])
  c.add('noise', Array.from({ length: 510 }, (_, seq) => human(seq, '', {
    content: [text('Budget BUDGET Budegt'), attachment('123.pdf')],
  })))
  const { search } = await storeOf(t, c)
  for (const [mode, query, type] of [['exact', 'Budget', 'exact'], ['smart', 'BUDGET', 'phrase'], ['fuzzy', 'Budegt', 'fuzzy']]) {
    const result = search({ query, mode, field: 'attachment' })
    assert.equal(result.capped, false, mode)
    assert.deepEqual(result.hits.map(hit => [hit.sessionId, hit.matchType]), [['files', type]], mode)
  }
})

test('text search does not rank or fetch excluded attachment fields', async t => {
  const c = synthetic()
  c.add('document', [human(0, '', { content: [text('Ｆｉｎａｌ plan'), attachment('final plan.pdf')] })])
  c.add('attachment-only', [human(0, '', { content: [attachment('final plan.pdf')] })])
  const { db, ids, search } = await storeOf(t, c)
  const q = { query: 'final plan', field: 'text' }
  const selected = db.candidates(ids, q, Date.now() + 1000)
  assert.deepEqual(selected.candidates.map(row => row.fields.map(field => field.raw)), [['Ｆｉｎａｌ plan']])
  const { hits } = search(q)
  assert.deepEqual(hits.map(hit => [hit.snippetField, hit.matchType]), [['text', 'phrase']])
  assert.deepEqual(hits[0].ranges, [{ start: 0, end: 10 }])
})

test('large excluded bodies do not exhaust the attachment candidate byte budget', async t => {
  const c = synthetic()
  const body = text('🌊'.repeat(27_000))
  for (let i = 0; i < 4; i += 1) {
    c.add('long-' + i, Array.from({ length: 30 }, (_, seq) =>
      human(seq, '', { content: [body, attachment('trip.png')] })))
  }
  const { search } = await storeOf(t, c)
  const result = search({ query: 'trip', field: 'attachment', mode: 'exact' })
  assert.equal(result.hits.length, 120)
  assert.equal(result.capped, false)
})

test('ranges slice the display string at UTF-16 grapheme boundaries', async t => {
  const c = synthetic()
  c.add('unicode', [human(0, '…👩‍💻 e\u0301 ＡＢＣ'), title(1, '👋 👩‍💻 e\u0301')])
  const { search } = await storeOf(t, c)
  for (const [query, wanted] of [['💻', '👩‍💻'], ['é', 'e\u0301'], ['abc', 'ＡＢＣ']]) {
    const { hits, groups } = search({ query })
    const hit = hits[0]
    const range = hit.ranges[0]
    assert.equal(hit.snippet.slice(range.start, range.end), wanted)
    assert(scalarBoundary(hit.snippet, range.start) && scalarBoundary(hit.snippet, range.end))
    for (const r of groups[0].titleRanges) assert.equal(groups[0].title.slice(r.start, r.end), wanted)
  }
  const long = 'a'.repeat(1021) + '🎈' + 'Z'.repeat(252) + '✨' + 'z'.repeat(1024)
  const c2 = synthetic()
  c2.add('chunk', [human(0, long)])
  const store = await storeOf(t, c2)
  const hit = store.search({ query: '🎈' + 'Z'.repeat(252) + '✨', mode: 'exact' }).hits[0]
  assert(hit.snippetStart > 0)
  assert([...hit.snippet].length <= 240)
  assert.equal(hit.fieldLength, long.length)
  assert.equal(hit.snippet.slice(hit.ranges[0].start, hit.ranges[0].end), '🎈' + 'Z'.repeat(239))
})

test('title annotation remains correct when its independent candidate falls after the document cap', async t => {
  const c = synthetic()
  c.add('large-group', [title(0, 'abce'), ...Array.from({ length: 500 }, (_, i) => human(i + 1, 'abcd'))])
  const { search } = await storeOf(t, c)
  const result = search({ query: 'abcd', mode: 'smart' })
  assert.equal(result.capped, true)
  assert.equal(result.groups.length, 1)
  assert.equal(result.groups[0].totalHits, 500)
  assert(result.hits.every(hit => hit.matchSource === 'both' && hit.matchType === 'exact'))
  assert.deepEqual(result.groups[0].titleRanges, [{ start: 0, end: 4 }])
})

test('all filters apply before 401 out-of-scope hits and the 500 candidate limit', async t => {
  const c = synthetic()
  c.add('good', [human(0, 'QZ===', { time: 10 })])
  c.add('other-workspace', Array.from({ length: 401 }, (_, seq) => human(seq, 'QZ===', { time: 100 + seq })))
  c.add('assistant', Array.from({ length: 401 }, (_, seq) => assistant(seq, 'QZ===', { time: 10 })))
  c.add('unknown-time', [human(0, 'QZ===', { time: null })], { cwd: '/unregistered' })
  c.add('later', Array.from({ length: 530 }, (_, seq) => human(seq, 'QZ===', { time: 100 + seq })))
  c.spaces.push({ id: 'a', path: '/a', title: 'A', sessionIds: ['good', 'assistant', 'later'] },
    { id: 'b', path: '/b', title: 'B', sessionIds: ['other-workspace'] })
  const { search, db, ids } = await storeOf(t, c)
  db.sync([], ['assistant'], () => {})
  for (const mode of ['exact', 'smart', 'fuzzy']) {
    const found = search({ query: 'QZ===', mode, cwd: '/a', roles: ['user'], since: 10, until: 10 })
    assert.deepEqual(found.hits.map(hit => hit.sessionId), ['good'])
    assert.equal(found.capped, false)
  }
  assert.deepEqual(search({ query: 'QZ===', cwd: null }).hits.map(hit => hit.sessionId), ['unknown-time'])
  assert.deepEqual(search({ query: 'QZ===', cwd: null, since: 0 }).hits, [])
  assert.deepEqual(search({ query: 'QZ===', cwd: '/A' }).hits, [])
  const capped = search({ query: 'QZ===', mode: 'exact' }, ids.filter(id => id !== 'other-workspace'))
  assert.equal(capped.capped, true)
  assert.equal(capped.hits.length, 500)
  assert(capped.hits.every(hit => hit.sessionId === 'later'))
  assert.equal(db.candidates(['good'], { query: 'QZ===' }, Date.now() + 500).candidateCapped, false)
})

test('pagination binds Peer and filters, emits two summaries and expands the full group', async t => {
  const f = testProfile(t)
  const c = synthetic(f.profile)
  c.add('one', Array.from({ length: 4 }, (_, seq) => human(seq, 'page needle', { time: 20 + seq })))
  c.add('two', [human(0, 'page needle', { time: 12 })])
  c.add('three', [human(0, 'page needle', { time: 10 })])
  const api = host(t, c)
  assert.equal((await api.build()).coverage, 'complete')
  const { peer } = owner()
  const q = { query: 'page needle', limit: 1, requestId: 'first' }
  const p1 = value(await api.ask('index/query', q, peer))
  assert.equal(p1.requestId, 'first')
  assert.equal(p1.loaded, 1)
  assert.equal(p1.nextOffset, 1)
  assert.equal(p1.groups[0].hits.length, 2)
  assert.deepEqual(p1.items, p1.groups.flatMap(g => g.hits))
  assert.equal(p1.groups[0].totalHits, 4)
  const p2 = value(await api.ask('index/query', { ...q, searchId: p1.searchId, offset: 1, limit: 100 }, peer))
  assert.deepEqual(p2.groups.map(g => g.sessionId), ['two', 'three'])
  assert.equal(p2.loaded, 3)
  assert.equal(p2.hasMore, false)
  const group = value(await api.ask('index/query/group', { searchId: p1.searchId, sessionId: 'one', offset: 2 }, peer))
  assert.equal(group.totalHits, 4)
  assert.equal(group.loaded, 4)
  assert.deepEqual(group.items.map(hit => hit.seq), [1, 0])
  error(await api.ask('index/query', { ...q, searchId: p1.searchId, cwd: null }, peer), 'stale-result')
  error(await api.ask('index/query', { ...q, searchId: p1.searchId, field: 'text', offset: 1 }, peer), 'stale-result')
  error(await api.ask('index/query/group', { searchId: p1.searchId, sessionId: 'one' }), 'stale-result')
  error(await api.ask('index/query/group', { searchId: p1.searchId, sessionId: 'missing' }, peer), 'not-found')
})

test('a Peer retains at most eight search snapshots and an expired one is unusable', async t => {
  const c = synthetic(testProfile(t).profile)
  c.add('source', [human(0, 'one match')])
  const api = host(t, c)
  await api.build()
  const peer = owner().peer
  const input = { query: 'one match' }
  const searches = []
  for (let i = 0; i < 9; i += 1) searches.push(value(await api.ask('index/query', input, peer)).searchId)
  assert.equal(new Set(searches).size, 9)
  error(await api.ask('index/query', { ...input, searchId: searches[0] }, peer), 'stale-result')
  const saved = api.lifecycle.snapshots.get(peer).get(searches.at(-1))
  assert(saved.expires - Date.now() > 59_000 && saved.expires - Date.now() <= 60_000)
  saved.expires = Date.now() - 1
  error(await api.ask('index/query/group', { searchId: searches.at(-1), sessionId: 'source' }, peer), 'stale-result')
})
