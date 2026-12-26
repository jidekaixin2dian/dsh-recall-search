import fs from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { parentPort, workerData } from 'node:worker_threads'
import { RecallError } from './contract.js'
import { databaseFault, IndexStore, SCHEMA_VERSION } from './index-store.js'
import { rankCandidates } from './search.js'
import { nativePath, StoragePaths } from './storage-path.js'

/** @typedef {import('./storage-path.js').ProfileScope} ProfileScope */
/** @typedef {import('./storage-path.js').DurableState} DurableState */
/** @typedef {import('./contract.js').ErrorName} ErrorName */
/** @typedef {import('./indexer.js').IndexedSession} IndexedSession */
/** @typedef {import('./search.js').Candidate} Candidate */
/** @typedef {import('./contract.js').Query} Query */
/** @typedef {{opened:boolean,paused:boolean,clearIntent:boolean,recoveryAttempted:boolean,reason:ErrorName|null}} DiskStatus */
/** @typedef {{ids:string[],deadline:number}} ReadScope */
/** @typedef {{epoch:number,full:boolean}} Destination */
/** @typedef {{query:Query,rows:Candidate[],deadline:number,cancelled:Int32Array}} RankRequest */
/** @typedef {{initialize:{input:null,output:DiskStatus}, buildAllowed:{input:{manual:boolean,recovery:boolean},output:DiskStatus},
 * pause:{input:{clear:boolean},output:null}, barrier:{input:null,output:null},
 * catalog:{input:null,output:string[]}, prepare:{input:Destination,output:null},
 * sync:{input:Destination & {batch:IndexedSession[],removed:string[]},output:boolean},
 * publish:{input:Destination & import('./index-store.js').Publication,output:DiskStatus & {failedPublish?:ErrorName}},
 * discard:{input:null,output:null}, clear:{input:null,output:DiskStatus}, close:{input:null,output:null},
 * stats:{input:ReadScope,output:ReturnType<IndexStore['stats']> & {bytes:number,schemaVersion:number}},
 * facets:{input:ReadScope & {offset:number,limit:number},output:ReturnType<IndexStore['facets']>},
 * candidates:{input:ReadScope & {query:Query},output:ReturnType<IndexStore['candidates']>},
 * baseline:{input:{id:string,seq:number,identity:string},output:string|null},
 * rank:{input:RankRequest,output:ReturnType<typeof rankCandidates>}}} WorkerAPI */

const ACTIVE = 'index.sqlite'
const SHADOW = 'shadow.sqlite'

export class IndexDisk {
  /** @param {ProfileScope} scope @param {Int32Array} epoch */
  constructor(scope, epoch) {
    this.scope = scope
    this.epoch = epoch
    /** @type {StoragePaths|null} */
    this.paths = null
    /** @type {DatabaseSync|null} */
    this.lock = null
    /** @type {IndexStore|null} */
    this.active = null
    /** @type {IndexStore|null} */
    this.shadow = null
    /** @type {ErrorName|null} */
    this.reason = null
    /** @type {DurableState} */
    this.state = { paused: false, clearIntent: false, recoveryAttempted: false }
    /** @type {Map<string,string>} */
    this.identity = new Map()
  }

  get storage() {
    if (!this.paths || !this.lock) throw new RecallError(this.reason ?? 'index-unavailable')
    return this.paths
  }

  /** @param {string} name */
  fingerprint(name) {
    const file = this.storage.database(name)
    const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false })
    return stat ? `${stat.dev}:${stat.ino}` : null
  }

  /** @param {boolean} full */
  store(full) {
    if (this.state.clearIntent) throw new RecallError('clear-failed')
    const db = full ? this.shadow : this.active
    const name = full ? SHADOW : ACTIVE
    if (!db || !this.lock) throw new RecallError(this.reason ?? 'index-unavailable')
    if (this.fingerprint(name) !== this.identity.get(name)) throw new RecallError('storage-unsafe')
    return db
  }

  /** @returns {DiskStatus} */
  status() { return { opened: Boolean(this.active), ...this.state, reason: this.reason } }

  initialize() {
    try {
      if (!this.lock) {
        this.paths = new StoragePaths(this.scope)
        this.paths.check(['owner.sqlite', 'owner.sqlite-journal'], true)
        const file = this.paths.file('owner.sqlite')
        if (!fs.existsSync(file)) {
          try { this.paths.create('owner.sqlite', '') } catch (fault) {
            if (!(fault && typeof fault === 'object' && 'code' in fault && fault.code === 'EEXIST')) throw fault
          }
        }
        const lock = new DatabaseSync(nativePath(file), { allowExtension: false })
        try {
          lock.exec('PRAGMA busy_timeout=50; BEGIN EXCLUSIVE;')
          this.paths.check(['owner.sqlite', 'owner.sqlite-journal'])
          this.lock = lock
        } catch (fault) {
          lock.close()
          throw fault
        }
      }
      const storage = this.storage
      this.state = storage.readState()
      this.closeShadow(true)
      if (this.state.clearIntent) {
        try { return this.clear() } catch { this.reason = 'clear-failed' }
        return this.status()
      }
      const active = storage.database(ACTIVE, true)
      if (!fs.existsSync(active) && ['-journal', '-wal', '-shm'].some(suffix => fs.existsSync(storage.file(ACTIVE + suffix)))) {
        throw new RecallError('index-degraded')
      }
      this.active ??= this.open(ACTIVE, !fs.existsSync(active), true)
      this.reason = null
    } catch (fault) {
      this.reason = databaseFault(fault).kind
    }
    return this.status()
  }

  /** @param {string} name @param {boolean} fresh @param {boolean} [audited] */
  open(name, fresh, audited = false) {
    const storage = this.storage
    const file = storage.database(name, !audited)
    if (fresh) storage.create(name, '')
    const pin = this.fingerprint(name)
    if (!pin) throw new RecallError('storage-unsafe')
    const store = new IndexStore(nativePath(file), this.scope.key, { fresh })
    try {
      if (this.fingerprint(name) !== pin) throw new RecallError('storage-unsafe')
      this.identity.set(name, pin)
      return store
    } catch (fault) {
      store.close()
      throw fault
    }
  }

  /** @param {DurableState} next */
  durable(next) {
    this.storage.writeState(next)
    this.state = next
  }

  /** @param {boolean} manual @param {boolean} recovery */
  buildAllowed(manual, recovery) {
    const storage = this.storage
    if (this.state.clearIntent) throw new RecallError('clear-failed')
    if (this.reason === 'storage-unsafe') throw new RecallError('storage-unsafe')
    if (this.state.paused && !manual) throw new RecallError('cancelled')
    storage.database(ACTIVE)
    storage.database(SHADOW)
    if (recovery && this.state.recoveryAttempted) throw new RecallError('index-degraded')
    if (this.state.paused || recovery) this.durable({
      ...this.state, paused: false, recoveryAttempted: this.state.recoveryAttempted || recovery,
    })
    return this.status()
  }

  /** @param {boolean} clear */
  pause(clear) {
    this.durable({ ...this.state, paused: true, clearIntent: clear || this.state.clearIntent })
    return null
  }

  /** @param {number} epoch */
  guard(epoch) {
    if (Atomics.load(this.epoch, 0) !== epoch) throw new RecallError('cancelled')
  }

  /** @param {Destination} target */
  prepare(target) {
    this.guard(target.epoch)
    if (!target.full) {
      this.store(false)
      return null
    }
    this.closeShadow(true)
    this.guard(target.epoch)
    this.shadow = this.open(SHADOW, true)
    this.guard(target.epoch)
    return null
  }

  /** @param {WorkerAPI['sync']['input']} data */
  sync(data) {
    const guard = () => this.guard(data.epoch)
    guard()
    return this.store(data.full).sync(data.batch, data.removed, guard)
  }

  /** @param {WorkerAPI['publish']['input']} data */
  publish(data) {
    const guard = () => this.guard(data.epoch)
    const claim = () => {
      guard()
      if (Atomics.compareExchange(this.epoch, 1, 0, 1) !== 0) throw new RecallError('cancelled')
      guard()
    }
    guard()
    this.store(data.full).finish(data, guard, data.full ? guard : claim)
    if (data.full) {
      const prior = this.identity.get(ACTIVE)
      try {
        this.swap(claim)
      } catch (fault) {
        const { kind } = databaseFault(fault)
        // A busy checkpoint or failed rename can leave a verified old
        // connection available. Fail this build without retiring that view.
        if (prior && this.active && this.identity.get(ACTIVE) === prior && !this.reason &&
            (kind === 'clear-failed' || kind === 'index-unavailable')) {
          return { ...this.status(), failedPublish: /** @type {const} */ ('index-unavailable') }
        }
        throw fault
      }
    }
    if (this.state.recoveryAttempted && data.full) this.durable({ ...this.state, recoveryAttempted: false })
    this.reason = null
    return this.status()
  }

  /** @param {boolean} remove */
  closeShadow(remove) {
    if (this.shadow) {
      this.shadow.close()
      this.shadow = null
    }
    this.identity.delete(SHADOW)
    if (!remove) return
    const paths = this.storage
    if (['', '-wal', '-shm', '-journal'].some(suffix => fs.existsSync(paths.file(SHADOW + suffix)))) {
      paths.removeDatabase(SHADOW)
    } else {
      paths.database(SHADOW)
    }
  }

  /** @param {boolean} [allowCorrupt] */
  closeActive(allowCorrupt = false) {
    const db = this.active
    if (!db) return
    this.storage.database(ACTIVE, true)
    if (this.fingerprint(ACTIVE) !== this.identity.get(ACTIVE)) throw new RecallError('storage-unsafe')
    try {
      db.checkpoint()
    } catch (fault) {
      if (!allowCorrupt || !databaseFault(fault).corrupt) throw fault
    }
    db.close()
    this.active = null
    this.identity.delete(ACTIVE)
  }

  /** @param {()=>void} authorize */
  swap(authorize) {
    const storage = this.storage
    storage.database(SHADOW, true)
    const shadow = this.shadow
    if (!shadow || this.fingerprint(SHADOW) !== this.identity.get(SHADOW)) throw new RecallError('storage-unsafe')
    shadow.checkpoint()
    this.closeShadow(false)
    const previousPin = this.identity.get(ACTIVE)
    let replaced = false
    try {
      this.closeActive(true)
      storage.database(ACTIVE, true)
      // A successful TRUNCATE/close leaves no sidecars. Corrupt, owned
      // remnants are removed before replacing the database they belong to.
      storage.remove(['index.sqlite-wal', 'index.sqlite-shm', 'index.sqlite-journal'], false)
      storage.replace(SHADOW, ACTIVE, authorize)
      replaced = true
      this.active = this.open(ACTIVE, false, true)
    } catch (fault) {
      if (previousPin && !this.active && !replaced) {
        if (this.fingerprint(ACTIVE) !== previousPin) throw new RecallError('storage-unsafe')
        this.active = this.open(ACTIVE, false)
      }
      throw fault
    }
  }

  clear() {
    if (!this.state.clearIntent || !this.state.paused) throw new RecallError('clear-failed')
    try {
      const active = this.storage.database(ACTIVE, true)
      if (!this.active && fs.existsSync(active)) {
        try { this.active = this.open(ACTIVE, false, true) } catch (fault) {
          if (!databaseFault(fault).corrupt) throw fault
        }
      }
      if (this.active) {
        if (this.fingerprint(ACTIVE) !== this.identity.get(ACTIVE)) throw new RecallError('storage-unsafe')
        try {
          this.active.checkpoint()
          this.active.wipe(() => {})
          this.active.checkpoint()
        } catch (fault) {
          if (!databaseFault(fault).corrupt) throw fault
        }
      }
      this.closeShadow(true)
      this.shadow = this.open(SHADOW, true)
      this.swap(() => {})
      this.durable({ paused: true, clearIntent: false, recoveryAttempted: false })
      this.reason = null
      return this.status()
    } catch {
      this.reason = 'clear-failed'
      throw new RecallError('clear-failed')
    }
  }

  close() {
    try {
      this.closeShadow(false)
    } finally {
      try { this.active?.close() } finally {
        this.active = null
        this.lock?.close()
        this.lock = null
      }
    }
    return null
  }
}

/** @param {IndexDisk} disk @param {Exclude<keyof WorkerAPI,'rank'>} op @param {unknown} data */
function diskCall(disk, op, data) {
  switch (op) {
    case 'initialize': return disk.initialize()
    case 'buildAllowed': {
      const input = /** @type {WorkerAPI['buildAllowed']['input']} */ (data)
      return disk.buildAllowed(input.manual, input.recovery)
    }
    case 'pause': return disk.pause(/** @type {WorkerAPI['pause']['input']} */ (data).clear)
    case 'barrier': return null
    case 'catalog': return disk.store(false).catalog()
    case 'prepare': return disk.prepare(/** @type {Destination} */ (data))
    case 'sync': return disk.sync(/** @type {WorkerAPI['sync']['input']} */ (data))
    case 'publish': return disk.publish(/** @type {WorkerAPI['publish']['input']} */ (data))
    case 'discard': disk.closeShadow(true); return null
    case 'clear': return disk.clear()
    case 'close': return disk.close()
    case 'stats': {
      const { ids, deadline } = /** @type {ReadScope} */ (data)
      return { ...disk.store(false).stats(ids, deadline), bytes: disk.storage.bytes(), schemaVersion: SCHEMA_VERSION }
    }
    case 'facets': {
      const { ids, offset, limit, deadline } = /** @type {WorkerAPI['facets']['input']} */ (data)
      return disk.store(false).facets(ids, offset, limit, deadline)
    }
    case 'candidates': {
      const { ids, query, deadline } = /** @type {WorkerAPI['candidates']['input']} */ (data)
      return disk.store(false).candidates(ids, query, deadline)
    }
    case 'baseline': {
      const { id, seq, identity } = /** @type {WorkerAPI['baseline']['input']} */ (data)
      return disk.store(false).baseline(id, seq, identity)
    }
  }
}

if (parentPort) {
  const port = parentPort
  const disk = workerData.role === 'disk' ? new IndexDisk(workerData.scope, workerData.epoch) : null
  port.on('message', (/** @type {{id:number,op:keyof WorkerAPI,input:unknown}} */ { id, op, input }) => {
    try {
      let value
      if (op === 'rank') {
        const { rows, query, deadline, cancelled } = /** @type {RankRequest} */ (input)
        value = rankCandidates(rows, query, deadline, cancelled)
      } else if (disk) {
        value = diskCall(disk, op, input)
      } else {
        throw new RecallError('index-unavailable')
      }
      port.postMessage({ id, value })
    } catch (fault) {
      const data = /** @type {{deadline?:number}|null} */ (input)
      const kind = data?.deadline && Date.now() >= data.deadline ? 'timeout'
        : disk ? databaseFault(fault).kind : fault instanceof RecallError ? fault.kind : 'internal'
      if (disk && (kind === 'index-degraded' || kind === 'storage-unsafe' || kind === 'index-unavailable')) disk.reason = kind
      port.postMessage({ id, kind })
    }
  })
}
