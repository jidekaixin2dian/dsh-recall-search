import { Worker } from 'node:worker_threads'
import { checkAbort, httpErrors, RecallError } from './contract.js'

/** @typedef {import('./index-worker.js').WorkerAPI} WorkerAPI */
/** @typedef {import('./index-worker.js').RankRequest} RankRequest */
/** @typedef {import('./storage-path.js').ProfileScope} ProfileScope */
/** @typedef {{role:'rank'}|{role:'disk',scope:ProfileScope,epoch:Int32Array}} WorkerOptions */

export class WorkerClient {
  /** @param {WorkerOptions} data */
  constructor(data) {
    this.worker = new Worker(new URL('./index-worker.js', import.meta.url), { workerData: data, execArgv: [] })
    this.counter = 0
    this.closed = false
    /** @type {Map<number,{resolve:(value:unknown)=>void,reject:(error:RecallError)=>void}>} */
    this.pending = new Map()
    this.worker.on('message', (/** @type {{id:number,value?:unknown,kind?:import('./contract.js').ErrorName}} */ message) => {
      const job = this.pending.get(message.id)
      if (!job) return
      this.pending.delete(message.id)
      if (message.kind && Object.hasOwn(httpErrors, message.kind)) job.reject(new RecallError(message.kind))
      else job.resolve(message.value)
    })
    this.worker.on('error', () => this.fail())
    this.worker.on('exit', () => this.fail())
  }

  fail() {
    this.closed = true
    for (const job of this.pending.values()) job.reject(new RecallError('index-unavailable'))
    this.pending.clear()
  }

  /**
   * @template {keyof WorkerAPI} O
   * @param {O} op
   * @param {WorkerAPI[O]['input']} input
   * @returns {Promise<WorkerAPI[O]['output']>}
   */
  call(op, input) {
    if (this.closed) return Promise.reject(new RecallError('index-unavailable'))
    return new Promise((resolve, reject) => {
      const id = ++this.counter
      this.pending.set(id, { resolve: value => resolve(/** @type {WorkerAPI[O]['output']} */ (value)), reject })
      try {
        this.worker.postMessage({ id, op, input })
      } catch {
        this.pending.delete(id)
        reject(new RecallError('index-unavailable'))
      }
    })
  }

  async close() {
    this.fail()
    await this.worker.terminate()
  }
}

/**
 * @template T
 * @param {Promise<T>} work
 * @param {AbortSignal} signal
 * @returns {Promise<T>}
 */
export function waitWithSignal(work, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => {
      try { checkAbort(signal) } catch (fault) { reject(fault) }
    }
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) cancel()
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
  })
}

let active = 0
/** @type {Set<()=>void>} */
const queue = new Set()

/**
 * Account for the full search lifetime, including candidate SQL and both
 * authorization reads. An aborted caller cannot leave queued work behind.
 * @template T
 * @param {AbortSignal} signal
 * @param {()=>Promise<T>} run
 * @returns {Promise<T>}
 */
export function scheduleSearch(signal, run) {
  checkAbort(signal)
  if (active >= 2 && queue.size >= 4) return Promise.reject(new RecallError('rate-limited', { retryAfterMs: 250 }))
  return new Promise((resolve, reject) => {
    const cancel = () => {
      if (queue.delete(start)) {
        try { checkAbort(signal) } catch (fault) { reject(fault) }
      }
    }
    const start = () => {
      queue.delete(start)
      signal.removeEventListener('abort', cancel)
      active += 1
      void Promise.resolve().then(() => {
        checkAbort(signal)
        return run()
      }).then(resolve, reject).finally(() => {
        active -= 1
        queue.values().next().value?.()
      })
    }
    if (active < 2) start()
    else {
      queue.add(start)
      signal.addEventListener('abort', cancel, { once: true })
    }
  })
}

export class RankWorkers {
  constructor() {
    /** @type {Set<WorkerClient>} */
    this.all = new Set()
    /** @type {WorkerClient[]} */
    this.idle = []
    this.closed = false
  }

  /** @param {Omit<RankRequest,'cancelled'>} request @param {AbortSignal} signal */
  async rank(request, signal) {
    checkAbort(signal)
    if (this.closed) throw new RecallError('cancelled')
    const worker = this.idle.pop() ?? new WorkerClient({ role: 'rank' })
    this.all.add(worker)
    const cancelled = new Int32Array(new SharedArrayBuffer(4))
    const cancel = () => Atomics.store(cancelled, 0, 1)
    signal.addEventListener('abort', cancel, { once: true })
    try {
      return await worker.call('rank', { ...request, cancelled })
    } finally {
      signal.removeEventListener('abort', cancel)
      if (!this.closed && !worker.closed) this.idle.push(worker)
      else this.all.delete(worker)
    }
  }

  async close() {
    this.closed = true
    await Promise.all([...this.all].map(worker => worker.close()))
    this.all.clear()
    this.idle.length = 0
  }
}
