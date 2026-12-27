import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fs.realpathSync.native(fileURLToPath(new URL('../', import.meta.url)))
const read = file => fs.readFileSync(path.join(root, file), 'utf8')
const json = file => JSON.parse(read(file))
const modules = [
  'client', 'contract', 'index', 'index-lifecycle', 'index-store', 'index-worker', 'indexer',
  'live', 'search', 'search-text', 'session-source', 'storage-path', 'worker-client',
].map(name => `lib/${name}.js`)
const locales = ['locale/en.json', 'locale/zh.json']
const publicFiles = [...modules, ...locales, 'cordis.patch.yml', 'README.md', 'LICENSE', 'CHANGELOG.md', 'docs/host-client-contract.md']

function checkProcess(executable, args, label, extra = {}) {
  const result = spawnSync(executable, args, { cwd: root, encoding: 'utf8', windowsHide: true,
    timeout: 30_000, maxBuffer: 1024 * 1024, ...extra })
  if (result.error || result.status !== 0) throw new Error(`${label} failed`)
  return result.stdout
}

const manifest = json('package.json')
assert.equal(manifest.name, '@jidekaixin2dian/dsh-recall-search')
assert.match(manifest.version, /^0\.2\.0(?:-(?:alpha|beta|rc)\.[1-9]\d*)?$/u)
assert.equal(manifest.type, 'module')
assert.equal(manifest.engines.dsh, '0.2.3-alpha.2 || >=0.3.0-rc.2 <0.4.0-0')
assert.deepEqual(manifest.dependencies, {})
for (const field of ['optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies']) {
  assert.equal(Object.hasOwn(manifest, field), false)
}
assert.deepEqual(manifest.files.toSorted(), publicFiles.toSorted())
assert.equal(manifest.main, 'lib/index.js')
assert.deepEqual(manifest.exports, {
  '.': './lib/index.js', './client': './lib/client.js',
  './locale/*.json': './locale/*.json', './package.json': './package.json',
})
assert.deepEqual(manifest.dsh.bundle, { patch: './cordis.patch.yml' })
assert.deepEqual(manifest.dsh.client, {
  platform: 'web', immediately: true, inject: ['@deepseek-ai/dsh-client-ui-conversation'],
})
const lock = json('package-lock.json')
const lockedRoot = lock.packages['']
assert.equal(lock.name, manifest.name)
assert.equal(lock.version, manifest.version)
assert.equal(lockedRoot.version, manifest.version)
assert.deepEqual(lockedRoot.engines, manifest.engines)
assert.deepEqual(lockedRoot.devDependencies, manifest.devDependencies)
assert.deepEqual(lockedRoot.dependencies ?? {}, {})
assert(Object.entries(lock.packages).every(([key, entry]) => key === '' || entry.dev === true))

for (const file of publicFiles) {
  const absolute = path.join(root, file)
  const stat = fs.lstatSync(absolute)
  assert(stat.isFile() && stat.nlink === 1 && fs.realpathSync.native(absolute) === absolute, 'Pack entry must be a local regular file')
}
for (const file of locales) {
  const { meta } = json(file)
  assert(meta && typeof meta.title === 'string' && meta.title.trim())
  assert(typeof meta.description === 'string' && meta.description.trim())
  assert(import.meta.resolve(`${manifest.name}/${file}`).endsWith(`/${file}`))
}
const patch = read('cordis.patch.yml').split(/\r?\n/u).filter(line => line.trim() && !line.trimStart().startsWith('#'))
assert.deepEqual(patch, ['- insert:', '    - id: dsh-recall-search', `      name: '${manifest.name}'`])
assert(import.meta.resolve(manifest.name + '/client').endsWith('/lib/client.js'))
assert(import.meta.resolve(manifest.name + '/package.json').endsWith('/package.json'))
const host = await import(manifest.name)
assert.equal(host.name, 'dsh-recall-search')
assert.equal(typeof host.apply, 'function')
assert.deepEqual(host.inject, ['webServer'])

for (const file of modules) checkProcess(process.execPath, ['--check', file], file)
let pack
const work = path.join(root, 'work')
const cache = path.join(work, 'recall-npm-cache')
for (const dir of [work, cache]) {
  try { fs.mkdirSync(dir, { mode: 0o700 }) } catch (fault) { if (fault.code !== 'EEXIST') throw fault }
  assert(fs.lstatSync(dir).isDirectory() && fs.realpathSync.native(dir) === dir, 'Build cache must stay in work/')
}
const packArgs = ['pack', '--dry-run', '--json', '--ignore-scripts', '--offline', '--logs-max=0', '--cache', cache]
if (process.env.npm_execpath) {
  pack = checkProcess(process.execPath, [process.env.npm_execpath, ...packArgs], 'npm pack --dry-run')
} else if (process.platform === 'win32') {
  pack = checkProcess('cmd.exe', ['/d', '/c', 'npm.cmd', ...packArgs], 'npm pack --dry-run')
} else {
  pack = checkProcess('npm', packArgs, 'npm pack --dry-run')
}
const report = JSON.parse(pack)
const entry = Array.isArray(report) ? report[0] : report[manifest.name]
assert.equal(entry.name, manifest.name)
assert.equal(entry.version, manifest.version)
assert.deepEqual(entry.bundled, [])
assert.deepEqual(entry.files.map(file => file.path).sort(), [...publicFiles, 'package.json'].sort())
console.log(`Build verified ${modules.length} JS modules, ${locales.length} locales, and ${entry.files.length} pack entries.`)
