import { createServer, request as nodeRequest } from 'node:http'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { apply } from '../../lib/index.js'
import { RPC_CHANNEL } from '../../lib/contract.js'

export async function fixtureServer(corpus, resolvePeer, { port = 0, plugin = { apply }, before } = {}) {
  const events = new Map()
  const routes = new Map()
  const effects = []
  const calls = { carrier: 0 }
  const services = {
    webServer: { register(route) { routes.set(route.path, route.handler); return () => routes.delete(route.path) } },
    connection: { rpc: { handle(channel, handler) {
      routes.set(channel, async (req, res, peer) => {
        calls.carrier += 1
        const chunks = []
        for await (const chunk of req) chunks.push(chunk)
        let frame
        try { frame = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { res.writeHead(400).end(); return }
        const disconnected = new AbortController()
        res.once('close', () => disconnected.abort())
        const reply = await handler(frame.method, frame.payload, disconnected.signal, peer)
        if (!res.destroyed) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ type: 'server-response', rpcId: frame.rpcId, result: reply }))
        }
      })
      return () => routes.delete(channel)
    } } },
  }
  const ctx = {
    get: key => services[key] ?? corpus.get(key),
    effect(f) { const dispose = f(); if (dispose) effects.unshift(dispose) },
    on(name, f, { prepend } = {}) {
      const list = events.get(name) ?? []
      if (prepend) list.unshift(f)
      else list.push(f)
      events.set(name, list)
    },
    inject(names, f) { if (names.every(key => ctx.get(key))) f(ctx) },
  }
  plugin.apply(ctx)
  function emit(name, ...args) {
    for (const f of events.get(name) ?? []) f(...args)
  }
  const server = createServer((req, res) => {
    const routeNext = async () => {
      if (await before?.(req, res, emit)) return
      const pathname = new URL(req.url, 'http://local.test').pathname
      const key = [...routes.keys()].find(prefix => pathname === prefix || pathname.startsWith(prefix + '/'))
      if (!key) { res.writeHead(404).end(); return }
      await routes.get(key)(req, res, resolvePeer(req))
    }
    const next = (events.get('webserver/request') ?? []).reduceRight(
      (after, current) => () => current(req, res, after), routeNext,
    )
    void next().catch(() => { if (!res.headersSent) res.writeHead(500); res.end() })
  })
  server.listen(port, '127.0.0.1')
  try {
    await once(server, 'listening')
  } catch (fault) {
    for (const dispose of effects) await dispose()
    throw fault
  }
  return {
    base: `http://127.0.0.1:${server.address().port}`, server, calls, emit,
    async close() {
      server.closeAllConnections()
      await new Promise(resolve => server.close(resolve))
      for (const dispose of effects) await dispose()
    },
  }
}

export function post(base, prefix, endpoint, payload, headers = {}) {
  return fetch(`${base}${prefix}/${endpoint}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    redirect: 'error', signal: AbortSignal.timeout(12_000),
  })
}

export function rpc(base, endpoint, payload, headers = {}) {
  return post(base, RPC_CHANNEL, endpoint, {
    type: 'client-request', rpcId: 'synthetic-rpc', method: endpoint, payload,
  }, headers)
}

export function transmit(base, pathname, { chunks = [], unfinished = false, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = nodeRequest(base + pathname, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, timeout: 9000,
    }, res => {
      const received = []
      res.on('data', chunk => received.push(chunk))
      res.on('end', () => {
        const body = Buffer.concat(received).toString('utf8')
        try { resolve({ status: res.statusCode, body: JSON.parse(body) }) } catch { resolve({ status: res.statusCode, body }) }
      })
      res.on('error', reject)
    })
    req.on('timeout', () => req.destroy(new Error('test transport deadline exceeded')))
    req.on('error', reject)
    for (const chunk of chunks) req.write(chunk)
    if (!unfinished) req.end()
    else {
      req.flushHeaders()
      // Leave the chunked body incomplete to exercise the server-side timer.
      void delay(8500, undefined, { ref: false }).then(() => req.destroy())
    }
  })
}
