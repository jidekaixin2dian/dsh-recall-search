import { createHash } from 'node:crypto'
import { setImmediate as yieldHost } from 'node:timers/promises'
import { checkAbort, RecallError, sessionId, uint } from './contract.js'

/** @typedef {import('./contract.js').Session} Session */
/** @typedef {import('./contract.js').Msg} Msg */
/** @typedef {import('./contract.js').Surface} Surface */
/** @typedef {{id:string,createdAt?:number,cwd?:string,origin?:string,isSeeded?:boolean}} Header */
/** @typedef {{seq:number,type:string,time?:number,data?:unknown,surface?:Surface,surfaceOp?:'append'|{op:'replace',startSeq:number,endSeq:number}}} Event */
/** @typedef {{header:Header,live:boolean,persisted?:boolean,formatStatus?:string}} ListedSession */
/** @typedef {{header:Header,events:readonly Event[],source?:'live'|'prepared',cursor?:number,revision?:string,[Symbol.dispose]?:()=>void}} Observation */
/** @typedef {{title:string,updatedAt:number|null,eventSeq:number|null}} Title */
/** @typedef {{session:Header,title?:{title:string,updatedAt?:number,eventSeq?:number}}} TitleSnapshot */
const original = Symbol.for('cordis.original')
/** @typedef {{identity?:unknown,[original]?:unknown}} ServiceIdentity */
/** @typedef {ServiceIdentity & {listSessions:(signal?:AbortSignal)=>Promise<ListedSession[]>,observeSession?:(id:string,options:{signal:AbortSignal,projectionMode:'none'})=>Promise<Observation>,readSession?:(id:string,signal?:AbortSignal)=>Promise<{session:Header,events:readonly Event[]}>,readTitleSnapshot?:(id:string,signal?:AbortSignal)=>Promise<TitleSnapshot>}} SessionQuery */
/** @typedef {{header:Header,revision?:string,formatStatus?:string,location?:{kind?:string}}} StoredHeader */
/** @typedef {ServiceIdentity & {stat:(id:string,options:{signal:AbortSignal})=>Promise<StoredHeader|undefined>,list?:(options:{signal:AbortSignal})=>Promise<readonly StoredHeader[]>,hasStoredJsonl?:(id:string)=>Promise<boolean>}} Persistence */
/** @typedef {ServiceIdentity & {archivedSessionIds:readonly string[],list:()=>readonly {id:string,path:string,title:string,sessionIds:readonly string[]}[]}} WorkspaceRegistry */
/** @typedef {{get:(key:string)=>unknown}} Services */
/** @typedef {{instance:unknown,value:string}} Revision */
/** @typedef {{header:Header,meta:Session,identity:string,revision?:Revision|null,readOnly?:boolean}} SourceRecord */
/** @typedef {{records:Map<string,SourceRecord>,paths:Set<string>,excluded:Set<string>,query:unknown,durability:unknown}} Scope */
/** @typedef {Msg & {text:string,attachments:string[]}} FullMessage */

/** @param {Header} header */
function headerIdentity(header) {
  return JSON.stringify([header.id, uint(header.createdAt) ? header.createdAt : null, header.origin ?? null,
    header.cwd ?? null, header.isSeeded === true])
}

/** @param {ServiceIdentity|undefined} service */
function serviceIdentity(service) {
  // Cordis returns a new consumer-context proxy from each get(). Only use
  // the original as an identity. Calls still run through the scoped proxy.
  return service?.identity ?? service?.[original] ?? service
}

/** @param {Persistence|undefined} service */
function migratesOnRead(service) {
  const target = service?.[original] ?? service
  return typeof target === 'object' && target?.constructor.name === 'SqliteSessionPersistence'
}

/** @param {Revision|undefined|null} a @param {Revision|undefined|null} b */
export function sameRevision(a, b) {
  return a?.instance === b?.instance && a?.value === b?.value
}

/** @param {SourceRecord|undefined} a @param {SourceRecord} b */
export function sameSource(a, b) {
  return a !== undefined && a.identity === b.identity && a.meta.cwd === b.meta.cwd && a.meta.live === b.meta.live
    && a.meta.workspaceId === b.meta.workspaceId && a.meta.workspaceTitle === b.meta.workspaceTitle
}

/** @param {Set<string>} a @param {Set<string>} b */
function sameSet(a, b) {
  return a.size === b.size && [...a].every(item => b.has(item))
}

/** @param {Scope} a @param {Scope} b */
export function sameScope(a, b) {
  if (a.query !== b.query || a.durability !== b.durability || a.records.size !== b.records.size ||
      !sameSet(a.paths, b.paths) || !sameSet(a.excluded, b.excluded)) return false
  for (const [id, old] of a.records) {
    const current = b.records.get(id)
    if (!current || !sameSource(old, current) || !sameRevision(old.revision, current.revision) ||
        (old.revision === null) !== (current.revision === null) || old.readOnly !== current.readOnly) return false
  }
  return true
}

/** @param {unknown} fault */
function sourceError(fault) {
  if (fault instanceof RecallError) return fault
  if (fault && typeof fault === 'object' && 'code' in fault &&
    (fault.code === 'SESSION_QUERY_SESSION_NOT_FOUND' || fault.code === 'SESSION_QUERY_EVENT_NOT_FOUND')) {
    return new RecallError('source-gone')
  }
  return new RecallError('source-unavailable')
}

/** @param {unknown} value */
function object(value) {
  return value && typeof value === 'object' ? /** @type {Record<string,unknown>} */ (value) : {}
}

/**
 * Alpha.2 observations have already passed the Host log validation. Replay the
 * same positional append/replace operations used by buildSessionEventRecords,
 * without running message projections or touching their contents.
 * @param {readonly Event[]} events
 * @param {AbortSignal} signal
 */
export async function surfacesOf(events, signal) {
  /** @typedef {{before:number|null,after:number|null}} Node */
  /** @type {Map<number,Node>} */
  const current = new Map()
  /** @type {Map<number,Surface>} */
  const surfaces = new Map()
  /** @type {number|null} */
  let tail = null
  for (const [index, event] of events.entries()) {
    if (index && index % 512 === 0) await yieldHost()
    checkAbort(signal)
    const op = event.surfaceOp
    if (op === undefined) {
      if (event.surface === 'current' || event.surface === 'shadowed' || event.surface === 'log-only') {
        surfaces.set(event.seq, event.surface)
      }
      continue
    }
    if (!uint(event.seq) || current.has(event.seq)) throw new RecallError('source-unavailable')
    if (op === 'append') {
      if (tail !== null) {
        const node = current.get(tail)
        if (!node) throw new RecallError('source-unavailable')
        node.after = event.seq
      }
      current.set(event.seq, { before: tail, after: null })
      tail = event.seq
      continue
    }
    const start = current.get(op.startSeq)
    const end = current.get(op.endSeq)
    if (op.op !== 'replace' || !start || !end) throw new RecallError('source-unavailable')
    /** @type {number|null} */
    let seq = op.startSeq
    while (seq !== end.after) {
      /** @type {Node|undefined} */
      const node = seq === null ? undefined : current.get(seq)
      if (seq === null || !node) throw new RecallError('source-unavailable')
      surfaces.set(seq, 'shadowed')
      current.delete(seq)
      seq = node.after
    }
    current.set(event.seq, { before: start.before, after: end.after })
    const predecessor = start.before === null ? undefined : current.get(start.before)
    const successor = end.after === null ? undefined : current.get(end.after)
    if (predecessor) predecessor.after = event.seq
    if (successor) successor.before = event.seq
    else tail = event.seq
  }
  for (const seq of current.keys()) surfaces.set(seq, 'current')
  return surfaces
}

/** @param {readonly Event[]} events @returns {Title|null} */
export function foldTitle(events) {
  const event = events.findLast(item => item.type === 'session/title')
  const title = object(event?.data).title
  return event && typeof title === 'string' && title.length
    ? { title, eventSeq: uint(event.seq) ? event.seq : null, updatedAt: uint(event.time) ? event.time : null }
    : null
}

/** @param {Event|undefined} event */
export function affectsIndex(event) {
  return !event || event.type === 'user/message' || event.type === 'assistant/message' ||
    event.type === 'session/title' || typeof event.surfaceOp === 'object'
}

/** @param {string} id @param {Event} event @param {Surface} surface @returns {FullMessage|null} */
export function messageOf(id, event, surface) {
  const { type, seq } = event
  if (!uint(seq) || (type !== 'user/message' && type !== 'assistant/message')) return null
  const data = object(event.data)
  if (type === 'user/message' && object(data.source).kind !== 'user') return null
  if (type === 'assistant/message' && data.interrupted === true) return null
  const body = type === 'user/message' ? data : object(data.message)
  if (typeof body.id !== 'string' || !body.id || !Array.isArray(body.content)) return null
  /** @type {string[]} */
  const text = []
  /** @type {string[]} */
  const attachments = []
  for (const value of body.content) {
    const block = object(value)
    if (block.type === 'text' && typeof block.text === 'string') {
      text.push(block.text.replace(/\r\n?/gu, '\n'))
    } else if (block.type === 'file' || block.type === 'image') {
      const name = object(block.attachment).name
      if (typeof name === 'string' && name.length) attachments.push(name)
    }
  }
  return {
    sessionId: id, seq, messageId: body.id, type, role: type === 'user/message' ? 'user' : 'assistant',
    time: uint(event.time) ? event.time : null, surface, text: text.join('\n'), attachments,
  }
}

/** @param {FullMessage} part */
export function messageMeta(part) {
  const { sessionId, seq, messageId, role, type, time, surface } = part
  return { sessionId, seq, messageId, role, type, time, surface }
}

/** @param {FullMessage} part */
export function sourceHash(part) {
  return 'sha256:' + createHash('sha256').update(JSON.stringify([
    part.sessionId, part.seq, part.messageId, part.type, part.time, part.surface, part.text, part.attachments,
  ])).digest('hex')
}

export class SessionSource {
  /** @param {Services} services */
  constructor(services) { this.services = services }

  get query() {
    return /** @type {SessionQuery|undefined} */ (this.services.get('sessionQuery'))
  }

  get persistence() {
    return /** @type {Persistence|undefined} */ (this.services.get('sessionPersistence'))
  }

  get registry() {
    return /** @type {WorkspaceRegistry|undefined} */ (this.services.get('workspaceRegistry'))
  }

  /** @param {string} id */
  assertVisible(id) {
    try {
      const registry = this.registry
      if (!registry || !Array.isArray(registry.archivedSessionIds)) throw new RecallError('source-unavailable')
      if (registry.archivedSessionIds.includes(id)) throw new RecallError('source-gone')
    } catch (fault) {
      throw sourceError(fault)
    }
  }

  /** @param {AbortSignal} signal @returns {Promise<Scope>} */
  async scope(signal) {
    const query = this.query
    const registry = this.registry
    const persistence = this.persistence
    if (!query?.listSessions || !registry?.list) throw new RecallError('index-unavailable')
    try {
      checkAbort(signal)
      const listed = await query.listSessions(signal)
      checkAbort(signal)
      const archivedIds = registry.archivedSessionIds
      if (!Array.isArray(listed) || !Array.isArray(archivedIds)) throw new RecallError('source-unavailable')
      const archived = new Set(archivedIds)
      const paths = new Set()
      /** @type {Map<string,Pick<Session,'cwd'|'workspaceId'|'workspaceTitle'>>} */
      const bySession = new Map()
      for (const workspace of registry.list()) {
        const { id, path, title, sessionIds } = workspace
        if (typeof id !== 'string' || typeof path !== 'string' || !Array.isArray(sessionIds)) {
          throw new RecallError('source-unavailable')
        }
        paths.add(path)
        for (const sessionId of sessionIds) {
          if (bySession.has(sessionId) && bySession.get(sessionId)?.workspaceId !== id) {
            throw new RecallError('source-unavailable')
          }
          bySession.set(sessionId, { cwd: path, workspaceId: id, workspaceTitle: typeof title === 'string' ? title : null })
        }
      }
      /** @type {Map<string,SourceRecord>} */
      const records = new Map()
      const seen = new Set()
      const excluded = new Set(archived)
      for (const item of listed) {
        const { header } = item
        const id = header?.id
        if (!sessionId(id) || seen.has(id)) throw new RecallError('source-unavailable')
        seen.add(id)
        if (header.origin === 'subagent' || archived.has(id)) {
          excluded.add(id)
          continue
        }
        const binding = bySession.get(id) ?? { cwd: null, workspaceId: null, workspaceTitle: null }
        const meta = {
          sessionId: id, title: null, ...binding,
          createdAt: uint(header.createdAt) ? header.createdAt : null, live: item.live === true,
        }
        records.set(id, { header, meta, identity: headerIdentity(header) })
      }
      const durability = serviceIdentity(persistence)
      const cold = [...records.values()].filter(entry => !entry.meta.live)
      if (persistence && cold.length) {
        if (persistence.list) {
          const list = await persistence.list({ signal })
          const latest = new Map()
          for (const row of list) {
            if (!sessionId(row.header?.id) || latest.has(row.header.id)) throw new RecallError('source-unavailable')
            latest.set(row.header.id, row)
          }
          for (const record of cold) {
            const row = latest.get(record.meta.sessionId)
            record.revision = row && headerIdentity(row.header) === record.identity && typeof row.revision === 'string'
              ? { instance: durability, value: row.revision } : null
            if (migratesOnRead(persistence)) record.readOnly = row?.formatStatus === 'current' && !row.location
          }
        } else {
          // Test and older read-only service doubles without a batch metadata
          // API still verify the same scope, with bounded metadata concurrency.
          for (let offset = 0; offset < cold.length; offset += 12) {
            await Promise.all(cold.slice(offset, offset + 12).map(async record => {
              try { record.revision = await this.revision(record, signal) } catch {
                checkAbort(signal)
                record.revision = null
              }
            }))
          }
        }
      }
      checkAbort(signal)
      if (serviceIdentity(this.query) !== serviceIdentity(query) || serviceIdentity(this.persistence) !== durability ||
          serviceIdentity(this.registry) !== serviceIdentity(registry)) throw new RecallError('source-unavailable')
      if (cold.length && !sameSet(archived, new Set(registry.archivedSessionIds))) throw new RecallError('stale-result')
      return { records, paths, excluded, query: serviceIdentity(query), durability }
    } catch (fault) {
      checkAbort(signal)
      throw sourceError(fault)
    }
  }

  /** @param {SourceRecord} entry @param {AbortSignal} signal @returns {Promise<Revision|null>} */
  async revision(entry, signal) {
    const persistence = this.persistence
    if (entry.meta.live || !persistence?.stat) return null
    try {
      const row = await persistence.stat(entry.meta.sessionId, { signal })
      checkAbort(signal)
      if (!row || headerIdentity(row.header) !== entry.identity) throw new RecallError('source-gone')
      if (migratesOnRead(persistence) && (row.formatStatus !== 'current' || row.location)) throw new RecallError('source-unavailable')
      return typeof row.revision === 'string' ? { instance: serviceIdentity(persistence), value: row.revision } : null
    } catch (fault) {
      checkAbort(signal)
      throw sourceError(fault)
    }
  }

  /** @param {string} id @param {Scope} snapshot @param {AbortSignal} signal */
  async confirmedGone(id, snapshot, signal) {
    if (snapshot.excluded.has(id)) return true
    const persistence = this.persistence
    if (!persistence || serviceIdentity(persistence) !== snapshot.durability) return false
    const sessions = /** @type {{get?:(key:string)=>unknown}|undefined} */ (this.services.get('sessions'))
    let absent = false
    try {
      if (persistence.hasStoredJsonl) absent = await persistence.hasStoredJsonl(id) === false
      else if (migratesOnRead(persistence)) await persistence.stat(id, { signal })
    } catch (fault) {
      checkAbort(signal)
      // A SQLite routing record distinguishes this explicit miss from a
      // legacy header that stat/list could not parse.
      absent = migratesOnRead(persistence) && fault instanceof Error && fault.name === 'SessionPersistenceNotFoundError'
    }
    checkAbort(signal)
    return absent && !sessions?.get?.(id) && serviceIdentity(this.persistence) === snapshot.durability
      && serviceIdentity(this.query) === snapshot.query
  }

  /** @param {string} id @param {Observation} lease */
  verifyLive(id, lease) {
    if (lease.source !== 'live' || typeof lease.cursor !== 'number') return
    const sessions = /** @type {{get?:(key:string)=>{seq?:number}|undefined}|undefined} */ (this.services.get('sessions'))
    const current = sessions?.get?.(id)
    if (sessions?.get && (!current || (uint(current.seq) && current.seq - 1 !== lease.cursor))) {
      throw new RecallError('stale-result')
    }
  }

  /**
   * Keep the lease until the caller finishes all work on this exact cut.
   * readSession is a raw-log adapter for test doubles with the older shape.
   * @template T
   * @param {SourceRecord} entry
   * @param {AbortSignal} signal
   * @param {(lease:Observation)=>T|Promise<T>} use
   */
  async observe(entry, signal, use) {
    const id = entry.meta.sessionId
    this.assertVisible(id)
    checkAbort(signal)
    const query = this.query
    /** @type {Observation|undefined} */
    let lease
    try {
      if (entry.readOnly === false) throw new RecallError('source-unavailable')
      if (entry.meta.live && migratesOnRead(this.persistence)) {
        const sessions = /** @type {{get?:(key:string)=>unknown}|undefined} */ (this.services.get('sessions'))
        if (!sessions?.get?.(id)) throw new RecallError('source-unavailable')
      }
      if (query?.observeSession) {
        lease = await query.observeSession(id, { signal, projectionMode: 'none' })
      } else if (query?.readSession) {
        const log = await query.readSession(id, signal)
        lease = { header: log.session, events: log.events }
      } else {
        throw new RecallError('index-unavailable')
      }
      checkAbort(signal)
      if (!lease?.header || lease.header.origin === 'subagent' || headerIdentity(lease.header) !== entry.identity) {
        throw new RecallError('source-gone')
      }
      if (!Array.isArray(lease.events)) throw new RecallError('source-unavailable')
      const result = await use(lease)
      checkAbort(signal)
      this.assertVisible(id)
      this.verifyLive(id, lease)
      return result
    } catch (fault) {
      checkAbort(signal)
      throw sourceError(fault)
    } finally {
      lease?.[Symbol.dispose]?.()
    }
  }

  /** @param {SourceRecord} entry @param {AbortSignal} signal */
  async title(entry, signal) {
    if (entry.readOnly === false) throw new RecallError('source-unavailable')
    const query = this.query
    if (query?.observeSession || query?.readSession || !query?.readTitleSnapshot) {
      return this.observe(entry, signal, lease => foldTitle(lease.events))
    }
    try {
      this.assertVisible(entry.meta.sessionId)
      const snapshot = await query.readTitleSnapshot(entry.meta.sessionId, signal)
      checkAbort(signal)
      this.assertVisible(entry.meta.sessionId)
      if (!snapshot?.session || headerIdentity(snapshot.session) !== entry.identity) throw new RecallError('source-gone')
      const title = snapshot.title
      return title && typeof title.title === 'string'
        ? { title: title.title, updatedAt: uint(title.updatedAt) ? title.updatedAt : null, eventSeq: uint(title.eventSeq) ? title.eventSeq : null }
        : null
    } catch (fault) {
      checkAbort(signal)
      throw sourceError(fault)
    }
  }
}
