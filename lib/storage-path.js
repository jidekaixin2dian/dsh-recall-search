import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { RecallError } from './contract.js'

const windows = process.platform === 'win32'
const PLUGIN = 'dsh-recall-search'
const BUILD_FILES = ['index.sqlite', 'shadow.sqlite']
const SUFFIXES = ['', '-wal', '-shm', '-journal']
const FILES = new Set(['state.json', 'state.tmp', 'owner.sqlite', 'owner.sqlite-journal',
  ...BUILD_FILES.flatMap(base => SUFFIXES.map(suffix => base + suffix))])
export const STORAGE_LOCATION = '<DSH_HOME>/cache/dsh-recall-search/<profile-key>/index.sqlite'
export const CONFIGURED_STORAGE_LOCATION = '<cacheDirectory>/dsh-recall-search/<profile-key>/index.sqlite'

/** @typedef {{home:string,dir:string,key:string,cacheDirectory?:string}} ProfileScope */
/** @typedef {{home?:unknown,dir?:unknown}} ProfileContext */
/** @typedef {{paused:boolean,clearIntent:boolean,recoveryAttempted:boolean}} DurableState */

/** @param {string} value */
function spelling(value) {
  return windows ? value.toLowerCase() : value
}

/** @param {string} parent @param {string} child */
export function isWithin(parent, child) {
  const rel = path.relative(parent, child)
  return rel.length > 0 && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

/** @param {unknown} raw */
function localAbsolute(raw) {
  if (typeof raw !== 'string' || !path.isAbsolute(raw) || raw.includes('\0') ||
      (windows && !/^[a-z]:[\\/]/iu.test(raw))) throw new RecallError('storage-unsafe')
  return path.resolve(raw)
}

/** @param {unknown} context @param {unknown} [cacheDirectory] @returns {ProfileScope} */
export function profileScope(context, cacheDirectory) {
  let candidate = /** @type {ProfileContext|undefined} */ (context)
  if (candidate == null && process.env.DSH_RECALL_TEST_ENDPOINTS === '1') {
    const home = localAbsolute(process.env.DSH_HOME)
    const isolatedRoot = fileURLToPath(new URL('../work/recall-isolated/', import.meta.url))
    const run = path.dirname(home)
    if (path.dirname(run) !== path.resolve(isolatedRoot) || path.basename(home) !== 'home' ||
        !/^[a-f0-9]{32}$/u.test(path.basename(run))) throw new RecallError('storage-unsafe')
    for (const entry of chain(run)) {
      if (!strictEntry(entry, true)) throw new RecallError('storage-unsafe')
    }
    const marker = path.join(run, 'instance.json')
    const stat = strictEntry(marker, false)
    if (!stat || stat.size > 512n || !windows && Number(stat.uid) !== process.getuid?.()) {
      throw new RecallError('storage-unsafe')
    }
    try {
      const proof = JSON.parse(fs.readFileSync(marker, 'utf8'))
      if (proof.version !== 1 || proof.id !== path.basename(run)) throw new RecallError('storage-unsafe')
    } catch {
      throw new RecallError('storage-unsafe')
    }
    candidate = { home, dir: path.join(home, 'profiles', 'web') }
  }
  if (!candidate) throw new RecallError('index-unavailable')
  const home = localAbsolute(candidate.home)
  const dir = localAbsolute(candidate.dir)
  if (!isWithin(path.join(home, 'profiles'), dir) || path.dirname(dir) !== path.join(home, 'profiles')) {
    throw new RecallError('storage-unsafe')
  }
  const key = createHash('sha256').update(spelling(home)).update('\0').update(spelling(dir)).digest('hex')
  return cacheDirectory === undefined ? { home, dir, key } : { home, dir, key, cacheDirectory: localAbsolute(cacheDirectory) }
}

/** @param {unknown} fault */
export function errorCode(fault) {
  return fault && typeof fault === 'object' && 'code' in fault && typeof fault.code === 'string' ? fault.code : null
}

/** @param {string} entry @param {boolean} directory */
function strictEntry(entry, directory) {
  const stat = fs.lstatSync(entry, { bigint: true, throwIfNoEntry: false })
  if (!stat) return null
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : (!stat.isFile() || stat.nlink !== 1n))
      || spelling(fs.realpathSync.native(entry)) !== spelling(entry)) {
    throw new RecallError('storage-unsafe')
  }
  return stat
}

/** @param {string} dir */
function chain(dir) {
  const list = [dir]
  while (path.dirname(dir) !== dir) {
    dir = path.dirname(dir)
    list.unshift(dir)
  }
  return list
}

// Win32 Node stat does not expose the complete reparse tag or DACL.
// Pass paths on stdin so neither the shell nor errors can print/interpolate them.
const windowsAudit = String.raw`
$ErrorActionPreference = 'Stop'
try {
  $raw = [Console]::ReadLine()
  $config = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($raw)) | ConvertFrom-Json
  $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
  $trusted = @($sid.Value, 'S-1-5-18', 'S-1-5-32-544')
  $denyOthers = [Security.AccessControl.FileSystemRights]'DeleteSubdirectoriesAndFiles, ChangePermissions, TakeOwnership'
  foreach ($p in $config.paths) {
    if ($p.make -and -not [IO.Directory]::Exists($p.entry)) {
      $security = [Security.AccessControl.DirectorySecurity]::new()
      $security.SetOwner($sid)
      $security.SetAccessRuleProtection($true, $false)
      foreach ($owner in $trusted) {
        $who = [Security.Principal.SecurityIdentifier]::new($owner)
        $rule = [Security.AccessControl.FileSystemAccessRule]::new($who, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $security.AddAccessRule($rule)
      }
      [IO.Directory]::CreateDirectory($p.entry, $security) | Out-Null
    }
    $attributes = [IO.File]::GetAttributes($p.entry)
    if ($attributes -band [IO.FileAttributes]::ReparsePoint) { exit 2 }
    if (-not $p.private -and -not $p.guard -and -not $p.owner) { continue }
    $acl = if ($attributes -band [IO.FileAttributes]::Directory) {
      [IO.Directory]::GetAccessControl($p.entry)
    } else {
      [IO.File]::GetAccessControl($p.entry)
    }
    $ownerSid = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if (($p.private -or $p.owner) -and $ownerSid -ne $sid.Value) { exit 3 }
    # Windows can assign the system volume root to the Windows Modules Installer.
    $systemRootOwner = $p.entry -eq [IO.Path]::GetPathRoot($p.entry) -and $ownerSid -eq 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
    if ($p.trustedOwner -and $ownerSid -notin $trusted -and -not $systemRootOwner) { exit 3 }
    if ($p.private -and $p.folder -and -not $acl.AreAccessRulesProtected) { exit 3 }
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if ($p.private -and $rules.Count -eq 0) { exit 3 }
    $guardRights = $denyOthers
    # A drive root cannot be renamed through DELETE permission on that object.
    if ($p.trustedOwner -and $p.entry -ne [IO.Path]::GetPathRoot($p.entry)) {
      $guardRights = $guardRights -bor [Security.AccessControl.FileSystemRights]::Delete
    }
    foreach ($rule in $rules) {
      if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in $trusted) { continue }
      if ($p.private) { exit 3 }
      if ($p.guard -and $rule.PropagationFlags -notmatch 'InheritOnly' -and ($rule.FileSystemRights -band $guardRights)) { exit 3 }
    }
  }
  [Console]::WriteLine('OK')
} catch { exit 4 }
`

// Keep canonical paths for identity checks and use extended-length syntax
// only for native calls. Allow room for SQLite sidecars. .NET Framework can
// already reject directory creation at 248 characters.
/** @param {string} entry */
export function nativePath(entry) {
  return windows && entry.length >= 248 ? path.toNamespacedPath(entry) : entry
}

/** @typedef {{entry:string,private?:boolean,folder?:boolean,make?:boolean,guard?:boolean,owner?:boolean,trustedOwner?:boolean}} AuditPath */
/** @param {AuditPath[]} entries */
function auditWindows(entries) {
  if (!windows || !entries.length) return
  try {
    const root = localAbsolute(process.env.SystemRoot ?? 'C:\\Windows')
    const exe = path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const script = Buffer.from(windowsAudit, 'utf16le').toString('base64')
    const paths = entries.map(item => ({ ...item, entry: nativePath(item.entry) }))
    const data = Buffer.from(JSON.stringify({ paths })).toString('base64')
    const out = execFileSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', script], {
      input: data + '\n', encoding: 'utf8', windowsHide: true, timeout: 8000,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    if (out.trim() !== 'OK') throw new RecallError('storage-unsafe')
  } catch {
    throw new RecallError('storage-unsafe')
  }
}

/** @param {fs.BigIntStats} stat */
function privatePosix(stat) {
  if (!windows && (stat.uid !== BigInt(process.getuid?.() ?? -1) || (stat.mode & 0o077n) !== 0n)) {
    throw new RecallError('storage-unsafe')
  }
}

/** @param {fs.BigIntStats} stat @param {boolean} trustedOwner */
function guardPosix(stat, trustedOwner) {
  const uid = BigInt(process.getuid?.() ?? -1)
  if ((trustedOwner && stat.uid !== uid && stat.uid !== 0n) ||
      ((stat.mode & 0o022n) !== 0n && (stat.mode & 0o1000n) === 0n)) {
    throw new RecallError('storage-unsafe')
  }
}

/** @param {string} file @param {Buffer|string} data */
function createExclusive(file, data) {
  const fd = fs.openSync(file, 'wx', 0o600)
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** @param {string} dir */
function makePrivateDir(dir) {
  try { fs.mkdirSync(dir, { mode: 0o700 }) } catch (fault) {
    if (errorCode(fault) !== 'EEXIST') throw fault
  }
}

/** @param {string} entry @param {boolean} [create] */
export function ownedDirectory(entry, create = false) {
  const dir = localAbsolute(entry)
  const found = strictEntry(dir, true)
  if (!windows && create && !found) makePrivateDir(dir)
  auditWindows([{ entry: dir, private: true, folder: true, make: create && !found }])
  const actual = strictEntry(dir, true)
  if (!actual) throw new RecallError('storage-unsafe')
  privatePosix(actual)
  return dir
}

export class StoragePaths {
  /** @param {ProfileScope} scope */
  constructor(scope) {
    this.scope = scope
    const { home, dir, key, cacheDirectory } = scope
    const validated = profileScope({ home, dir }, cacheDirectory)
    if (validated.key !== key) throw new RecallError('storage-unsafe')
    this.cache = validated.cacheDirectory ?? path.join(home, 'cache')
    this.container = path.join(this.cache, PLUGIN)
    this.root = path.join(this.container, key)
    /** @type {Map<string,string>} */
    this.pins = new Map()
    const profileDirs = new Set([...chain(dir), ...chain(home)])
    // In a separate cache, only the cache path is used for index I/O. The
    // profile remains pinned and its two owned directories are still checked.
    this.guarded = cacheDirectory === undefined ? new Set(profileDirs) : new Set(chain(path.dirname(this.cache)))
    try {
      const dirs = new Set([...profileDirs, ...this.guarded])
      for (const entry of dirs) this.pin(entry)
      if (!windows) {
        const uid = BigInt(process.getuid?.() ?? -1)
        for (const entry of dirs) {
          const stat = strictEntry(entry, true)
          if (!stat || ([home, dir].includes(entry) && stat.uid !== uid)) throw new RecallError('storage-unsafe')
          if (this.guarded.has(entry)) guardPosix(stat, cacheDirectory !== undefined)
        }
      }
      auditWindows([...dirs].map(entry => ({
        entry, owner: entry === home || entry === dir, guard: this.guarded.has(entry),
        trustedOwner: cacheDirectory !== undefined && this.guarded.has(entry),
      })))
      this.prepareDirectories()
    } catch (fault) {
      if (errorCode(fault) === 'ENOSPC' || errorCode(fault) === 'EDQUOT') throw new RecallError('index-unavailable')
      throw new RecallError('storage-unsafe')
    }
  }

  prepareDirectories() {
    this.verifyDirs()
    if (this.scope.cacheDirectory !== undefined) ownedDirectory(this.cache, true)
    else if (!strictEntry(this.cache, true)) makePrivateDir(this.cache)
    this.pin(this.cache)
    this.guarded.add(this.cache)
    if (!windows) {
      const cache = strictEntry(this.cache, true)
      if (!cache || cache.uid !== BigInt(process.getuid?.() ?? -1) || (cache.mode & 0o022n) !== 0n) {
        throw new RecallError('storage-unsafe')
      }
    }
    for (const entry of [this.container, this.root]) {
      this.verifyDirs()
      const existing = strictEntry(entry, true)
      if (!windows && !existing) makePrivateDir(entry)
      auditWindows([{ entry: this.cache, guard: true }, {
        entry, private: true, folder: true, make: !existing,
      }])
      this.pin(entry, true)
    }
  }

  /** @param {string} entry @param {boolean} [privateDir] */
  pin(entry, privateDir = false) {
    const stat = strictEntry(entry, true)
    if (!stat) throw new RecallError('storage-unsafe')
    if (privateDir) privatePosix(stat)
    this.pins.set(entry, `${stat.dev}:${stat.ino}`)
  }

  verifyDirs() {
    for (const [entry, pin] of this.pins) {
      const stat = strictEntry(entry, true)
      if (!stat || `${stat.dev}:${stat.ino}` !== pin) throw new RecallError('storage-unsafe')
      if (this.isPrivateDir(entry)) privatePosix(stat)
      if (!windows && this.scope.cacheDirectory !== undefined && this.guarded.has(entry)) guardPosix(stat, true)
    }
  }

  /** @param {string} entry */
  isPrivateDir(entry) {
    return entry === this.container || entry === this.root ||
      (entry === this.cache && this.scope.cacheDirectory !== undefined)
  }

  /** @param {string} name */
  file(name) {
    if (!FILES.has(name)) throw new RecallError('storage-unsafe')
    const file = path.join(this.root, name)
    if (!isWithin(this.root, file)) throw new RecallError('storage-unsafe')
    return file
  }

  /** @param {string[]} names @param {boolean} [deep] */
  check(names, deep = false) {
    this.verifyDirs()
    /** @type {AuditPath[]} */
    const entries = []
    for (const name of names) {
      const file = this.file(name)
      const stat = strictEntry(file, false)
      if (stat) {
        privatePosix(stat)
        entries.push({ entry: file, private: true })
      }
    }
    if (deep) {
      const directories = [...this.pins.keys()].map(entry => ({
        entry, private: this.isPrivateDir(entry), folder: true, guard: this.guarded.has(entry),
        trustedOwner: this.scope.cacheDirectory !== undefined && this.guarded.has(entry),
      }))
      auditWindows([...directories, ...entries])
      this.verifyDirs()
      for (const { entry } of entries) strictEntry(entry, false)
    }
  }

  /** @param {string} base @param {boolean} [deep] */
  database(base, deep = false) {
    this.check(SUFFIXES.map(suffix => base + suffix), deep)
    return this.file(base)
  }

  /** @param {string} name @param {Buffer|string} data */
  create(name, data) {
    this.check([name])
    createExclusive(this.file(name), data)
  }

  /** @param {string[]} names @param {boolean} [deep] */
  remove(names, deep = true) {
    this.check(names, deep)
    for (const name of names) {
      const file = this.file(name)
      if (strictEntry(file, false)) fs.unlinkSync(file)
    }
  }

  /** @param {string} name @param {boolean} [deep] */
  removeDatabase(name, deep = true) {
    this.remove(SUFFIXES.map(suffix => name + suffix), deep)
  }

  /** @param {string} from @param {string} to @param {()=>void} [authorize] */
  replace(from, to, authorize) {
    this.check([from, to], true)
    authorize?.()
    fs.renameSync(this.file(from), this.file(to))
    this.check([to])
    this.syncDirectory()
  }

  syncDirectory() {
    if (windows) return
    const fd = fs.openSync(this.root, 'r')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  }

  /** @returns {DurableState} */
  readState() {
    this.check(['state.json', 'state.tmp'], true)
    /** @param {string} name @returns {DurableState|null} */
    const read = name => {
      const file = this.file(name)
      const stat = strictEntry(file, false)
      if (!stat) return null
      if (stat.size > 512) throw new RecallError('storage-unsafe')
      try {
        const state = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (Object.keys(state).length !== 3 || typeof state.paused !== 'boolean' ||
            typeof state.clearIntent !== 'boolean' || typeof state.recoveryAttempted !== 'boolean' ||
            (state.clearIntent && !state.paused)) throw new RecallError('storage-unsafe')
        return state
      } catch {
        throw new RecallError('storage-unsafe')
      }
    }
    const committed = read('state.json') ?? {
      paused: this.scope.cacheDirectory !== undefined, clearIntent: false, recoveryAttempted: false,
    }
    const pending = read('state.tmp')
    if (pending && ((!committed.paused && pending.paused) || (!committed.clearIntent && pending.clearIntent) ||
        (!committed.recoveryAttempted && pending.recoveryAttempted))) {
      // A crash after fsync but before rename can leave a restrictive intent
      // here. It must survive restart. An interrupted resume never unpauses.
      if ((committed.paused && !pending.paused) || (committed.clearIntent && !pending.clearIntent) ||
          (committed.recoveryAttempted && !pending.recoveryAttempted)) throw new RecallError('storage-unsafe')
      this.replace('state.tmp', 'state.json')
      return pending
    }
    return committed
  }

  /** @param {DurableState} state */
  writeState(state) {
    this.remove(['state.tmp'], false)
    this.create('state.tmp', JSON.stringify(state))
    this.replace('state.tmp', 'state.json')
  }

  bytes() {
    this.database('index.sqlite')
    return SUFFIXES.reduce((sum, suffix) => {
      const stat = strictEntry(this.file('index.sqlite' + suffix), false)
      return sum + (stat ? Number(stat.size) : 0)
    }, 0)
  }
}
