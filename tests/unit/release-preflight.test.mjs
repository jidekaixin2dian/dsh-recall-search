import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { validateChangelog } from '../../scripts/release-preflight.mjs'

const root = path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url))))

test('release changelog has a publishable section for the package version', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  const section = validateChangelog(fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8'), manifest.version)
  assert.match(section, /^### 中文/mu)
  assert.match(section, /^### English/mu)
  assert(section.indexOf('### 中文') < section.indexOf('### English'))
})

test('release preflight rejects missing, empty and draft status sections', () => {
  const good = '# Changelog\n\n## 1.2.3 — 2026-12-28\n\n### 中文\n\n- 已就绪。\n'
  assert.match(validateChangelog(good, '1.2.3'), /已就绪/u)
  assert.throws(() => validateChangelog('# Changelog\n', '1.2.3'), /missing a section/u)
  assert.throws(() => validateChangelog('# Changelog\n\n## 1.2.3\n\n## 1.0.0\n\n- old\n', '1.2.3'), /is empty/u)
  for (const phrase of ['本地构建', '未发布', 'unpublished', 'local build', 'TODO']) {
    assert.throws(() => validateChangelog(`# Changelog\n\n## 1.2.3\n\n${phrase}\n`, '1.2.3'), /draft status/u)
  }
})
