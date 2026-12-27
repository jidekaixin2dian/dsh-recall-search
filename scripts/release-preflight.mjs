import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** @param {string} text @param {string} version */
export function validateChangelog(text, version) {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(version)) throw new Error('Release version must be semver')
  const escaped = version.replaceAll('.', '\\.')
  const heading = new RegExp(`^## ${escaped}(?:\\s+[—-]\\s+[^\\r\\n]+)?\\s*$`, 'mu').exec(text)
  if (!heading) throw new Error(`CHANGELOG is missing a section for ${version}`)
  const rest = text.slice(heading.index + heading[0].length)
  const next = /^## /mu.exec(rest)
  const section = (next ? rest.slice(0, next.index) : rest).trim()
  if (!section) throw new Error(`CHANGELOG section for ${version} is empty`)
  for (const status of [/本地构建/u, /未发布/u, /unpublished/iu, /local build/iu, /\bTODO\b/iu]) {
    if (status.test(section)) throw new Error(`CHANGELOG section for ${version} contains draft status text`)
  }
  return section
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const section = validateChangelog(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), manifest.version)
  console.log(`Release preflight passed for ${manifest.version} (${section.split(/\r?\n/u).length} lines).`)
}
