import { setImmediate as yieldHost } from 'node:timers/promises'
import { checkAbort, RecallError } from './contract.js'
import { boundedSlice } from './search-text.js'
import { foldTitle, messageMeta, messageOf, sourceHash, surfacesOf } from './session-source.js'

/** @typedef {import('./session-source.js').SessionSource} SessionSource */
/** @typedef {import('./session-source.js').SourceRecord} SourceRecord */
/** @typedef {import('./session-source.js').FullMessage} FullMessage */
/** @typedef {import('./session-source.js').Observation} Observation */
/** @typedef {import('./session-source.js').Event} Event */
/** @typedef {{index:number,raw:string,length:number}} Field */
/** @typedef {{seq:number,messageId:string|null,role:import('./contract.js').Role|null,type:string,time:number|null,surface:import('./contract.js').Surface|null,hash:string|null,fields:Field[]}} Document */
/** @typedef {{source:Pick<SourceRecord,'identity'|'meta'>,revision:string|null,titleTime:number|null,titleRevision:number|null,partial:boolean,documents:Document[]}} IndexedSession */

const MAX_FIELD_POINTS = 32_768
const MAX_SESSION_BYTES = 4 * 1024 * 1024
const MAX_MESSAGES = 4096

/** @param {string} raw @param {number} index @param {number} [maxPoints] @returns {Field} */
function field(raw, index, maxPoints = MAX_FIELD_POINTS) {
  return { index, raw: boundedSlice(raw, maxPoints, maxPoints * 4).toWellFormed(), length: raw.length }
}

/** @param {SessionSource} sessionSource @param {SourceRecord} entry @param {AbortSignal} signal @returns {Promise<IndexedSession>} */
export async function indexSession(sessionSource, entry, signal) {
  return sessionSource.observe(entry, signal, async lease => {
    const { events } = lease
    const surfaces = await surfacesOf(events, signal)
    const title = foldTitle(events)
    const display = title ? field(title.title, -1) : null
    let partial = Boolean(display && display.raw !== title?.title)
    /** @type {Document[]} */
    const documents = []
    if (display) documents.push({
      seq: -1, messageId: null, role: null, type: 'session/title', time: title?.updatedAt ?? null,
      surface: null, hash: null, fields: [{ ...display, length: display.raw.length }],
    })
    let retained = display ? Buffer.byteLength(display.raw) : 0
    let messages = 0
    // Prefer recent messages if a particularly large session exceeds its budget.
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (i % 128 === 0 && events.length > 128) await yieldHost()
      checkAbort(signal)
      const event = events[i]
      const part = messageOf(entry.meta.sessionId, event, surfaces.get(event.seq) ?? 'log-only')
      if (!part) continue
      if (messages >= MAX_MESSAGES || retained >= MAX_SESSION_BYTES) {
        partial = true
        break
      }
      const fields = [field(part.text, -1), ...part.attachments.slice(0, 32).map((name, index) => field(name, index, 4096))]
      const size = fields.reduce((sum, value) => sum + Buffer.byteLength(value.raw), 0)
      if (size + retained > MAX_SESSION_BYTES) {
        partial = true
        continue
      }
      partial ||= part.attachments.length > 32 || fields.some(value => value.length !== value.raw.length)
        || !part.text.isWellFormed() || part.attachments.some(name => !name.isWellFormed())
      const meta = messageMeta(part)
      documents.push({ ...meta, hash: sourceHash(part), fields: fields.filter(value => value.raw.length > 0) })
      retained += size
      messages += 1
    }
    checkAbort(signal)
    return {
      source: { identity: entry.identity, meta: { ...entry.meta, title: display?.raw ?? null } },
      revision: typeof lease.revision === 'string' ? lease.revision : null,
      titleTime: title?.updatedAt ?? null, titleRevision: title?.eventSeq ?? null, partial, documents,
    }
  })
}

/** @param {Observation} lease @param {number} seq */
export function eventPosition(lease, seq) {
  const position = lease.events[seq]?.seq === seq ? seq : lease.events.findIndex(event => event.seq === seq)
  if (position < 0) throw new RecallError('source-gone')
  return position
}

/** @param {FullMessage|null} part @returns {asserts part is FullMessage} */
export function requireMessage(part) {
  if (!part) throw new RecallError('source-gone')
}
