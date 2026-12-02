import fs from 'node:fs'
import path from 'node:path'
import { fork } from 'node:child_process'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { ownedDirectory } from '../lib/storage-path.js'
import { repository, workDirectory } from '../tests/fixtures/corpus.mjs'

export const CONTROL = '/__recall_test__'
const idPattern = /^[a-f0-9]{32}$/u
const secretPattern = /^[a-f0-9]{64}$/u

export function parsePort(value = 5499) {
  if (!/^[0-9]{4,5}$/u.test(String(value))) throw new Error('invalid isolated port')
  const port = Number(value)
  if (port < 1024 || port > 65535) throw new Error('invalid isolated port')
  return port
}

export function signature(secret, text) {
  return createHmac('sha256', secret).update(text).digest('hex')
}

export function equal(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false
  const a = Buffer.from(left)
  const b = Buffer.from(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

function regular(file, allowMissing = false) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!stat && allowMissing) return false
  if (!stat?.isFile() || stat.nlink !== 1 || fs.realpathSync.native(file) !== file) throw new Error('invalid isolated file')
  return true
}

function directory(folder) {
  if (!fs.lstatSync(folder).isDirectory() || fs.realpathSync.native(folder) !== folder) throw new Error('invalid isolated directory')
}

function readJSON(file) {
  regular(file)
  if (fs.statSync(file).size > 2048) throw new Error('invalid isolated marker')
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function writeNew(file, value) {
  fs.writeFileSync(file, value, { flag: 'wx', mode: 0o600 })
}

function replaceKnown(file, value) {
  regular(file, true)
  const temp = `${file}.${randomBytes(8).toString('hex')}.tmp`
  writeNew(temp, value)
  try { fs.renameSync(temp, file) } finally {
    if (regular(temp, true)) fs.unlinkSync(temp)
  }
}

const isolatedRoot = () => workDirectory('recall-isolated')

export function instanceAt(port, { required = true, credential = true } = {}) {
  port = parsePort(port)
  const pointer = path.join(isolatedRoot(), `port-${port}.json`)
  if (!regular(pointer, true)) {
    if (!required) return null
    throw new Error('no owned isolated instance')
  }
  return readRun(readJSON(pointer).id, port, { credential })
}

export function readRun(id, port, { credential = true } = {}) {
  port = parsePort(port)
  if (!idPattern.test(id ?? '')) throw new Error('invalid isolated ID')
  const run = ownedDirectory(path.join(isolatedRoot(), id))
  const marker = readJSON(path.join(run, 'instance.json'))
  if (marker.version !== 1 || marker.id !== id || marker.port !== port) throw new Error('invalid isolated marker')
  const home = path.join(run, 'home')
  const dir = path.join(home, 'profiles', 'web')
  for (const folder of [home, path.dirname(dir), dir]) directory(folder)
  let secret = null
  const key = path.join(run, 'credential')
  if (credential && regular(key, true)) {
    if (fs.statSync(key).size !== 64) throw new Error('invalid isolated credential')
    secret = fs.readFileSync(key, 'ascii')
    if (!secretPattern.test(secret)) throw new Error('invalid isolated credential')
  }
  return { id, port, run, home, dir, secret, base: `http://127.0.0.1:${port}`, marker }
}

function newRun(port) {
  const id = randomBytes(16).toString('hex')
  const run = ownedDirectory(path.join(isolatedRoot(), id), true)
  fs.mkdirSync(path.join(run, 'home', 'profiles', 'web'), { recursive: true, mode: 0o700 })
  writeNew(path.join(run, 'instance.json'), JSON.stringify({ version: 1, id, port, pid: null }))
  return readRun(id, port)
}

function stage(instance) {
  const manifest = JSON.parse(fs.readFileSync(path.join(repository, 'package.json'), 'utf8'))
  const staging = path.join(instance.run, 'package')
  for (const file of ['package.json', ...manifest.files]) {
    const segments = file.split('/')
    if (!segments.every(segment => /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(segment))
        || /^(node_modules|work|tests|evidence|scripts)$/u.test(segments[0])) throw new Error('invalid plugin file list')
    const source = path.join(repository, ...segments)
    regular(source)
    let target = staging
    for (const folder of ['', ...segments.slice(0, -1)]) {
      target = path.join(target, folder)
      try { fs.mkdirSync(target, { mode: 0o700 }) } catch (fault) { if (fault.code !== 'EEXIST') throw fault }
      directory(target)
    }
    replaceKnown(path.join(target, segments.at(-1)), fs.readFileSync(source))
  }
}

export function makeHeaders(instance, role = 'owner') {
  if (!instance.secret) throw new Error('missing isolated credential')
  return { Authorization: 'Bearer ' + signature(instance.secret, role) }
}

export async function identify(instance) {
  if (!instance.secret || !Number.isSafeInteger(instance.marker.pid)) return false
  const nonce = randomBytes(16).toString('hex')
  try {
    const reply = await fetch(instance.base + CONTROL + '/identity', {
      headers: { 'X-Recall-Challenge': nonce }, signal: AbortSignal.timeout(750), redirect: 'error',
    })
    return reply.status === 200 && equal(reply.headers.get('x-recall-proof'),
      signature(instance.secret, `${instance.id}:${instance.marker.pid}:${nonce}`))
  } catch {
    return false
  }
}

export function removeCredential(instance) {
  const run = readRun(instance.id, instance.port)
  const file = path.join(run.run, 'credential')
  if (run.secret && equal(run.secret, instance.secret) && regular(file, true)) fs.unlinkSync(file)
}

async function stop(instance) {
  if (!instance?.secret || !await identify(instance)) return false
  const response = await fetch(instance.base + CONTROL + '/stop', {
    method: 'POST', headers: makeHeaders(instance), signal: AbortSignal.timeout(5000), redirect: 'error',
  })
  if (response.status !== 202) throw new Error('owned instance refused shutdown')
  const deadline = Date.now() + 12_000
  const credential = path.join(instance.run, 'credential')
  while (regular(credential, true) && Date.now() < deadline) await delay(120)
  if (regular(credential, true)) throw new Error('owned shutdown timed out')
  return true
}

export async function launch(port, { fresh, native, verify }) {
  const previous = instanceAt(port, { required: false })
  if (!verify && previous?.secret && !await stop(previous) && !fresh) {
    throw new Error('cannot prove ownership; use a fresh isolated run')
  }
  const instance = !verify && !fresh && previous ? previous : newRun(port)
  stage(instance)
  const secret = randomBytes(32).toString('hex')
  writeNew(path.join(instance.run, 'credential'), secret)
  const launcher = fileURLToPath(new URL('../tests/fixtures/test-plugin.mjs', import.meta.url))
  const child = fork(launcher, [instance.id, String(port), native ? 'native' : 'fixture'], {
    cwd: repository, detached: !verify, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    env: { ...process.env, DSH_HOME: instance.home, DSH_RECALL_TEST_ENDPOINTS: '1', DSH_TELEMETRY_DISABLED: '1' }, execArgv: [],
  })
  let booted
  try {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('isolated startup timed out')), 15_000)
      child.once('error', () => { clearTimeout(timer); reject(new Error('isolated process failed')) })
      child.once('exit', () => { clearTimeout(timer); reject(new Error('isolated process exited before startup')) })
      child.once('message', msg => {
        clearTimeout(timer)
        if (msg === 'ready') resolve()
        else reject(new Error(['missing-native-host', 'port-unavailable', 'fixture-initialization'].includes(msg) ? msg : 'isolated process refused startup'))
      })
    })
    replaceKnown(path.join(instance.run, 'instance.json'), JSON.stringify({
      version: 1, id: instance.id, port, pid: child.pid, flavor: native ? 'native' : 'fixture',
    }))
    booted = readRun(instance.id, port)
    if (!await identify(booted)) throw new Error('isolated identity proof failed')
    if (!verify) {
      replaceKnown(path.join(isolatedRoot(), `port-${port}.json`), JSON.stringify({ id: instance.id }))
      child.disconnect()
      child.unref()
    }
  } catch (fault) {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    removeCredential({ ...instance, secret })
    throw fault
  }
  console.log(`Isolated Recall Host ready on 127.0.0.1:${port} (${native ? 'DSH carrier' : 'fixture carrier'}).`)
  if (verify) {
    let verificationFault
    let shutdownFault
    try {
      await verify(booted)
    } catch (fault) {
      verificationFault = fault
    }
    try {
      if (!await stop(booted)) shutdownFault = new Error('could not confirm isolated shutdown')
    } catch (fault) {
      shutdownFault = fault
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill()
      removeCredential(booted)
    }
    if (verificationFault ?? shutdownFault) throw verificationFault ?? shutdownFault
  }
}

async function main(args) {
  const positional = args.filter(arg => !arg.startsWith('--'))
  if (positional.length > 1 || args.some(arg => arg.startsWith('--') &&
      !['--launch', '--stop', '--fresh', '--native'].includes(arg))) throw new Error('invalid isolated command')
  const port = parsePort(positional[0])
  if (args.includes('--stop')) {
    if (!await stop(instanceAt(port))) throw new Error('no live owned instance')
    console.log('Owned isolated Recall Host stopped.')
  } else if (args.includes('--launch')) {
    await launch(port, { fresh: args.includes('--fresh'), native: args.includes('--native') })
  } else {
    const instance = instanceAt(port)
    if (instance.secret) throw new Error('stop the isolated instance before staging')
    stage(instance)
    console.log('Isolated package snapshot synchronized.')
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(process.argv.slice(2)) } catch (fault) {
    const allowed = ['missing-native-host', 'port-unavailable', 'fixture-initialization', 'isolated startup timed out',
      'cannot prove ownership; use a fresh isolated run']
    console.error(allowed.includes(fault.message) ? fault.message : 'Isolated operation failed.')
    process.exitCode = 1
  }
}
