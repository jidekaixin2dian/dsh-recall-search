import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { CONTROL, equal, makeHeaders, readRun, removeCredential, signature } from '../../scripts/dev-sync.mjs'
import { assistant, attachment, human, owner, repository, synthetic, text, title } from './corpus.mjs'
import { fixtureServer } from './wire.mjs'

function examples(instance) {
  const corpus = synthetic({ home: instance.home, dir: instance.dir })
  corpus.add('recall-sample', [
    human(0, 'Find C++ in src/index.ts === 显存'),
    assistant(1, '', { content: [text('memory 插件开发 😀'), attachment('reference.md'),
      { type: 'tool-call', name: 'private-fixture-tool', arguments: 'excluded-private-args' }] }),
    title(2, 'Nebula quill'),
  ])
  corpus.add('recall-background', [human(0, 'Nebula in a message')], { live: false })
  corpus.add('recall-hidden', [human(0, 'excluded-private-scope')])
  corpus.archived.add('recall-hidden')
  corpus.spaces.push({ id: 'sample-workspace', path: '/synthetic/workspace', title: 'Sample', sessionIds: ['recall-sample'] })
  return corpus
}

async function officialCarrier(corpus, plugin, instance, routes, identifyPeer) {
  const installed = path.join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh', 'node_modules', '@deepseek-ai')
  const kit = path.join(repository, 'work', 'recall-native-kit', 'node_modules', '@deepseek-ai')
  const root = process.env.DSH_RECALL_NATIVE_KIT === '1' && fs.realpathSync.native(kit) === kit ? kit : installed
  const module = name => import(pathToFileURL(path.join(root, name, 'lib', 'index.js')).href)
  try {
    for (const name of ['dsh', 'dsh-host-webserver', 'dsh-client-connection']) {
      const manifest = JSON.parse(fs.readFileSync(path.join(root, name, 'package.json'), 'utf8'))
      if (manifest.version !== '0.2.3-alpha.2') throw new Error('unsupported installation')
    }
  } catch { throw new Error('missing-native-host') }
  const [{ Context, Service }, { WebServer }, connection] = await Promise.all([module('cordis'), module('dsh-host-webserver'), module('dsh-client-connection')])
  const query = corpus.get('sessionQuery')
  class FixtureSessionQuery extends Service {
    constructor(ctx) { super(ctx, 'sessionQuery') }
    listSessions(signal) { return query.listSessions(signal) }
    observeSession(id, options) { return query.observeSession(id, options) }
  }
  const ctx = new Context()
  try {
    for (const [key, service] of corpus.services) if (key !== 'sessionQuery') ctx.provide(key, service)
    await ctx.plugin(FixtureSessionQuery)
    await ctx.plugin(WebServer, { host: '127.0.0.1', port: instance.port })
    await ctx.plugin(connection)
    const web = ctx.get('webServer')
    const connectionService = ctx.get('connection')
    if (!web || !connectionService) throw new Error('official transport not mounted')
    const ownerPeer = connectionService.createPeer({ principal: { kind: 'owner' } })
    const guestPeer = connectionService.createPeer({ principal: { kind: 'fixture-guest' } })
    connectionService.authentication.register({
      authenticate(request) {
        const role = identifyPeer(request.headers.authorization)
        return role === 'owner' ? ownerPeer : role === 'guest' ? guestPeer : undefined
      },
    })
    web.register({ kind: 'prefix', path: CONTROL, auth: 'anonymous', handler: routes })
    await ctx.plugin(plugin)
    const deadline = Date.now() + 5000
    while (web.port !== instance.port && Date.now() < deadline) await delay(25)
    if (web.port !== instance.port) throw new Error('port-unavailable')
    return { close: () => ctx.fiber.dispose() }
  } catch (fault) {
    await ctx.fiber.dispose()
    throw fault
  }
}

async function main(id, rawPort, flavor) {
  const instance = readRun(id, rawPort)
  if (!instance.secret || process.env.DSH_RECALL_TEST_ENDPOINTS !== '1' || process.env.DSH_HOME !== instance.home ||
      !['native', 'fixture'].includes(flavor) || !process.send) throw new Error('fixture-initialization')
  const ownerCredential = makeHeaders(instance).Authorization
  const guestCredential = makeHeaders(instance, 'guest').Authorization
  const identifyPeer = raw => equal(raw, ownerCredential) ? 'owner' : equal(raw, guestCredential) ? 'guest' : null
  const corpus = examples(instance)
  const plugin = await import(pathToFileURL(path.join(instance.run, 'package', 'lib', 'index.js')).href)
  let web
  let stopping = false
  const shutdown = async () => {
    if (stopping) return
    stopping = true
    try {
      await web.close()
      removeCredential(instance)
    } catch { process.exitCode = 1 }
  }
  const routes = (req, res) => {
    if (req.url === CONTROL + '/identity' && req.method === 'GET') {
      const nonce = req.headers['x-recall-challenge']
      if (typeof nonce !== 'string' || !/^[a-f0-9]{32}$/u.test(nonce)) res.writeHead(400).end()
      else res.writeHead(200, { 'X-Recall-Proof': signature(instance.secret, `${id}:${process.pid}:${nonce}`), 'Cache-Control': 'no-store' }).end()
      return true
    }
    if (req.url === CONTROL + '/stop' && req.method === 'POST') {
      if (identifyPeer(req.headers.authorization) !== 'owner') res.writeHead(403).end()
      else res.writeHead(202, { Connection: 'close' }).end(() => { void shutdown() })
      return true
    }
    if (req.url.startsWith(CONTROL + '/')) {
      res.writeHead(404).end()
      return true
    }
    return false
  }
  if (flavor === 'native') web = await officialCarrier(corpus, plugin, instance, routes, identifyPeer)
  else {
    const peers = { owner: owner().peer, guest: owner('guest').peer }
    web = await fixtureServer(corpus, req => peers[identifyPeer(req.headers.authorization)], { port: instance.port, plugin, before: routes })
  }
  process.on('SIGTERM', () => void shutdown())
  process.on('SIGINT', () => void shutdown())
  process.send('ready')
}

if (process.send) {
  try { await main(...process.argv.slice(2)) } catch (fault) {
    const code = fault.code === 'EADDRINUSE' ? 'port-unavailable' : fault.message
    process.send(['missing-native-host', 'port-unavailable'].includes(code) ? code : 'fixture-initialization')
    process.exitCode = 1
    process.disconnect()
  }
}
