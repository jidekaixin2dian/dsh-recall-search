import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises'
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { assistant, attachment, deferred, host, human, owner, synthetic, testProfile, text, title } from '../fixtures/corpus.mjs'

const find = selector => globalThis.document.querySelector(selector)
const all = selector => [...globalThis.document.querySelectorAll(selector)]
const hits = () => all('[data-recall-hit]').map(hit => hit.dataset.recallHit)

async function click(selector) {
  const element = find(selector)
  assert(element, `Missing control ${selector}`)
  await act(() => element.click())
}

async function fill(selector, value) {
  const input = find(selector)
  assert(input, `Missing input ${selector}`)
  const { window } = globalThis
  await act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

// Load the shipped client through its DSH slot and RPC boundaries. Only the
// shell and the destination composer are stand-ins. The Host uses real SQLite.
async function openPanel(t, api, lang = 'en') {
  const { window } = new JSDOM(`<html lang="${lang}"><body><main></main></body></html>`, { url: 'http://localhost/' })
  Object.assign(globalThis, { window, document: window.document, HTMLElement: window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(find('main'))
  const slots = new Map()
  const pending = new Set()
  const draft = []
  const peer = owner().peer
  const subscribe = () => () => {}
  const input = {
    actions: { captureInsertion: () => ({ start: 0, end: 0, draftRev: 1 }) },
    state: { getSnapshot: () => ({ phase: 'plain' }), subscribe },
    canInsertReferences: () => true,
    insertQuote: body => { draft.push(body); return true },
  }
  const scope = { get: () => ({ input: { for: () => input } }) }
  const active = { id: 'destination', retainedBy: { mainView: 1 } }
  const ctx = {
    effect: acquire => t.after(acquire()),
    inject() {},
    slots: { inject: (_, register) => register(), register: (slot, component) => slots.set(slot.name, component) },
    sessions: { list: { getSnapshot: () => ({ byId: { destination: active } }), subscribe }, scope: () => scope },
    layout: { panelInfo: { getSnapshot: () => ({ activePanelId: null }), subscribe } },
    connection: { rpc: { call(_channel, endpoint, payload, signal) {
      const response = api.ask(endpoint, payload, peer, signal)
      pending.add(response)
      return response.finally(() => pending.delete(response))
    } } },
  }
  const settle = (debounced = true) => act(async () => {
    if (debounced) await delay(160)
    // The client may dispatch a follow-up RPC from the resolved response.
    do {
      await Promise.all(pending)
      await nextTurn()
    } while (pending.size)
  })
  window.__ModuleLoader__ = { load: ({ factory }) => factory(createRequire(import.meta.url)).apply(ctx) }
  await import(`../../lib/client.js?test=${encodeURIComponent(t.name)}`)
  t.after(async () => {
    await act(() => root.unmount())
    window.close()
    for (const key of ['IS_REACT_ACT_ENVIRONMENT', 'window', 'document', 'HTMLElement']) delete globalThis[key]
  })
  await act(() => root.render(React.createElement(slots.get('shell.overlay'))))
  await click('[data-recall-launcher]')
  await settle(false)
  await click('[data-recall-filter-toggle]')
  return { settle, draft }
}

test('Recall panel filters with the live Host', async t => {
  const originalZone = process.env.TZ
  process.env.TZ = 'America/New_York'
  t.after(() => {
    if (originalZone === undefined) delete process.env.TZ
    else process.env.TZ = originalZone
  })
  const corpus = synthetic(testProfile(t).profile)
  // The first and last instants of a 23-hour day and a 25-hour day, plus
  // adjacent messages just outside the requested local dates.
  const times = [
    '2026-03-08T04:59:59.999Z', '2026-03-08T05:00:00Z', '2026-03-09T03:59:59.999Z', '2026-03-09T04:00:00Z',
    '2026-11-01T03:59:59.999Z', '2026-11-01T04:00:00Z', '2026-11-02T04:59:59.999Z', '2026-11-02T05:00:00Z',
  ]
  times.forEach((time, i) => corpus.add('day-' + i, [human(0, 'Calendar', { time: Date.parse(time) })]))
  const april = Date.parse('2026-04-07T12:00:00Z')
  for (let i = 0; i < 102; i += 1) {
    const id = corpus.add('workspace-' + i, [human(0, '', {
      time: april + i, content: [text('Milestone'), attachment('Checklist.md')],
    })])
    corpus.spaces.push({ id, title: 'Project ' + i, path: '/work/' + i, sessionIds: [id] })
  }
  corpus.add('bundle', [
    ...Array.from({ length: 23 }, (_, i) => human(i, '', {
      time: april + 200 + i, content: [text('Review'), attachment('Checklist.md')],
    })),
    assistant(23, '', { time: april, content: [attachment('Checklist.md')] }),
    human(24, 'Checklist', { time: april }),
    human(25, '', { time: Date.parse(times[0]), content: [attachment('Checklist.md')] }),
  ])
  corpus.add('plan', [
    human(0, '', { content: [text('Quote this sentence.'), attachment('other.txt'), attachment('📁-Plan.md')] }),
    assistant(1, 'Plan in the answer'),
    title(2, 'Plan for release'),
  ])
  const api = host(t, corpus)
  assert.equal((await api.build()).coverage, 'complete')

  await t.test('title search suspends the role, restores it for messages and resets to all fields', async t => {
    const { settle } = await openPanel(t, api)
    await fill('[data-recall-input]', 'Plan')
    await click('[data-recall-role="assistant"]')
    await settle()
    assert.deepEqual(hits(), ['plan:1'])
    await click('[data-recall-field="title"]')
    await settle()
    assert.deepEqual(hits(), ['plan:title'])
    await click('[data-recall-hit]')
    await settle(false)
    assert.equal(find('[data-recall-quote-btn]'), null)
    await click('[data-recall-field="text"]')
    await settle()
    assert.deepEqual(hits(), ['plan:1'])
    assert.equal(find('[data-recall-role="assistant"]').getAttribute('aria-pressed'), 'true')
    await click('[data-recall-reset-filters]')
    await settle()
    assert.deepEqual(hits(), ['plan:1', 'plan:0'])
    await click('[data-recall-role="user"]')
    await settle()
    assert.match(find('[data-recall-group="plan"]').textContent, /Title \+ Attachment/u)
    assert.match(find('[data-recall-group="plan"]').textContent, /1 hit\b/u)
    assert.match(find('[data-recall-status]').textContent, /1 session loaded/u)
  })

  await t.test('custom dates include the whole local day on both daylight-saving transitions', async t => {
    const { settle } = await openPanel(t, api)
    await click('[data-recall-time="custom"]')
    await fill('[data-recall-input]', 'Calendar')
    for (const [day, expected] of [['2026-03-08', ['day-2:0', 'day-1:0']], ['2026-11-01', ['day-6:0', 'day-5:0']]]) {
      await fill('[data-recall-since]', day)
      await fill('[data-recall-until]', day)
      await settle()
      assert.deepEqual(hits(), expected)
      assert(find('[data-recall-status]').textContent.includes(day))
    }
  })

  await t.test('one-sided dates, invalid ranges, stale preview cleanup and reset', async t => {
    const { settle } = await openPanel(t, api, 'zh')
    await fill('[data-recall-input]', 'Calendar')
    await click('[data-recall-time="custom"]')
    assert(globalThis.document.activeElement.matches('[data-recall-since]'))
    assert.equal(find('[role="tablist"]').getAttribute('aria-label'), '匹配模式')
    await settle()
    assert.deepEqual(hits(), [])
    await fill('[data-recall-since]', '1969-12-31')
    await settle()
    assert.deepEqual(hits(), [])
    assert.equal(find('[data-recall-since]').getAttribute('aria-invalid'), 'true')
    assert.match(find('[role="alert"]').textContent, /有效的日期/u)
    await fill('[data-recall-since]', '')
    await fill('[data-recall-until]', '2026-03-07')
    await settle()
    assert.deepEqual(hits(), ['day-0:0'])
    await click('[data-recall-hit]')
    await settle(false)
    assert(find('[data-recall-preview]'))
    await fill('[data-recall-since]', '2026-11-02')
    assert.equal(find('[data-recall-preview]'), null)
    await settle()
    assert.deepEqual(hits(), [])
    assert(find('[role="alert"]'))
    const { window } = globalThis
    await act(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    assert.equal(find('[data-recall-filters]'), null)
    assert(window.document.activeElement.matches('[data-recall-filter-toggle]'))
    await click('[role="alert"] button')
    await fill('[data-recall-until]', '')
    await settle()
    assert.deepEqual(hits(), ['day-7:0'])
    await click('[data-recall-reset-filters]')
    await settle()
    assert.equal(hits().length, 8)
    await click('[data-recall-time="custom"]')
    assert.equal(find('[data-recall-since]').value, '')
  })

  await t.test('date, speaker and field filters persist across group expansion and session pages', async t => {
    const { settle } = await openPanel(t, api)
    await fill('[data-recall-input]', 'Checklist')
    await click('[data-recall-field="attachment"]')
    await click('[data-recall-role="user"]')
    await click('[data-recall-time="custom"]')
    await fill('[data-recall-since]', '2026-04-07')
    await fill('[data-recall-until]', '2026-04-07')
    await settle()
    assert.equal(all('[data-recall-group]').length, 20)
    assert.deepEqual(hits().slice(0, 2), ['bundle:22', 'bundle:21'])
    for (let i = 0; i < 2; i += 1) {
      await click('[data-recall-expand="bundle"]')
      await settle(false)
    }
    await click('[data-recall-load-more]')
    await settle(false)
    assert.equal(all('[data-recall-group]').length, 40)
    assert.deepEqual(hits().filter(id => id.startsWith('bundle:')), Array.from({ length: 23 }, (_, i) => 'bundle:' + (22 - i)))
    await click('[data-recall-field="text"]')
    assert.deepEqual(hits(), [])
    await settle()
    assert.deepEqual(hits(), ['bundle:24'])
  })

  await t.test('older workspaces remain selectable beyond the first 100 facets', async t => {
    const { settle } = await openPanel(t, api)
    await fill('[data-recall-input]', 'Milestone')
    await settle()
    assert.equal(hits().length, 20)
    assert.equal(find('[data-recall-ws-option="/work/0"]'), null)
    await click('[data-recall-more-workspaces]')
    await settle(false)
    assert.equal(all('[data-recall-ws-option]').length, 103)
    assert.equal(find('[data-recall-more-workspaces]'), null)
    const select = find('[data-recall-workspace]')
    await act(() => {
      select.value = '/work/0'
      select.dispatchEvent(new globalThis.window.Event('change', { bubbles: true }))
    })
    await settle()
    assert.deepEqual(hits(), ['workspace-0:0'])
  })

  await t.test('outdated workspace pages reload the first page and discard archived results', async t => {
    const { settle } = await openPanel(t, api)
    await fill('[data-recall-input]', 'Milestone')
    await settle()
    assert(hits().includes('workspace-101:0'))
    corpus.archived.add('workspace-101')
    t.after(() => corpus.archived.delete('workspace-101'))
    await click('[data-recall-more-workspaces]')
    await settle()
    await settle()
    assert.equal(find('[data-recall-ws-option="/work/101"]'), null)
    assert.equal(all('[data-recall-ws-option]').length, 100)
    assert(!hits().includes('workspace-101:0'))
    assert(hits().includes('workspace-100:0'))
  })

  await t.test('a scope change between stats and the first workspace page refreshes the list', async t => {
    t.after(() => corpus.archived.delete('workspace-99'))
    let changed = false
    await openPanel(t, { ask(endpoint, ...args) {
      if (!changed && endpoint === 'index/facets') {
        changed = true
        corpus.archived.add('workspace-99')
      }
      return api.ask(endpoint, ...args)
    } })
    assert(find('[data-recall-ws-option="/work/100"]'))
    assert.equal(find('[data-recall-ws-option="/work/99"]'), null)
  })

  await t.test('repeatedly stale facets stop retrying and allow an explicit reload', async t => {
    let attempts = 0
    const { settle } = await openPanel(t, { async ask(endpoint, ...args) {
      if (endpoint === 'index/facets' && ++attempts <= 2) {
        return { ok: false, error: { code: 'recall/stale-result' } }
      }
      return api.ask(endpoint, ...args)
    } })
    assert.equal(attempts, 2)
    assert.equal(all('[data-recall-ws-option]').length, 0)
    await click('[data-recall-retry-workspaces]')
    await settle(false)
    assert.equal(all('[data-recall-ws-option]').length, 100)
  })

  await t.test('compact workspace buttons include unbound sessions and expose the active filter', async t => {
    const hidden = Array.from({ length: 100 }, (_, i) => 'workspace-' + i)
    for (const id of hidden) corpus.archived.add(id)
    t.after(() => { for (const id of hidden) corpus.archived.delete(id) })
    const { settle } = await openPanel(t, api, 'zh')
    assert.equal(find('[data-recall-workspace]'), null)
    await fill('[data-recall-input]', 'Checklist')
    await click('[data-recall-field="attachment"]')
    await click('button[data-recall-ws-option="/work/101"]')
    await settle()
    assert.deepEqual(hits(), ['workspace-101:0'])
    await click('button[data-recall-ws-option="unbound"]')
    await settle()
    assert.equal(find('[data-recall-ws-option="unbound"]').getAttribute('aria-pressed'), 'true')
    assert.deepEqual(hits(), ['bundle:22', 'bundle:21'])
    assert.match(find('[data-recall-status]').textContent, /未绑定工作区.*附件名/u)
  })

  await t.test('opening a narrow-screen preview collapses filters without dropping the search', async t => {
    const { settle } = await openPanel(t, api)
    const { window } = globalThis
    window.matchMedia = media => ({ media, matches: media === '(max-width: 760px)' })
    await fill('[data-recall-input]', 'Plan')
    await click('[data-recall-field="attachment"]')
    await settle()
    await click('[data-recall-hit]')
    await settle(false)
    assert.equal(find('[data-recall-filter-toggle]').getAttribute('aria-expanded'), 'false')
    assert(find('[data-recall-preview]'))
    await act(() => window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    assert.equal(find('[data-recall-preview]'), null)
    assert.deepEqual(hits(), ['plan:0'])
    await click('[data-recall-filter-toggle]')
    assert.equal(find('[data-recall-field="attachment"]').getAttribute('aria-pressed'), 'true')
  })

  await t.test('a late quote response cannot write to the draft after filters change', async t => {
    const release = deferred()
    const started = deferred()
    const { settle, draft } = await openPanel(t, { async ask(endpoint, ...args) {
      const response = await api.ask(endpoint, ...args)
      if (endpoint === 'quote/resolve') {
        started.resolve(response)
        await release.promise
      }
      return response
    } })
    await fill('[data-recall-input]', 'Plan')
    await click('[data-recall-field="attachment"]')
    await settle()
    await click('[data-recall-hit]')
    await settle(false)
    await click('[data-recall-quote-btn]')
    assert.equal((await started.promise).value.unchanged, true)
    await click('[data-recall-field="title"]')
    release.resolve()
    await settle()
    assert.deepEqual(draft, [])
    assert.deepEqual(hits(), ['plan:title'])
  })

  await t.test('attachment search highlights the matching name but quotes only message text', async t => {
    const { settle, draft } = await openPanel(t, api, 'zh')
    await fill('[data-recall-input]', 'Plan')
    await click('[data-recall-field="attachment"]')
    await settle()
    assert.deepEqual(hits(), ['plan:0'])
    await click('[data-recall-hit]')
    await settle(false)
    assert.equal(find('[data-recall-preview]').textContent, 'Quote this sentence.')
    assert.deepEqual(all('[data-recall-attachments] mark').map(mark => mark.textContent), ['Plan'])
    await click('[data-recall-quote-btn]')
    await settle(false)
    assert.deepEqual(draft, ['Quote this sentence.'])
    corpus.update('plan', [human(0, '', {
      content: [text('Changed body'), attachment('other.txt'), attachment('📁-Next.md')],
    })])
    await click('[data-recall-hit]')
    await settle(false)
    assert.match(find('[data-recall-attachments]').textContent, /Next\.md/u)
    assert.equal(find('[data-recall-attachments] mark'), null)
  })
})
