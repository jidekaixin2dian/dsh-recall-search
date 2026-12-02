import { QUOTE_BYTES, QUOTE_CHARS, RecallError } from './contract.js'
import { eventPosition, requireMessage } from './indexer.js'
import { boundedSlice, scalarBoundary } from './search-text.js'
import { foldTitle, messageMeta, messageOf, sourceHash, surfacesOf } from './session-source.js'

/** @typedef {import('./index-lifecycle.js').IndexLifecycle} IndexLifecycle */
/** @typedef {import('./session-source.js').SourceRecord} SourceRecord */
/** @typedef {import('./session-source.js').FullMessage} FullMessage */
/** @typedef {import('./session-source.js').Observation} Observation */
/** @typedef {import('./contract.js').Preview} Preview */
/** @typedef {import('./contract.js').Quote} Quote */

/** @param {FullMessage} part @param {number} start @param {boolean} adjacent */
function previewPart(part, start, adjacent) {
  if (!scalarBoundary(part.text, start)) throw new RecallError('bad-range')
  const text = boundedSlice(part.text, adjacent ? 1024 : 16_384, adjacent ? 4096 : 65_536, start)
  return {
    ...messageMeta(part), text, start, end: start + text.length, totalUtf16: part.text.length,
    hash: sourceHash(part), attachments: part.attachments.slice(0, 32), attachmentsCapped: part.attachments.length > 32,
  }
}

/** @param {IndexLifecycle} lifecycle @param {Preview|Quote} request @param {AbortSignal} signal */
async function authorizePoint(lifecycle, request, signal) {
  const scope = await lifecycle.authorize(signal)
  lifecycle.assertGeneration(request.generation)
  const entry = scope.records.get(request.sessionId)
  if (!entry) throw new RecallError('source-gone')
  return { entry, generation: lifecycle.generation, version: lifecycle.dirty.get(request.sessionId) }
}

/** @param {IndexLifecycle} lifecycle @param {SourceRecord} prior @param {string} generation @param {number|undefined} version @param {AbortSignal} signal */
async function verifyPoint(lifecycle, prior, generation, version, signal) {
  const scope = await lifecycle.authorize(signal)
  const entry = scope.records.get(prior.meta.sessionId)
  if (entry?.identity !== prior.identity) throw new RecallError('source-gone')
  lifecycle.source.assertVisible(prior.meta.sessionId)
  lifecycle.assertGeneration(generation)
  if (lifecycle.dirty.get(prior.meta.sessionId) !== version) throw new RecallError('stale-result')
}

/** @param {IndexLifecycle} lifecycle @param {SourceRecord} entry @param {Observation} lease @param {AbortSignal} signal */
async function verifyRevision(lifecycle, entry, lease, signal) {
  if (lease.revision !== undefined && lifecycle.source.persistence?.stat && !entry.meta.live) {
    const current = await lifecycle.source.revision(entry, signal)
    if (current?.value !== lease.revision) throw new RecallError('stale-result')
  }
}

/** @param {IndexLifecycle} lifecycle @param {Preview} request @param {AbortSignal} signal */
export async function preview(lifecycle, request, signal) {
  const { entry, generation, version } = await authorizePoint(lifecycle, request, signal)
  const seq = request.seq
  if (seq === null) {
    const title = await lifecycle.source.title(entry, signal)
    await verifyPoint(lifecycle, entry, generation, version, signal)
    return { generation, source: { ...entry.meta, title: title?.title ?? null }, message: null,
      before: [], after: [], contextCapped: { before: false, after: false }, hash: null, surface: null,
      liveVerified: true }
  }
  const result = await lifecycle.source.observe(entry, signal, async lease => {
    const position = eventPosition(lease, seq)
    const surfaces = await surfacesOf(lease.events, signal)
    /** @param {number} i */
    const at = i => {
      const event = lease.events[i]
      return messageOf(request.sessionId, event, surfaces.get(event.seq) ?? 'log-only')
    }
    const part = at(position)
    requireMessage(part)
    const message = previewPart(part, request.textOffset ?? 0, false)
    /** @param {-1|1} step @param {number} count */
    const side = (step, count) => {
      /** @type {ReturnType<typeof previewPart>[]} */
      const items = []
      for (let distance = 1; distance <= 50 && items.length < count; distance += 1) {
        const index = position + step * distance
        if (index < 0 || index >= lease.events.length) break
        const part = at(index)
        if (part) items.push(previewPart(part, 0, true))
      }
      const hasOlder = position + step * 51 >= 0 && position + step * 51 < lease.events.length
      return { items: step < 0 ? items.reverse() : items, capped: items.length < count && hasOlder }
    }
    const before = side(-1, request.before ?? 2)
    const after = side(1, request.after ?? 2)
    await verifyRevision(lifecycle, entry, lease, signal)
    return { source: { ...entry.meta, title: foldTitle(lease.events)?.title ?? null }, message,
      before: before.items, after: after.items, contextCapped: { before: before.capped, after: after.capped },
      hash: message.hash, surface: message.surface, liveVerified: true }
  })
  await verifyPoint(lifecycle, entry, generation, version, signal)
  return { generation, ...result }
}

/** @param {IndexLifecycle} lifecycle @param {Quote} request @param {AbortSignal} signal */
export async function quote(lifecycle, request, signal) {
  const { entry, generation, version } = await authorizePoint(lifecycle, request, signal)
  const result = await lifecycle.source.observe(entry, signal, async lease => {
    const position = eventPosition(lease, request.seq)
    const surfaces = await surfacesOf(lease.events, signal)
    const part = messageOf(request.sessionId, lease.events[position], surfaces.get(request.seq) ?? 'log-only')
    requireMessage(part)
    const hash = sourceHash(part)
    const source = { ...messageMeta(part), title: foldTitle(lease.events)?.title ?? null, cwd: entry.meta.cwd }
    const expected = request.expectedHash ?? await lifecycle.baseline(entry, request.seq)
    await verifyRevision(lifecycle, entry, lease, signal)
    if (!expected) {
      if (!part.text.trim()) throw new RecallError('no-text')
      throw new RecallError('preview-required')
    }
    if (hash !== expected) return { source, hash, unchanged: false, text: null, range: null }
    const start = request.start ?? 0
    const end = request.end ?? part.text.length
    if (!scalarBoundary(part.text, start) || !scalarBoundary(part.text, end)) throw new RecallError('bad-range')
    if (request.start !== undefined && start >= end) throw new RecallError('bad-range')
    const text = part.text.slice(start, end)
    if (!text.trim()) throw new RecallError('no-text')
    let chars = 0
    for (const _point of text) chars += 1
    const bytes = Buffer.byteLength(text)
    if (chars > QUOTE_CHARS || bytes > QUOTE_BYTES) throw new RecallError('quote-too-large', { chars, bytes })
    return { source, hash, unchanged: true, text, range: { start, end } }
  })
  await verifyPoint(lifecycle, entry, generation, version, signal)
  return { generation, ...result }
}
