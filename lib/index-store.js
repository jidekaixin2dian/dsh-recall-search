import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { RecallError } from './contract.js'
import { addGrams, normalizeText, postingTokens } from './search-text.js'
import { searchPlan } from './search.js'

/** @typedef {import('./indexer.js').IndexedSession} IndexedSession */
/** @typedef {import('./search.js').Candidate} Candidate */
/** @typedef {import('./contract.js').Query} Query */
/** @typedef {import('node:sqlite').SQLInputValue} SQLInput */
/** @typedef {import('node:sqlite').SQLOutputValue} SQLOutput */
/** @typedef {Record<string,SQLOutput>} SQLRow */
/** @typedef {{cwd:string|null,workspaceId:string|null,workspaceTitle:string|null,sessions:number,newest:number|null}} Facet */
/** @typedef {{time:number,reconcile:boolean,generation:string,checkpoint:number,coverage:import('./contract.js').Coverage}} Publication */

export const SCHEMA_VERSION = 1
export const MAX_CANDIDATES = 500
const MAX_CANDIDATE_BYTES = 12 * 1024 * 1024
const APP_ID = 0x44534852
const SCHEMA = `
  CREATE TABLE sessions (
    session_id TEXT PRIMARY KEY,
    profile_key TEXT NOT NULL,
    identity TEXT NOT NULL,
    cwd TEXT, workspace_id TEXT, workspace_title TEXT,
    title TEXT, title_time INTEGER, title_revision INTEGER,
    created_at INTEGER, live INTEGER NOT NULL,
    source_revision TEXT, stamp TEXT NOT NULL,
    tombstoned INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX sessions_scope ON sessions(profile_key, tombstoned, cwd, session_id);
  CREATE TABLE documents (
    id INTEGER PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,
    message_id TEXT, role TEXT, type TEXT NOT NULL,
    time INTEGER, surface TEXT, hash TEXT, projected_bytes INTEGER NOT NULL,
    UNIQUE(session_id, seq)
  ) STRICT;
  CREATE INDEX documents_scope ON documents(session_id, role, time, id);
  CREATE TABLE fields (
    doc_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    field_index INTEGER NOT NULL, raw TEXT NOT NULL, normalized TEXT NOT NULL, field_length INTEGER NOT NULL,
    PRIMARY KEY(doc_id, field_index)
  ) WITHOUT ROWID, STRICT;
  CREATE TABLE chunks (
    doc_id INTEGER NOT NULL, field_index INTEGER NOT NULL,
    start INTEGER NOT NULL, end INTEGER NOT NULL, raw TEXT NOT NULL,
    PRIMARY KEY(doc_id, field_index, start),
    FOREIGN KEY(doc_id, field_index) REFERENCES fields(doc_id, field_index) ON DELETE CASCADE
  ) WITHOUT ROWID, STRICT;
  CREATE VIRTUAL TABLE postings USING fts5(tokens, tokenize='ascii', detail=none, columnsize=0);
  CREATE TABLE sync_state (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), profile_key TEXT NOT NULL,
    last_build_at INTEGER, last_reconcile_at INTEGER, generation TEXT, checkpoint INTEGER,
    coverage TEXT NOT NULL DEFAULT 'none' CHECK(coverage IN ('none','partial','complete'))
  ) STRICT;
`

/** @param {DatabaseSync} db */
function schemaOf(db) {
  return JSON.stringify(db.prepare('SELECT name, type, tbl_name, sql FROM sqlite_schema ORDER BY name').all())
}

let expectedSchema = ''
function schemaSignature() {
  if (expectedSchema) return expectedSchema
  const db = new DatabaseSync(':memory:')
  try {
    db.exec(SCHEMA)
    expectedSchema = schemaOf(db)
    return expectedSchema
  } finally {
    db.close()
  }
}

/** @param {unknown} fault */
export function databaseFault(fault) {
  if (fault instanceof RecallError) return { kind: fault.kind, corrupt: fault.kind === 'index-degraded' }
  const code = fault && typeof fault === 'object' && 'errcode' in fault && typeof fault.errcode === 'number' ? fault.errcode & 255 : 0
  if (code === 11 || code === 26) return { kind: /** @type {const} */ ('index-degraded'), corrupt: true }
  // BUSY, LOCKED, READONLY, FULL, IOERR and other I/O faults are not evidence of corruption.
  return { kind: /** @type {const} */ ('index-unavailable'), corrupt: false }
}

/** @param {string|null} value */
function revisionDigest(value) {
  return value === null ? null : createHash('sha256').update(value).digest('hex')
}

/** @param {string} raw */
function* chunksOf(raw) {
  const points = [...raw]
  const width = 1024
  const stride = width - 255
  let start = 0
  for (let i = 0; i < points.length; i += stride) {
    const text = points.slice(i, i + width).join('')
    yield { start, end: start + text.length, text }
    if (i + width >= points.length) break
    for (let p = i; p < i + stride; p += 1) start += points[p].length
  }
}

export class IndexStore {
  /** @param {string} file @param {string} profileKey @param {{fresh?:boolean,memory?:boolean}} [options] */
  constructor(file, profileKey, { fresh = false, memory = false } = {}) {
    this.profileKey = profileKey
    this.deadline = Infinity
    this.db = new DatabaseSync(file, { allowExtension: false, enableDoubleQuotedStringLiterals: false })
    try {
      this.db.exec('PRAGMA busy_timeout=80; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY;')
      if (fresh || memory) {
        this.db.exec(`BEGIN; ${SCHEMA} PRAGMA application_id=${APP_ID}; PRAGMA user_version=${SCHEMA_VERSION};`)
        this.db.prepare('INSERT INTO sync_state (singleton, profile_key) VALUES (1, ?)').run(profileKey)
        this.db.exec('COMMIT')
      } else {
        const meta = this.db.prepare('PRAGMA application_id').get()
        const version = this.db.prepare('PRAGMA user_version').get()
        if (meta?.application_id !== APP_ID || version?.user_version !== SCHEMA_VERSION ||
            schemaOf(this.db) !== schemaSignature()) throw new RecallError('index-degraded')
        if (this.db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') throw new RecallError('index-degraded')
        if (this.db.prepare('SELECT profile_key FROM sync_state WHERE singleton=1').get()?.profile_key !== profileKey ||
            this.db.prepare('SELECT 1 AS invalid FROM sessions WHERE profile_key <> ? LIMIT 1').get(profileKey)) {
          throw new RecallError('storage-unsafe')
        }
      }
      if (!memory && this.db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode !== 'wal') {
        throw new RecallError('index-unavailable')
      }
      this.db.exec('PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;')
      this.db.function('recall_budget', () => {
        if (Date.now() >= this.deadline) throw new RecallError('timeout')
        return 1
      })
    } catch (fault) {
      this.db.close()
      throw fault
    }
  }

  /** @template T @param {()=>T} doWrite @param {()=>void} guard @param {()=>void} [commitGuard] */
  transaction(doWrite, guard, commitGuard = guard) {
    guard()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = doWrite()
      commitGuard()
      this.db.exec('COMMIT')
      return result
    } catch (fault) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      throw fault
    }
  }

  /** @param {IndexedSession[]} batch @param {string[]} removed @param {()=>void} guard */
  sync(batch, removed, guard) {
    const existing = this.db.prepare('SELECT stamp, tombstoned FROM sessions WHERE profile_key=? AND session_id=?')
    const revision = this.db.prepare('UPDATE sessions SET source_revision=? WHERE profile_key=? AND session_id=?')
    const deletePostings = this.db.prepare('DELETE FROM postings WHERE rowid IN (SELECT id FROM documents WHERE session_id=?)')
    const deleteDocs = this.db.prepare('DELETE FROM documents WHERE session_id=?')
    const tombstone = this.db.prepare(`UPDATE sessions SET tombstoned=1, title=NULL, cwd=NULL, workspace_id=NULL,
      workspace_title=NULL, source_revision=NULL, title_revision=NULL, title_time=NULL, stamp='' WHERE profile_key=? AND session_id=?`)
    const session = this.db.prepare(`INSERT INTO sessions
      (session_id,profile_key,identity,cwd,workspace_id,workspace_title,title,title_time,title_revision,created_at,live,source_revision,stamp,tombstoned)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,0) ON CONFLICT(session_id) DO UPDATE SET identity=excluded.identity,
      cwd=excluded.cwd,workspace_id=excluded.workspace_id,workspace_title=excluded.workspace_title,title=excluded.title,
      title_time=excluded.title_time,title_revision=excluded.title_revision,created_at=excluded.created_at,live=excluded.live,
      source_revision=excluded.source_revision,stamp=excluded.stamp,tombstoned=0`)
    const doc = this.db.prepare(`INSERT INTO documents
      (session_id,seq,message_id,role,type,time,surface,hash,projected_bytes) VALUES (?,?,?,?,?,?,?,?,?)`)
    const insertField = this.db.prepare('INSERT INTO fields (doc_id,field_index,raw,normalized,field_length) VALUES (?,?,?,?,?)')
    const insertChunk = this.db.prepare('INSERT INTO chunks (doc_id,field_index,start,end,raw) VALUES (?,?,?,?,?)')
    const posting = this.db.prepare('INSERT INTO postings (rowid,tokens) VALUES (?,?)')
    return this.transaction(() => {
      let changed = false
      for (const id of removed) {
        guard()
        if (tombstone.run(this.profileKey, id).changes) {
          deletePostings.run(id)
          deleteDocs.run(id)
          changed = true
        }
      }
      for (const value of batch) {
        guard()
        const { meta, identity } = value.source
        const id = meta.sessionId
        const stamp = createHash('sha256').update(JSON.stringify([
          meta, identity, value.titleTime, value.titleRevision, value.partial, value.documents.map(document => document.hash),
        ])).digest('hex')
        const sourceRevision = revisionDigest(value.revision)
        const old = existing.get(this.profileKey, id)
        if (old?.stamp === stamp && old.tombstoned === 0) {
          revision.run(sourceRevision, this.profileKey, id)
          continue
        }
        deletePostings.run(id)
        deleteDocs.run(id)
        session.run(id, this.profileKey, identity, meta.cwd, meta.workspaceId, meta.workspaceTitle, meta.title,
          value.titleTime, value.titleRevision, meta.createdAt, Number(meta.live), sourceRevision, stamp)
        for (const message of value.documents) {
          guard()
          const key = doc.run(id, message.seq, message.messageId, message.role, message.type, message.time,
            message.surface, message.hash, message.fields.reduce((size, field) => size + Buffer.byteLength(field.raw), 0)).lastInsertRowid
          const grams = new Set()
          for (const field of message.fields) {
            const normalized = normalizeText(field.raw).text
            insertField.run(key, field.index, field.raw, normalized, field.length)
            for (const chunk of chunksOf(field.raw)) {
              guard()
              insertChunk.run(key, field.index, chunk.start, chunk.end, chunk.text)
              addGrams(grams, chunk.text)
            }
            if (normalized !== field.raw) addGrams(grams, normalized)
          }
          if (grams.size) posting.run(key, postingTokens(grams))
        }
        changed = true
      }
      return changed
    }, guard)
  }

  /** @param {Publication} publication @param {()=>void} guard @param {()=>void} [commitGuard] */
  finish({ time, reconcile, generation, checkpoint, coverage }, guard, commitGuard) {
    this.transaction(() => this.db.prepare(`UPDATE sync_state SET last_build_at=?,
      last_reconcile_at=CASE WHEN ? THEN ? ELSE last_reconcile_at END,
      generation=?, checkpoint=?, coverage=? WHERE singleton=1`)
      .run(time, Number(reconcile), time, generation, checkpoint, coverage), guard, commitGuard)
  }

  catalog() {
    return this.db.prepare('SELECT session_id FROM sessions WHERE profile_key=? AND tombstoned=0').all(this.profileKey)
      .map(row => String(row.session_id))
  }

  /** @param {string[]} ids @param {number} deadline */
  stats(ids, deadline) {
    this.deadline = deadline
    const row = this.db.prepare(`SELECT count(*) AS sessions,
      coalesce(sum((SELECT count(*) FROM documents d WHERE d.session_id=s.session_id AND d.seq>=0)),0) AS messages
      FROM sessions s WHERE recall_budget() AND s.profile_key=? AND s.tombstoned=0
      AND s.session_id IN (SELECT value FROM json_each(?))`).get(this.profileKey, JSON.stringify(ids))
    const sync = this.db.prepare('SELECT last_build_at, last_reconcile_at FROM sync_state WHERE singleton=1').get()
    return { sessions: Number(row?.sessions ?? 0), messages: Number(row?.messages ?? 0),
      lastBuildAt: nullableNumber(sync?.last_build_at), lastReconcileAt: nullableNumber(sync?.last_reconcile_at) }
  }

  /** @param {string[]} ids @param {number} offset @param {number} limit @param {number} deadline */
  facets(ids, offset, limit, deadline) {
    this.deadline = deadline
    const scope = `s.profile_key=? AND s.tombstoned=0 AND s.session_id IN (SELECT value FROM json_each(?)) AND recall_budget()`
    const params = [this.profileKey, JSON.stringify(ids)]
    const raw = this.db.prepare(`SELECT s.cwd, s.workspace_id, s.workspace_title, count(*) AS sessions,
      max((SELECT max(time) FROM documents d WHERE d.session_id=s.session_id)) AS newest
      FROM sessions s WHERE ${scope} GROUP BY s.cwd,s.workspace_id,s.workspace_title
      ORDER BY newest DESC NULLS LAST, s.cwd ASC NULLS LAST, s.workspace_id ASC
      LIMIT ? OFFSET ?`).all(...params, limit + 1, offset)
    const roleCounts = this.db.prepare(`SELECT d.role, count(*) AS count FROM documents d JOIN sessions s
      ON d.session_id=s.session_id WHERE ${scope} AND d.seq>=0 GROUP BY d.role`).all(...params)
    const roles = ['user', 'assistant'].map(role => ({ role, messages: Number(roleCounts.find(item => item.role === role)?.count ?? 0) }))
    /** @type {Facet[]} */
    const workspaces = raw.slice(0, limit).map(row => ({ cwd: nullableString(row.cwd), workspaceId: nullableString(row.workspace_id),
      workspaceTitle: nullableString(row.workspace_title), sessions: Number(row.sessions), newest: nullableNumber(row.newest) }))
    const total = this.db.prepare(`SELECT count(*) AS n FROM (SELECT 1 FROM sessions s
      WHERE ${scope} GROUP BY s.cwd,s.workspace_id,s.workspace_title)`).get(...params)?.n
    const hasMore = raw.length > limit
    return { workspaces, roles, loaded: Math.min(Number(total), offset + workspaces.length),
      hasMore, nextOffset: hasMore ? offset + workspaces.length : null }
  }

  /** @param {string} id @param {number} seq @param {string} identity */
  baseline(id, seq, identity) {
    const row = this.db.prepare(`SELECT d.hash FROM documents d JOIN sessions s ON s.session_id=d.session_id
      WHERE d.session_id=? AND d.seq=? AND s.identity=? AND s.profile_key=? AND s.tombstoned=0`)
      .get(id, seq, identity, this.profileKey)
    return nullableString(row?.hash)
  }

  /** @param {string[]} ids @param {Query} query @param {number} deadline */
  candidates(ids, query, deadline) {
    this.deadline = deadline
    /** @type {Candidate[]} */
    const candidates = []
    if (!ids.length) return { candidates, candidateCapped: false }
    const plan = searchPlan(query)
    /** @type {SQLInput[]} */
    const params = [this.profileKey, JSON.stringify(ids)]
    const where = ['recall_budget()', 's.profile_key=?', 's.tombstoned=0', 's.session_id IN (SELECT value FROM json_each(?))']
    if (query.cwd !== undefined) { where.push('s.cwd IS ?'); params.push(query.cwd) }
    if (query.field === 'title') where.push('d.seq=-1')
    else if (query.field) where.push('d.seq>=0')
    // Postings cover a whole document. Restrict both scoring passes and the
    // worker projection so another field cannot win or consume a candidate.
    const fieldScope = query.field === 'text' ? ' AND field_index=-1'
      : query.field === 'attachment' ? ' AND field_index>=0' : ''
    if (query.roles) { where.push('d.role IN (SELECT value FROM json_each(?))'); params.push(JSON.stringify(query.roles)) }
    if (query.since !== undefined) { where.push('d.time>=?'); params.push(query.since) }
    if (query.until !== undefined) { where.push('d.time<=?'); params.push(query.until) }
    const scope = `FROM postings
      JOIN documents d ON d.id=postings.rowid JOIN sessions s ON s.session_id=d.session_id
      WHERE postings MATCH ? AND ${where.join(' AND ')}`
    const order = `ORDER BY tier, (seq=-1) DESC, (cwd=?) IS TRUE DESC,
      time DESC NULLS LAST, doc_session ASC, seq ASC LIMIT ${MAX_CANDIDATES + 1}`
    const current = query.currentCwd ?? null
    const shortlist = 'd.id, d.session_id AS doc_session, d.seq, d.time, s.cwd'
    // A full literal page is already the globally highest tier. Avoid
    // calculating approximate evidence for a large, very common exact query.
    let ranked = this.db.prepare(`SELECT ${shortlist}, 0 AS tier ${scope}
      AND EXISTS(SELECT 1 FROM chunks c WHERE c.doc_id=d.id${fieldScope} AND instr(c.raw,?)>0) ${order}`)
      .all(plan.exact, ...params, plan.raw, current)
    if (plan.mode !== 'exact' && ranked.length <= MAX_CANDIDATES) {
      const literalTerms = plan.terms.length > 1 || plan.terms[0] !== plan.phrase ? plan.terms : []
      const bindTerms = literalTerms.map((value, index) => [`$term${index}`, value])
      const bindEvidence = plan.evidence.map((value, index) => [`$gram${index}`, value])
      /** @param {string[][]} bindings */
      const covered = bindings => bindings.map(([key]) => `(instr(f.normalized,${key})>0)`).join(' + ') || '0'
      const literalCount = covered(bindTerms)
      const termBands = literalTerms.length
        ? `WHEN (${literalCount}) = ${literalTerms.length} THEN 200
          WHEN (${literalCount}) >= ${Math.ceil(literalTerms.length / 2)} THEN ${300 + literalTerms.length} - (${literalCount})`
        : ''
      // Sort verified literal tiers ahead of approximate candidates before taking
      // the cap. Give near matches more shared n-grams than incidental seed
      // matches. The ranking worker always verifies actual edit distance.
      /** @param {boolean} withEdits */
      const scoreRows = withEdits => {
        const match = withEdits ? plan.anchors : plan.literal
        const bindings = Object.fromEntries(withEdits ? [...bindTerms, ...bindEvidence] : bindTerms)
        // An FTS seed may be present only in the excluded body or filename.
        // A valid edit window must retain at least one intact seed here.
        let approximate = withEdits ? `499 - (${covered(bindEvidence)})` : '500'
        if (withEdits && fieldScope) {
          bindings.$seeds = JSON.stringify(plan.seeds)
          approximate = `CASE WHEN EXISTS (SELECT 1 FROM json_each($seeds)
            WHERE instr(f.normalized,value)>0) THEN ${approximate} ELSE 500 END`
        }
        return this.db.prepare(`WITH scored AS MATERIALIZED (
          SELECT ${shortlist}, (SELECT min(CASE WHEN instr(f.raw,?)>0 THEN 0
            WHEN instr(f.normalized,?)>0 THEN 100
            ${termBands}
            ELSE ${approximate} END) FROM fields f WHERE f.doc_id=d.id${fieldScope}) AS tier
          ${scope}) SELECT * FROM scored WHERE tier<500 ${order}`)
          .all(bindings, plan.raw, plan.phrase, match.join(' OR '), ...params, current)
      }
      ranked = scoreRows(false)
      if (plan.seeds.length && ranked.length <= MAX_CANDIDATES) ranked = scoreRows(true)
    }
    const projected = fieldScope
      ? `(SELECT sum(octet_length(raw)) FROM fields WHERE doc_id=d.id${fieldScope})`
      : 'd.projected_bytes'
    const docs = this.db.prepare(`SELECT d.*, s.*, ${projected} AS selected_bytes
      FROM documents d JOIN sessions s ON s.session_id=d.session_id
      WHERE d.id IN (SELECT value FROM json_each(?)) AND recall_budget()`)
      .all(JSON.stringify(ranked.slice(0, MAX_CANDIDATES).map(row => row.id)))
    const byRankedId = new Map(docs.map(row => [row.id, row]))
    let available = MAX_CANDIDATE_BYTES
    const selected = []
    for (const rank of ranked.slice(0, MAX_CANDIDATES)) {
      const row = byRankedId.get(rank.id)
      if (!row) continue
      available -= Number(row.selected_bytes) + (typeof row.title === 'string' ? Buffer.byteLength(row.title) : 0)
      if (available < 0) break
      selected.push(row)
    }
    const keys = JSON.stringify(selected.map(row => row.id))
    const fields = this.db.prepare(`SELECT doc_id,field_index,raw,field_length FROM fields
      WHERE doc_id IN (SELECT value FROM json_each(?))${fieldScope} AND recall_budget() ORDER BY doc_id,field_index`).all(keys)
    /** @type {Map<number, Candidate['fields']>} */
    const byId = new Map()
    for (const field of fields) {
      const id = Number(field.doc_id)
      const values = byId.get(id) ?? []
      values.push({ index: Number(field.field_index), raw: String(field.raw), length: Number(field.field_length) })
      byId.set(id, values)
    }
    for (const row of selected) {
      const sessionId = String(row.session_id)
      candidates.push({
        fields: byId.get(Number(row.id)) ?? [],
        session: { sessionId, title: nullableString(row.title), cwd: nullableString(row.cwd),
          workspaceId: nullableString(row.workspace_id), workspaceTitle: nullableString(row.workspace_title),
          createdAt: nullableNumber(row.created_at), live: row.live === 1 },
        titleTime: nullableNumber(row.title_time), seq: Number(row.seq), messageId: nullableString(row.message_id),
        role: /** @type {Candidate['role']} */ (row.role), type: /** @type {Candidate['type']} */ (row.type),
        surface: /** @type {Candidate['surface']} */ (row.surface), time: nullableNumber(row.time),
      })
    }
    return { candidates, candidateCapped: ranked.length > selected.length }
  }

  checkpoint() {
    const row = this.db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()
    if (row?.busy !== 0 || row.log !== 0 || row.checkpointed !== 0) throw new RecallError('clear-failed')
  }

  /** @param {()=>void} guard */
  wipe(guard) {
    this.transaction(() => this.db.exec(`DELETE FROM postings; DELETE FROM sessions;
      UPDATE sync_state SET last_build_at=NULL,last_reconcile_at=NULL,generation=NULL,checkpoint=NULL,coverage='none'
      WHERE singleton=1;`), guard)
  }

  close() { this.db.close() }
}

/** @param {SQLOutput|undefined} value */
function nullableString(value) { return typeof value === 'string' ? value : null }
/** @param {SQLOutput|undefined} value */
function nullableNumber(value) { return typeof value === 'number' ? value : null }
