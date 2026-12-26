import { setImmediate as yieldHost } from 'node:timers/promises'
import { checkAbort, isBlankQuery, RecallError, sessionId, token } from './contract.js'
import { indexSession } from './indexer.js'
import { sameRevision, sameScope, sameSource, SessionSource } from './session-source.js'
import { CONFIGURED_STORAGE_LOCATION, profileScope, STORAGE_LOCATION } from './storage-path.js'
import { RankWorkers, scheduleSearch, WorkerClient } from './worker-client.js'

/** @typedef {import('./session-source.js').Services} Services */
/** @typedef {import('./session-source.js').Scope} Scope */
/** @typedef {import('./session-source.js').SourceRecord} SourceRecord */
/** @typedef {import('./storage-path.js').ProfileScope} ProfileScope */
/** @typedef {import('./index-worker.js').DiskStatus} DiskStatus */
/** @typedef {import('./index-worker.js').WorkerAPI} WorkerAPI */
/** @typedef {import('./index-worker.js').Destination} Destination */
/** @typedef {import('./indexer.js').IndexedSession} IndexedSession */
/** @typedef {import('./search.js').Group} Group */
/** @typedef {import('./contract.js').Coverage} Coverage */
/** @typedef {import('./contract.js').Build} Build */
/** @typedef {import('./contract.js').BuildRequest} BuildRequest */
/** @typedef {import('./contract.js').CancelRequest} CancelRequest */
/** @typedef {import('./contract.js').ErrorName} ErrorName */
/** @typedef {import('./contract.js').Query} Query */
/** @typedef {import('./contract.js').Expand} Expand */
/** @typedef {import('./contract.js').Facets} Facets */
/** @typedef {import('./contract.js').Peer} Peer */
/** @typedef {{source:SourceRecord,partial:boolean}} Verified */
/** @typedef {{build:Build,abort:AbortController,target:Destination,reconcile:boolean,task:Promise<void>}} Job */
/** @typedef {{conditions:string,generation:string,expires:number,groups:Group[],candidateCapped:boolean}} SearchSnapshot */
/** @typedef {{id:string,version:number,row?:IndexedSession,verified?:Verified,error?:ErrorName}} WorkItem */

const SNAPSHOT_TTL = 60_000
const BATCH = 12
const OBSERVE_PARALLEL = 4
const MAX_AUTO_SESSIONS = 10_000
const JOB_MS = 120_000

/** @param {Query} input */
function queryConditions(input) {
  return JSON.stringify({
    query: input.query, mode: input.mode ?? 'smart', ...(input.cwd !== undefined && { cwd: input.cwd }),
    field: input.field ?? null, roles: input.roles?.toSorted() ?? null, since: input.since ?? null, until: input.until ?? null,
    currentCwd: input.currentCwd ?? null,
  })
}

/** @param {number} count @param {number} offset @param {number} length */
function pagination(count, offset, length) {
  const loaded = Math.min(count, offset + length)
  return { loaded, hasMore: loaded < count, nextOffset: loaded < count ? loaded : null }
}

/** @param {unknown} fault @returns {ErrorName} */
const kindOf = fault => fault instanceof RecallError ? fault.kind : 'internal'

export class IndexLifecycle {
  /** @param {Services} services @param {{reconcileMs?:number,coalesceMs?:number,cacheDirectory?:unknown}} [options] */
  constructor(services, { reconcileMs = 30_000, coalesceMs = 100, cacheDirectory } = {}) {
    this.services = services
    this.cacheDirectory = cacheDirectory
    this.source = new SessionSource(services)
    this.reconcileMs = reconcileMs
    this.coalesceMs = coalesceMs
    this.aborted = new AbortController()
    // The second word arbitrates between a final publish and cancellation.
    this.epoch = new Int32Array(new SharedArrayBuffer(8))
    this.generation = token()
    this.rankers = new RankWorkers()
    /** @type {Promise<void>} */
    this.tail = Promise.resolve()
    /** @type {ProfileScope|null} */
    this.profile = null
    /** @type {WorkerClient|null} */
    this.db = null
    /** @type {DiskStatus} */
    this.disk = { opened: false, paused: false, clearIntent: false, recoveryAttempted: false, reason: null }
    /** @type {Map<string,Verified>} */
    this.verified = new Map()
    /** @type {Scope|null} */
    this.lastScope = null
    /** @type {Set<string>} */
    this.known = new Set()
    /** @type {Map<string,number>} */
    this.dirty = new Map()
    this.dirtyCounter = 0
    this.needsReconcile = false
    this.hasBaseline = false
    this.clearing = false
    this.closing = false
    this.initialized = false
    /** @type {ErrorName|null} */
    this.fault = null
    /** @type {Build|null} */
    this.build = null
    /** @type {Job|null} */
    this.job = null
    /** @type {NodeJS.Timeout|null} */
    this.timer = null
    /** @type {NodeJS.Timeout|null} */
    this.interval = null
    /** @type {WeakMap<Peer,Map<string,SearchSnapshot>>} */
    this.snapshots = new WeakMap()
    /** @type {Promise<void>|null} */
    this.ready = null
    /** @type {Promise<void>|null} */
    this.disposal = null
    /** @type {Promise<{cleared:boolean,paused:boolean}>|null} */
    this.clearTask = null
  }

  start() {
    if (this.ready) return this.ready
    this.ready = this.initialize()
    this.interval = setInterval(() => this.reconcile(), this.reconcileMs).unref()
    return this.ready
  }

  async initialize() {
    try {
      this.profile = profileScope(this.services.get('profileContext'), this.cacheDirectory)
      this.db = new WorkerClient({ role: 'disk', scope: this.profile, epoch: this.epoch })
      this.disk = await this.db.call('initialize', null)
      if (this.disk.opened && !this.disk.reason) this.known = new Set(await this.db.call('catalog', null))
    } catch (fault) {
      this.disk.reason = kindOf(fault)
    }
    this.initialized = true
    this.reconcile()
  }

  assertProfile() {
    const current = profileScope(this.services.get('profileContext'), this.cacheDirectory)
    if (this.profile && current.key !== this.profile.key) {
      this.invalidate()
      throw new RecallError('index-unavailable')
    }
    return current
  }

  /** @param {string} [generation] */
  invalidate(generation = token()) {
    this.generation = generation
    this.snapshots = new WeakMap()
  }

  /** @param {string|undefined} requested */
  assertGeneration(requested) {
    if (requested !== undefined && requested !== this.generation) throw new RecallError('stale-result')
  }

  /** @param {AbortSignal} signal */
  async authorize(signal) {
    checkAbort(signal)
    this.assertProfile()
    const scope = await this.source.scope(signal)
    checkAbort(signal)
    this.assertProfile()
    const old = this.lastScope
    if (old && !sameScope(old, scope)) {
      if (old.query !== scope.query) {
        this.verified.clear()
        this.hasBaseline = false
      }
      this.invalidate()
      this.reconcile()
    }
    this.lastScope = scope
    return scope
  }

  /** @param {Scope} scope */
  ids(scope) {
    /** @type {string[]} */
    const ids = []
    for (const [id, element] of scope.records) {
      const proof = this.verified.get(id)
      if (proof && !this.dirty.has(id) && sameSource(proof.source, element) && element.revision !== null && element.readOnly !== false &&
          sameRevision(proof.source.revision, element.revision)) ids.push(id)
    }
    return ids
  }

  /** @param {Scope} scope @param {string[]} ids @returns {Coverage} */
  coverage(scope, ids) {
    if (!this.hasBaseline && !ids.length) return 'none'
    if (this.scopeIncomplete(scope) || ids.length !== scope.records.size || ids.some(id => this.verified.get(id)?.partial)) return 'partial'
    return 'complete'
  }

  /** @param {Scope} scope */
  scopeIncomplete(scope) {
    for (const id of this.known) {
      if (!scope.records.has(id) && !scope.excluded.has(id)) return true
    }
    return false
  }

  /** @param {Scope} scope @param {AbortSignal} signal */
  async planRemovals(scope, signal) {
    const missing = [...this.known].filter(id => !scope.records.has(id))
    const removed = []
    for (let offset = 0; offset < missing.length; offset += OBSERVE_PARALLEL) {
      const batch = missing.slice(offset, offset + OBSERVE_PARALLEL)
      const proofs = await Promise.all(batch.map(id => this.source.confirmedGone(id, scope, signal)))
      for (const [index, gone] of proofs.entries()) if (gone) removed.push(batch[index])
    }
    return { removed, unknown: removed.length !== missing.length }
  }

  /** @param {unknown} id */
  markDirty(id) {
    if (!sessionId(id) || this.closing) return
    if (!this.dirty.has(id) && this.verified.has(id)) this.invalidate()
    this.dirty.set(id, ++this.dirtyCounter)
    this.schedule()
  }

  reconcile() {
    if (this.closing) return
    this.needsReconcile = true
    this.schedule()
  }

  schedule() {
    if (!this.initialized || this.timer || this.job || this.clearing || this.closing || this.disk.paused ||
        this.disk.clearIntent || !this.source.query || !this.source.registry) return
    const recovery = this.disk.reason === 'index-degraded' && !this.disk.recoveryAttempted
    if ((!this.disk.opened && !recovery) || this.disk.reason === 'storage-unsafe' ||
        (this.disk.reason === 'index-degraded' && this.disk.recoveryAttempted)) return
    if (!this.needsReconcile && !this.dirty.size && !recovery) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.control(async () => {
        if (this.job || this.clearing || this.closing || this.disk.paused) return
        const trigger = this.build ? 'auto' : 'startup'
        await this.accept(trigger, false)
      }).catch(fault => {
        this.fault = kindOf(fault)
      })
    }, this.coalesceMs).unref()
  }

  /** @template T @param {()=>Promise<T>} action @returns {Promise<T>} */
  control(action) {
    const result = this.tail.then(action)
    this.tail = result.then(() => {}, () => {})
    return result
  }

  /**
   * @template {Exclude<keyof WorkerAPI,'rank'>} O
   * @param {O} op @param {WorkerAPI[O]['input']} input
   * @returns {Promise<WorkerAPI[O]['output']>}
   */
  async call(op, input) {
    if (!this.db) throw new RecallError(this.disk.reason ?? 'index-unavailable')
    try {
      return await this.db.call(op, input)
    } catch (fault) {
      const kind = kindOf(fault)
      if (kind === 'storage-unsafe' || kind === 'index-degraded' || kind === 'index-unavailable') {
        if (this.disk.reason !== kind) this.invalidate()
        this.disk.reason = kind
        if (kind === 'index-degraded') this.schedule()
      }
      throw fault
    }
  }

  /** @param {BuildRequest} request @param {AbortSignal} signal */
  async startBuild(request, signal) {
    await this.start()
    return this.control(async () => {
      checkAbort(signal)
      const build = await this.accept('manual', request.full === true)
      return { accepted: true, build }
    })
  }

  /** @param {Build['trigger']} trigger @param {boolean} full */
  async accept(trigger, full) {
    if (this.closing) throw new RecallError('cancelled')
    this.assertProfile()
    if (this.job || this.clearing) throw new RecallError('index-busy', this.job ? { buildId: this.job.build.id } : {})
    if (this.disk.clearIntent) throw new RecallError('clear-failed')
    if (!this.source.query || !this.source.registry) throw new RecallError('index-unavailable')
    const manual = trigger === 'manual'
    if (manual && this.disk.reason === 'index-unavailable' && !this.disk.opened) {
      this.disk = await this.call('initialize', null)
      if (this.disk.opened) this.known = new Set(await this.call('catalog', null))
    }
    const recovery = !manual && this.disk.reason === 'index-degraded'
    full ||= recovery || (manual && this.disk.reason === 'index-degraded')
    const oldPaused = this.disk.paused
    this.disk = await this.call('buildAllowed', { manual, recovery })
    if (oldPaused !== this.disk.paused) this.invalidate()
    const epoch = Atomics.add(this.epoch, 0, 1) + 1
    Atomics.store(this.epoch, 1, 0)
    /** @type {Build} */
    const build = {
      id: token(), trigger, mode: full ? 'full' : 'incremental', status: 'running',
      startedAt: Date.now(), finishedAt: null, total: null, done: 0, failed: 0, code: null,
    }
    /** @type {Job} */
    const job = {
      build, abort: new AbortController(), target: { epoch, full },
      reconcile: this.needsReconcile || manual || full || !this.hasBaseline, task: Promise.resolve(),
    }
    this.build = build
    this.job = job
    this.fault = null
    this.needsReconcile = false
    job.task = this.run(job)
    return { ...build }
  }

  /** @param {SourceRecord} record @param {boolean} full @param {AbortSignal} signal @returns {Promise<WorkItem>} */
  async prepareItem(record, full, signal) {
    const id = record.meta.sessionId
    const version = this.dirty.get(id) ?? 0
    try {
      if (record.revision === null || record.readOnly === false) throw new RecallError('source-unavailable')
      const revision = record.revision ?? null
      const previous = this.verified.get(id)
      if (!full && !version && revision && previous && sameSource(previous.source, record) &&
          sameRevision(previous.source.revision, revision)) {
        return { id, version, verified: previous }
      }
      const row = await indexSession(this.source, record, signal)
      // Metadata sampled before an observation cannot certify a different cut.
      if (revision && row.revision !== revision.value && this.source.query?.observeSession) {
        throw new RecallError('source-unavailable')
      }
      return { id, version, row, verified: { source: record, partial: row.partial } }
    } catch (fault) {
      checkAbort(signal)
      return { id, version, error: kindOf(fault) }
    }
  }

  /** @param {Job} job @param {Scope} scope @param {string[]} targets @param {Map<string,Verified>} verified @param {Map<string,number>} staged @param {AbortSignal} signal */
  async collect(job, scope, targets, verified, staged, signal) {
    const full = job.target.full
    for (let offset = 0; offset < targets.length; offset += BATCH) {
      checkAbort(signal)
      /** @type {WorkItem[]} */
      const items = []
      const chunk = targets.slice(offset, offset + BATCH)
      for (let start = 0; start < chunk.length; start += OBSERVE_PARALLEL) {
        items.push(...await Promise.all(chunk.slice(start, start + OBSERVE_PARALLEL).map(id => {
          const entry = scope.records.get(id)
          return entry ? this.prepareItem(entry, full, signal) : { id, version: 0, error: /** @type {const} */ ('source-gone') }
        })))
      }
      checkAbort(signal)
      const current = items.filter(item => (this.dirty.get(item.id) ?? 0) === item.version)
      const batch = current.flatMap(item => item.row ? [item.row] : [])
      const changed = batch.length ? await this.call('sync', { ...job.target, batch, removed: [] }) : false
      checkAbort(signal)
      let visibleChange = changed
      for (const { id, version, error, row, verified: good } of items) {
        job.build.done += 1
        if (row && current.some(item => item.id === id) && !full) this.known.add(id)
        if (error || (this.dirty.get(id) ?? 0) !== version || !good) {
          job.build.failed += 1
          visibleChange = verified.delete(id) || visibleChange
          if (error) this.fault ??= error === 'source-gone' ? 'source-unavailable' : error
          if (full && row && current.some(item => item.id === id)) staged.set(id, version)
          continue
        }
        visibleChange ||= !verified.has(id) || Boolean(version)
        verified.set(id, good)
        if (full) staged.set(id, version)
        else if (version) this.dirty.delete(id)
      }
      if (!full && visibleChange) this.invalidate()
      await yieldHost()
    }
  }

  /** @param {Job} job */
  async run(job) {
    const { build, target } = job
    const full = target.full
    const timeout = setTimeout(() => job.abort.abort(new RecallError('timeout')), JOB_MS).unref()
    const signal = AbortSignal.any([job.abort.signal, this.aborted.signal])
    const stage = full ? new Map() : this.verified
    /** @type {Map<string,number>} */
    const staged = new Map()
    try {
      const scope = await this.authorize(signal)
      let targets = job.reconcile ? [...scope.records.keys()] : [...this.dirty.keys()].filter(id => scope.records.has(id))
      const budget = build.trigger === 'manual' ? targets.length : MAX_AUTO_SESSIONS
      if (targets.length > budget && !full) {
        const verified = new Set(this.ids(scope))
        const pending = targets.filter(id => !verified.has(id))
        if (pending.length > budget) this.needsReconcile = true
        targets = [...pending, ...targets.filter(id => verified.has(id))]
      }
      const planned = await this.planRemovals(scope, signal)
      if (planned.unknown) this.fault = 'source-unavailable'
      if (full && planned.unknown) throw new RecallError('source-unavailable')
      const removed = full ? [] : planned.removed
      build.total = Math.min(targets.length, budget) + removed.length
      await this.call('prepare', target)
      checkAbort(signal)
      if (removed.length) {
        for (let offset = 0; offset < removed.length; offset += BATCH) {
          const chunk = removed.slice(offset, offset + BATCH)
          await this.call('sync', { ...target, batch: [], removed: chunk })
          checkAbort(signal)
          for (const id of chunk) {
            this.known.delete(id)
            this.verified.delete(id)
            this.dirty.delete(id)
          }
          build.done += chunk.length
          this.invalidate()
        }
      }
      await this.collect(job, scope, targets.slice(0, budget), stage, staged, signal)
      let after = await this.authorize(signal)
      if (after.query !== scope.query || after.durability !== scope.durability) throw new RecallError('source-unavailable')
      if (full) {
        const catchup = [...after.records.values()].filter(entry => {
          const id = entry.meta.sessionId
          const done = staged.get(id)
          return (done === undefined && (!scope.records.has(id) || this.dirty.has(id))) ||
            (done !== undefined && ((this.dirty.get(id) ?? 0) !== done || !sameSource(stage.get(id)?.source, entry) ||
              entry.revision === null || !sameRevision(stage.get(id)?.source.revision, entry.revision)))
        }).slice(0, MAX_AUTO_SESSIONS)
        if (catchup.length) {
          build.total += catchup.length
          await this.collect(job, after, catchup.map(entry => entry.meta.sessionId), stage, staged, signal)
          after = await this.authorize(signal)
          if (after.query !== scope.query || after.durability !== scope.durability) throw new RecallError('source-unavailable')
        }
        if ((await this.planRemovals(after, signal)).unknown) throw new RecallError('source-unavailable')
        const retract = [...staged.keys()].filter(id => {
          const entry = after.records.get(id)
          return !entry || !sameSource(stage.get(id)?.source, entry) || (this.dirty.get(id) ?? 0) !== staged.get(id) ||
            entry.revision === null || !sameRevision(stage.get(id)?.source.revision, entry.revision)
        })
        for (let offset = 0; offset < retract.length; offset += BATCH) {
          const chunk = retract.slice(offset, offset + BATCH)
          await this.call('sync', { ...target, batch: [], removed: chunk })
          for (const id of chunk) stage.delete(id)
        }
      }
      checkAbort(signal)
      if (!stage.size && after.records.size > 0 && build.failed > 0) {
        throw new RecallError(this.fault ?? 'source-unavailable')
      }
      const covered = full ? [...stage.keys()] : this.ids(after)
      /** @type {Coverage} */
      const publishedCoverage = covered.length === after.records.size &&
        (full || !this.scopeIncomplete(after)) && !covered.some(id => stage.get(id)?.partial) ? 'complete' : 'partial'
      const publishedGeneration = full ? token() : this.generation
      // This records the local checkpoint. Responses still compute coverage
      // from current authority, and the public epoch always rotates on boot.
      const { failedPublish, ...next } = await this.call('publish', {
        ...target, reconcile: job.reconcile, time: Date.now(), generation: publishedGeneration,
        checkpoint: build.done, coverage: publishedCoverage,
      })
      checkAbort(signal)
      this.disk = next
      if (failedPublish) throw new RecallError(failedPublish)
      this.hasBaseline = true
      if (full) {
        this.verified = stage
        this.known = new Set(stage.keys())
        for (const [id, version] of staged) {
          if (stage.has(id) && (this.dirty.get(id) ?? 0) === version && version) this.dirty.delete(id)
        }
        this.invalidate(publishedGeneration)
        if (after.records.size > budget) this.needsReconcile = true
      }
      for (const id of this.dirty.keys()) {
        if (!after.records.has(id) && !this.known.has(id)) this.dirty.delete(id)
      }
      const coverage = this.coverage(after, this.ids(after))
      build.status = build.failed || coverage !== 'complete' ? 'partial' : 'succeeded'
      build.code = this.fault ? `recall/${this.fault}` : null
    } catch (fault) {
      const error = signal.aborted ? kindOf(signal.reason) : kindOf(fault)
      build.status = error === 'cancelled' ? 'cancelled' : 'failed'
      build.code = `recall/${error}`
      if (error !== 'cancelled') this.fault = error
      if (full) {
        try { await this.call('discard', null) } catch { /* Owned shadow is checked again on startup. */ }
      }
    } finally {
      clearTimeout(timeout)
      build.finishedAt = Date.now()
      this.job = null
      // Failed observations retry during the next periodic reconciliation, not
      // a tight loop. Fresh events can still schedule a new incremental build.
      const recovery = this.disk.reason === 'index-degraded' && !this.disk.recoveryAttempted
      if (recovery || (build.status !== 'failed' && build.status !== 'cancelled' && !build.failed)) this.schedule()
    }
  }

  /** @param {Job|null} job */
  seal(job) {
    Atomics.add(this.epoch, 0, 1)
    Atomics.compareExchange(this.epoch, 1, 0, -1)
    this.invalidate()
    if (job) {
      job.build.status = 'cancelling'
      job.abort.abort(new RecallError('cancelled'))
    }
  }

  /** @param {CancelRequest} request @param {AbortSignal} signal */
  async cancel(request, signal) {
    await this.start()
    return this.control(async () => {
      checkAbort(signal)
      this.assertProfile()
      if (request.buildId && request.buildId !== this.build?.id) throw new RecallError('stale-build')
      let job = this.job
      if (job && Atomics.compareExchange(this.epoch, 1, 0, -1) === 1) {
        // The worker already reached the commit point. Observe that terminal
        // result before replying or persisting a separate pause request.
        await job.task
        job = null
      }
      if (job) this.seal(job)
      if (request.pause && !this.disk.paused) {
        await this.call('pause', { clear: false })
        this.disk.paused = true
        this.invalidate()
      } else if (job) {
        // The barrier also drains a commit already executing when the epoch
        // was sealed. No old-generation write follows the acknowledgement.
        await this.call('barrier', null)
      }
      return { cancelRequested: Boolean(job), paused: this.disk.paused, build: this.build ? { ...this.build } : null }
    })
  }

  /** @param {AbortSignal} signal */
  async clear(signal) {
    await this.start()
    const work = await this.control(async () => {
      checkAbort(signal)
      this.assertProfile()
      if (this.clearing) throw new RecallError('index-busy')
      this.clearing = true
      const job = this.job
      this.seal(job)
      this.verified.clear()
      this.hasBaseline = false
      // Return the accepted operation in a wrapper so the control mutex is
      // released while the operation drains. Later mutations see clearing.
      const finished = this.finishClear(job)
      this.clearTask = finished
      return { finished }
    })
    return work.finished
  }

  /** @param {Job|null} job */
  async finishClear(job) {
    try {
      await this.call('pause', { clear: true })
      this.disk.paused = true
      this.disk.clearIntent = true
      await job?.task
      this.disk = await this.call('clear', null)
      this.known.clear()
      this.dirty.clear()
      this.fault = null
      this.invalidate()
      return { cleared: true, paused: true }
    } catch {
      this.disk.paused = true
      this.disk.clearIntent = true
      this.fault = 'clear-failed'
      throw new RecallError('clear-failed')
    } finally {
      this.clearing = false
      this.clearTask = null
    }
  }

  indexReadable() {
    if (this.clearing || this.disk.clearIntent) throw new RecallError('index-unavailable')
    if (this.disk.reason || !this.disk.opened) throw new RecallError(this.disk.reason ?? 'index-unavailable')
  }

  /** @param {AbortSignal} signal @param {number} deadline */
  async stats(signal, deadline) {
    await this.start()
    /** @type {Scope|null} */
    let scope = null
    /** @type {ErrorName|null} */
    let reason = this.disk.reason ?? this.fault
    let counts = { sessions: 0, messages: 0, lastBuildAt: /** @type {number|null} */ (null),
      lastReconcileAt: /** @type {number|null} */ (null), schemaVersion: /** @type {number|null} */ (null),
      bytes: /** @type {number|null} */ (null) }
    /** @type {Coverage} */
    let coverage = 'none'
    try {
      scope = await this.authorize(signal)
      if (this.disk.opened && !this.clearing && !this.disk.reason && !this.disk.clearIntent) {
        const generation = this.generation
        const ids = this.ids(scope)
        const data = await this.call('stats', { ids, deadline })
        scope = await this.authorize(signal)
        if (this.generation !== generation) throw new RecallError('stale-result')
        counts = data
        coverage = this.coverage(scope, ids)
      }
    } catch (fault) {
      checkAbort(signal)
      const kind = kindOf(fault)
      if (kind === 'stale-result') throw fault
      reason ??= kind
      if (kind === 'source-unavailable' || kind === 'index-unavailable' || kind === 'storage-unsafe') scope = null
    }
    reason = this.disk.reason ?? reason
    const unavailable = this.disk.reason === 'index-unavailable' || reason === 'storage-unsafe' ||
      (!scope && reason === 'index-unavailable') ||
      (!this.disk.opened && reason !== 'index-degraded' && !this.disk.clearIntent)
    const state = unavailable ? 'unavailable' : this.clearing ? 'clearing'
      : this.disk.clearIntent || this.disk.reason || (!scope && reason) ? 'degraded'
        : this.disk.paused ? 'paused' : this.job ? 'building' : !this.hasBaseline ? 'unbuilt' : 'ready'
    return { generation: this.generation, contractVersion: 1, state, paused: this.disk.paused, reason: reason ? `recall/${reason}` : null,
      coverage, ...counts, eligibleSessions: scope && !this.scopeIncomplete(scope) ? scope.records.size : null,
      storageLocation: this.profile && reason !== 'storage-unsafe'
        ? this.profile.cacheDirectory === undefined ? STORAGE_LOCATION : CONFIGURED_STORAGE_LOCATION
        : null,
      build: this.build ? { ...this.build } : null }
  }

  /** @param {Facets} request @param {AbortSignal} signal @param {number} deadline */
  async facets(request, signal, deadline) {
    this.indexReadable()
    const scope = await this.authorize(signal)
    this.assertGeneration(request.generation)
    const generation = this.generation
    const ids = this.ids(scope)
    const result = await this.call('facets', { ids, offset: request.offset ?? 0, limit: request.limit ?? 100, deadline })
    await this.authorize(signal)
    this.assertGeneration(generation)
    return { ...result, generation, coverage: this.coverage(scope, ids) }
  }

  /** @param {Peer} peer @param {string} id */
  snapshot(peer, id) {
    const map = this.snapshots.get(peer)
    const value = map?.get(id)
    if (!value || value.expires <= Date.now() || value.generation !== this.generation) {
      map?.delete(id)
      throw new RecallError('stale-result')
    }
    return value
  }

  /** @param {Peer} peer @param {SearchSnapshot} snapshot */
  remember(peer, snapshot) {
    const map = this.snapshots.get(peer) ?? new Map()
    for (const [id, item] of map) {
      if (item.expires <= Date.now()) map.delete(id)
    }
    while (map.size >= 8) map.delete(map.keys().next().value)
    const id = token()
    map.set(id, snapshot)
    this.snapshots.set(peer, map)
    return id
  }

  /** @param {Scope} scope @param {Group[]} groups @param {AbortSignal} signal */
  async verifyResults(scope, groups, signal) {
    for (let offset = 0; offset < groups.length; offset += 8) {
      await Promise.all(groups.slice(offset, offset + 8).map(async group => {
        checkAbort(signal)
        const id = group.sessionId
        const entry = scope.records.get(id)
        if (!entry || this.dirty.has(id)) throw new RecallError('stale-result')
        this.source.assertVisible(id)
        const prior = this.verified.get(id)?.source.revision
        if (prior) {
          let current
          try { current = await this.source.revision(entry, signal) } catch (fault) {
            if (kindOf(fault) !== 'source-gone') throw fault
          }
          if (current?.instance !== prior.instance || current?.value !== prior.value) {
            this.markDirty(id)
            throw new RecallError('stale-result')
          }
        }
      }))
    }
  }

  /** @param {Query} query @param {Peer} peer @param {AbortSignal} signal @param {number} deadline @param {number} started */
  query(query, peer, signal, deadline, started) {
    return scheduleSearch(signal, async () => {
      const scope = await this.authorize(signal)
      const generation = this.generation
      const ids = this.ids(scope)
      const coverage = this.coverage(scope, ids)
      const mode = query.mode ?? 'smart'
      const conditions = queryConditions(query)
      if (isBlankQuery(query.query)) {
        if (query.searchId) throw new RecallError('stale-result')
        return { generation, mode, searchId: null, coverage, items: [], groups: [], loaded: 0,
          hasMore: false, nextOffset: null, candidateCapped: false, elapsedMs: performance.now() - started }
      }
      let searchId = query.searchId
      const offset = query.offset ?? 0
      const limit = query.limit ?? 20
      let snapshot
      if (searchId) {
        snapshot = this.snapshot(peer, searchId)
        if (snapshot.conditions !== conditions) throw new RecallError('stale-result')
      } else {
        this.indexReadable()
        const scopedQuery = query.currentCwd && scope.paths.has(query.currentCwd) ? query : { ...query, currentCwd: null }
        const selection = await this.call('candidates', { ids, query: scopedQuery, deadline })
        const groups = selection.candidates.length
          ? await this.rankers.rank({ query: scopedQuery, rows: selection.candidates, deadline }, signal) : []
        snapshot = { conditions, expires: Date.now() + SNAPSHOT_TTL, generation, groups, candidateCapped: selection.candidateCapped }
      }
      const page = snapshot.groups.slice(offset, offset + limit)
      await this.verifyResults(scope, page, signal)
      await this.authorize(signal)
      this.assertGeneration(generation)
      this.indexReadable()
      searchId ??= this.remember(peer, snapshot)
      const groups = page.map(group => ({ ...group, hits: group.hits.slice(0, 2) }))
      return { generation, mode, searchId, coverage, items: groups.flatMap(group => group.hits), groups,
        ...pagination(snapshot.groups.length, offset, groups.length),
        candidateCapped: snapshot.candidateCapped, elapsedMs: performance.now() - started }
    })
  }

  /** @param {Expand} query @param {Peer} peer @param {AbortSignal} signal @param {number} started */
  expand(query, peer, signal, started) {
    return scheduleSearch(signal, async () => {
      const scope = await this.authorize(signal)
      const snapshot = this.snapshot(peer, query.searchId)
      this.indexReadable()
      const group = snapshot.groups.find(item => item.sessionId === query.sessionId)
      if (!group) throw new RecallError('not-found')
      await this.verifyResults(scope, [group], signal)
      await this.authorize(signal)
      this.assertGeneration(snapshot.generation)
      const offset = query.offset ?? 0
      const items = group.hits.slice(offset, offset + (query.limit ?? 20))
      return { generation: snapshot.generation, searchId: query.searchId, sessionId: query.sessionId, items, totalHits: group.totalHits,
        ...pagination(group.totalHits, offset, items.length), candidateCapped: snapshot.candidateCapped,
        elapsedMs: performance.now() - started }
    })
  }

  /** @param {SourceRecord} entry @param {number} seq */
  async baseline(entry, seq) {
    if (!this.disk.opened || this.clearing || this.disk.reason || this.disk.clearIntent ||
      !sameSource(this.verified.get(entry.meta.sessionId)?.source, entry)) return null
    return this.call('baseline', { id: entry.meta.sessionId, seq, identity: entry.identity })
  }

  dispose() {
    if (this.disposal) return this.disposal
    this.closing = true
    this.aborted.abort(new RecallError('cancelled'))
    this.seal(this.job)
    if (this.timer) clearTimeout(this.timer)
    if (this.interval) clearInterval(this.interval)
    this.disposal = (async () => {
      await this.ready
      await this.tail
      await this.job?.task
      try { await this.clearTask } catch { /* Intent remains durable for startup recovery. */ }
      await this.rankers.close()
      if (this.db) {
        try { await this.db.call('close', null) } catch { /* Worker may already have exited. */ }
        await this.db.close()
      }
    })()
    return this.disposal
  }
}
