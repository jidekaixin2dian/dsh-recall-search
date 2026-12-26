import {
  API_PREFIX, BODY_BYTES, BODY_MS, WIRE_BYTES, RPC_CHANNEL, RecallError, checkAbort,
  failure, httpErrors, isEndpoint, record, requireOwner, validate,
} from './contract.js'
import { IndexLifecycle } from './index-lifecycle.js'
import { affectsIndex } from './session-source.js'
import { preview, quote } from './live.js'
import { waitWithSignal } from './worker-client.js'

/** @typedef {import('./contract.js').Peer} Peer */
/** @typedef {import('./contract.js').Endpoint} Endpoint */
/** @typedef {import('./contract.js').ErrorName} ErrorName */
/** @typedef {import('./contract.js').Failure} Failure */
/** @typedef {{ok:true,value:Record<string,unknown>}} Success */
/** @typedef {Success|Failure} Envelope */
/** @typedef {import('node:http').IncomingMessage} Request */
/** @typedef {import('node:http').ServerResponse} Response */
/** @typedef {import('./session-source.js').Services} Services */
/** @typedef {(req:Request,res:Response,peer?:Peer)=>Promise<void>} RouteHandler */
/** @typedef {(endpoint:unknown,payload:unknown,signal?:AbortSignal,peer?:Peer)=>Promise<Envelope>} RPCHandler */
/** @typedef {{register:(route:{kind:'prefix',path:string,auth:'required',handler:RouteHandler})=>()=>void}} WebServer */
/** @typedef {{rpc?:{handle:(channel:string,handler:RPCHandler)=>()=>void|Promise<void>}}} Connection */
/** @typedef {Services & {effect:(acquire:()=>void|(()=>void|Promise<void>),label?:string)=>unknown,
 * inject?:(names:string[],mount:(ctx:HostContext)=>void)=>unknown,
 * on?:(name:string,callback:(...arguments_:any[])=>unknown,options?:{global?:boolean,prepend?:boolean})=>unknown}} HostContext */

export const name = 'dsh-recall-search'
export const inject = ['webServer']

class Limit {
  constructor() {
    /** @type {WeakMap<Peer,{tokens:number,at:number}>} */
    this.buckets = new WeakMap()
  }

  /** @param {Peer} peer */
  check(peer) {
    const now = performance.now()
    const state = this.buckets.get(peer) ?? { tokens: 12, at: now }
    state.tokens = Math.min(12, state.tokens + (now - state.at) * 8 / 1000)
    state.at = now
    this.buckets.set(peer, state)
    if (state.tokens < 1) throw new RecallError('rate-limited', { retryAfterMs: Math.ceil((1 - state.tokens) * 125) })
    state.tokens -= 1
  }
}

/**
 * Never forward an upstream AbortSignal's arbitrary reason across the boundary.
 * @param {number} timeout @param {Array<[AbortSignal|undefined,ErrorName]>} sources
 */
function cancellation(timeout, sources) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new RecallError('timeout')), timeout).unref()
  const listeners = sources.map(([signal, kind]) => {
    const fire = () => controller.abort(new RecallError(kind))
    if (signal?.aborted) fire()
    else signal?.addEventListener('abort', fire, { once: true })
    return () => signal?.removeEventListener('abort', fire)
  })
  return { signal: controller.signal, dispose: () => {
    clearTimeout(timer)
    for (const dispose of listeners) dispose()
  } }
}

/** @param {Request} req */
function jsonMedia(req) {
  const type = req.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()
  const encoding = req.headers['content-encoding']
  if (type !== 'application/json' || (encoding !== undefined && encoding !== 'identity')) {
    throw new RecallError('unsupported-media-type')
  }
}

/** @param {Request} req @param {number} max @param {boolean} required */
function checkLength(req, max, required) {
  const values = req.headersDistinct?.['content-length'] ?? []
  const raw = req.headers['content-length']
  if (required && (req.headers['transfer-encoding'] !== undefined || raw === undefined)) throw new RecallError('length-required')
  if (raw === undefined) return
  if (values.length > 1 || typeof raw !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(raw)) {
    throw new RecallError(required ? 'length-required' : 'invalid-argument')
  }
  if (Number(raw) > max) throw new RecallError('payload-too-large')
}

/** @param {Request} req */
function sameOrigin(req) {
  const origin = req.headers.origin
  const site = req.headers['sec-fetch-site']
  if (site && site !== 'same-origin' && site !== 'none') throw new RecallError('forbidden')
  if (origin === undefined) return
  try {
    const parsed = new URL(origin)
    // DSH authenticates trusted authorities, including TLS terminated by a
    // reverse proxy. The additional same-origin fence binds the origin host.
    const expected = new URL(`${parsed.protocol}//${req.headers.host}`).origin
    if (!['http:', 'https:'].includes(parsed.protocol) || origin !== parsed.origin || origin !== expected) {
      throw new RecallError('forbidden')
    }
  } catch {
    throw new RecallError('forbidden')
  }
}

/** @param {Request} req @param {AbortSignal} signal @param {number} [max] @returns {Promise<unknown>} */
function readJson(req, signal, max = BODY_BYTES) {
  checkAbort(signal)
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = []
    let size = 0
    const cleanup = () => {
      req.off('data', data)
      req.off('end', end)
      req.off('aborted', interrupted)
      req.off('error', interrupted)
      signal.removeEventListener('abort', abort)
    }
    /** @param {ErrorName} kind */
    const failRead = kind => {
      req.pause()
      cleanup()
      reject(new RecallError(kind))
    }
    /** @param {Buffer} chunk */
    const data = chunk => {
      size += chunk.byteLength
      if (size > max) failRead('payload-too-large')
      else chunks.push(chunk)
    }
    const interrupted = () => failRead('cancelled')
    const abort = () => {
      try { checkAbort(signal) } catch (fault) {
        req.pause()
        cleanup()
        reject(fault)
      }
    }
    const end = () => {
      cleanup()
      try {
        const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks, size))
        resolve(JSON.parse(raw))
      } catch {
        reject(new RecallError('invalid-json'))
      }
    }
    if (req.destroyed) return interrupted()
    req.on('data', data)
    req.once('end', end)
    req.once('aborted', interrupted)
    req.once('error', interrupted)
    signal.addEventListener('abort', abort, { once: true })
    if (req.readableEnded) end()
  })
}

/** @param {Response} res @param {Envelope} envelope @param {boolean} [close] @param {number} [accepted] */
function send(res, envelope, close = false, accepted = 200) {
  if (res.destroyed || res.writableEnded) return
  const status = envelope.ok ? accepted : httpErrors[/** @type {ErrorName} */ (envelope.error.code.slice(7))]
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    ...(close && { Connection: 'close' }),
    ...(status === 405 && { Allow: 'POST' }),
  })
  res.end(JSON.stringify(envelope))
}

/** @param {Request} req @param {string} prefix @returns {Endpoint} */
function httpTarget(req, prefix) {
  if (req.method !== 'POST') throw new RecallError('method-not-allowed')
  const raw = req.url ?? ''
  if (raw.includes('?') || raw.includes('#')) throw new RecallError('invalid-argument')
  if (!raw.startsWith(prefix + '/')) throw new RecallError('endpoint-not-found')
  const endpoint = raw.slice(prefix.length + 1)
  if (!isEndpoint(endpoint)) throw new RecallError('endpoint-not-found')
  sameOrigin(req)
  jsonMedia(req)
  return endpoint
}

const CONTROL_MS = 8_000
const CLEAR_MS = 15_000

/** @param {Endpoint} endpoint @param {unknown} payload @param {boolean} initializing */
function executionBudget(endpoint, payload, initializing) {
  if (endpoint === 'index/query') return validate(endpoint, payload).mode === 'fuzzy' ? 1500 : 1000
  if (endpoint === 'index/query/group') return 1500
  if (endpoint === 'index/clear') return CLEAR_MS
  if (endpoint === 'index/stats' || endpoint === 'index/build' || endpoint === 'index/cancel') {
    // These operations await disk initialization. Windows startup can include
    // replaying a pending clear and its ACL checks before accepting a request.
    return initializing && process.platform === 'win32' ? CONTROL_MS + CLEAR_MS : CONTROL_MS
  }
  return 5000
}

/** @param {IndexLifecycle} lifecycle @param {Endpoint} endpoint @param {unknown} payload @param {Peer} peer @param {AbortSignal} signal @param {number} deadline @param {number} started @returns {Promise<{generation?:string}&Record<string,unknown>>} */
function invoke(lifecycle, endpoint, payload, peer, signal, deadline, started) {
  switch (endpoint) {
    case 'index/stats': validate(endpoint, payload); return lifecycle.stats(signal, deadline)
    case 'index/build': return lifecycle.startBuild(validate(endpoint, payload), signal)
    case 'index/cancel': return lifecycle.cancel(validate(endpoint, payload), signal)
    case 'index/clear': validate(endpoint, payload); return lifecycle.clear(signal)
    case 'index/facets': return lifecycle.facets(validate(endpoint, payload), signal, deadline)
    case 'index/query': return lifecycle.query(validate(endpoint, payload), peer, signal, deadline, started)
    case 'index/query/group': return lifecycle.expand(validate(endpoint, payload), peer, signal, started)
    case 'index/preview': return preview(lifecycle, validate(endpoint, payload), signal)
    case 'quote/resolve': return quote(lifecycle, validate(endpoint, payload), signal)
  }
}

/** @param {Services} services @param {{reconcileMs?:number,coalesceMs?:number,cacheDirectory?:unknown}} [options] */
export function createHostApi(services, options) {
  const lifecycle = new IndexLifecycle(services, options)
  const limits = new Limit()
  /**
   * @param {unknown} endpoint @param {unknown} payload @param {AbortSignal} [incoming]
   * @param {Peer} [peer] @param {boolean} [charged]
   * @returns {Promise<Envelope>}
   */
  const request = async (endpoint, payload, incoming, peer, charged = false) => {
    const started = performance.now()
    try {
      requireOwner(peer)
      if (!charged) limits.check(peer)
      if (!isEndpoint(endpoint)) throw new RecallError('endpoint-not-found')
      const budget = executionBudget(endpoint, payload, !lifecycle.initialized)
      const { signal, dispose } = cancellation(budget, [
        [peer.signal, 'unauthenticated'], [incoming, 'cancelled'], [lifecycle.aborted.signal, 'cancelled'],
      ])
      try {
        checkAbort(signal)
        const work = invoke(lifecycle, endpoint, payload, peer, signal, Date.now() + budget, started)
        const value = await waitWithSignal(work, signal)
        requireOwner(peer)
        checkAbort(signal)
        if ('generation' in value) lifecycle.assertGeneration(value.generation)
        const parsed = /** @type {import('./contract.js').RequestBase} */ (payload)
        return { ok: true, value: { ...value, generation: lifecycle.generation, requestId: parsed.requestId ?? null } }
      } catch (fault) {
        return failure(fault, signal)
      } finally {
        dispose()
      }
    } catch (fault) {
      return failure(fault)
    }
  }
  /** @type {RouteHandler} */
  const http = async (req, res, peer) => {
    const disconnected = new AbortController()
    const onClose = () => disconnected.abort()
    res.once('close', onClose)
    try {
      requireOwner(peer)
      const endpoint = httpTarget(req, API_PREFIX)
      limits.check(peer)
      checkLength(req, BODY_BYTES, false)
      const { signal, dispose } = cancellation(BODY_MS, [
        [peer.signal, 'unauthenticated'], [disconnected.signal, 'cancelled'], [lifecycle.aborted.signal, 'cancelled'],
      ])
      let payload
      try {
        payload = await readJson(req, signal)
      } catch (fault) {
        send(res, failure(fault, signal), !req.readableEnded)
        return
      } finally {
        dispose()
      }
      const envelope = await request(endpoint, payload, disconnected.signal, peer, true)
      requireOwner(peer)
      if (envelope.ok) lifecycle.assertGeneration(/** @type {string} */ (envelope.value.generation))
      send(res, envelope, false, endpoint === 'index/build' ? 202 : 200)
    } catch (fault) {
      send(res, failure(fault), !req.readableEnded)
    } finally {
      res.off('close', onClose)
    }
  }
  return { request, http, lifecycle }
}

/**
 * Alpha.2 dispatches this WebServer waterfall before authentication and the
 * Connection bridge's buffered body mode. It is scoped to this channel only.
 * @param {Request} req @param {Response} res @param {()=>Promise<void>} next
 */
async function guardRpcIngress(req, res, next) {
  const raw = req.url ?? ''
  let pathname
  try {
    pathname = new URL(raw, 'http://dsh.internal').pathname
  } catch {
    return next()
  }
  if (pathname !== RPC_CHANNEL && !pathname.startsWith(RPC_CHANNEL + '/')) return next()
  const disconnected = new AbortController()
  const abort = () => disconnected.abort()
  /** @type {ReturnType<typeof cancellation>|undefined} */
  let body
  /** @type {string|null} */
  let rpcId = null
  const originalIterator = Object.getOwnPropertyDescriptor(req, Symbol.asyncIterator)
  try {
    const endpoint = httpTarget(req, RPC_CHANNEL)
    checkLength(req, WIRE_BYTES, true)
    res.setHeader('Cache-Control', 'no-store')
    body = cancellation(BODY_MS, [[disconnected.signal, 'cancelled']])
    res.once('close', abort)
    const signal = body.signal
    // The verified Alpha.2 bridge consumes the request with for-await after
    // DSH authenticates it. Validate exactly that stream once, then let the
    // official RPC codec dispatch the checked bytes and generate its frame.
    Object.defineProperty(req, Symbol.asyncIterator, {
      configurable: true,
      value: async function* () {
        const parsed = await readJson(req, signal, WIRE_BYTES)
        if (record(parsed) && typeof parsed.rpcId === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(parsed.rpcId)) {
          rpcId = parsed.rpcId
        }
        if (!rpcId || !record(parsed) || parsed.type !== 'client-request' || parsed.method !== endpoint ||
            !Object.hasOwn(parsed, 'payload') || Object.keys(parsed).length !== 4) throw new RecallError('invalid-argument')
        yield Buffer.from(JSON.stringify(parsed))
      },
    })
    await next()
  } catch (fault) {
    if (!res.headersSent && !res.destroyed) {
      const result = failure(fault)
      if (rpcId) {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(JSON.stringify({ type: 'server-response', rpcId, result }))
      } else {
        send(res, result, !req.readableEnded)
      }
    }
  } finally {
    body?.dispose()
    res.off('close', abort)
    if (body) {
      if (originalIterator) Object.defineProperty(req, Symbol.asyncIterator, originalIterator)
      else Reflect.deleteProperty(req, Symbol.asyncIterator)
    }
  }
}

/** @param {HostContext} ctx @param {{cacheDirectory?:unknown}} [config] */
export function apply(ctx, config) {
  const api = createHostApi(ctx, { cacheDirectory: config?.cacheDirectory })
  const { lifecycle } = api
  const web = /** @type {WebServer|undefined} */ (ctx.get('webServer'))
  if (web?.register) {
    ctx.effect(() => web.register({ kind: 'prefix', path: API_PREFIX, auth: 'required', handler: api.http }),
      'dsh-recall-search: HTTP')
    if (ctx.on && ctx.inject) {
      ctx.on('webserver/request', guardRpcIngress, { global: true, prepend: true })
      ctx.inject(['connection'], owner => {
        const connection = /** @type {Connection|undefined} */ (owner.get('connection'))
        const rpc = connection?.rpc
        if (rpc?.handle) owner.effect(() => rpc.handle(RPC_CHANNEL, api.request), 'dsh-recall-search: RPC')
      })
    }
  }
  ctx.on?.('session/created', session => lifecycle.markDirty(session?.id ?? session?.header?.id))
  ctx.on?.('session/event', (session, event) => {
    if (affectsIndex(event)) lifecycle.markDirty(session?.id ?? session?.header?.id)
  })
  ctx.on?.('session/disposed', session => lifecycle.markDirty(session?.id ?? session?.header?.id))
  ctx.on?.('workspace/session-archived', event => lifecycle.markDirty(event?.sessionId))
  ctx.on?.('domain/changed', change => {
    if (change?.domain === 'workspace') lifecycle.reconcile()
  })
  ctx.inject?.(['sessionQuery', 'workspaceRegistry'], () => lifecycle.reconcile())
  ctx.effect(() => {
    void lifecycle.start()
    return () => lifecycle.dispose()
  }, 'dsh-recall-search: index lifecycle')
}
