import { RecallError } from './contract.js'
import { alignRanges, anchorOf, asciiGraphemes, boundedSlice, editLimit, literalAnchors, normalizeText, scalarBoundary, seedsOf, termsOf } from './search-text.js'

/** @typedef {import('./contract.js').Query} Query */
/** @typedef {import('./contract.js').Session} Session */
/** @typedef {import('./contract.js').Role} Role */
/** @typedef {import('./contract.js').Surface} Surface */
/** @typedef {import('./search-text.js').Range} Range */
/** @typedef {import('./indexer.js').Field} Field */
/** @typedef {'exact'|'phrase'|'all_terms'|'partial'|'fuzzy'} MatchType */
/** @typedef {'title'|'content'|'both'} MatchSource */
/** @typedef {{type:MatchType,ranges:Range[],coverage:number,distance:number}} Match */
/** @typedef {{fields:Field[],session:Session,titleTime:number|null,seq:number,messageId:string|null,role:Role|null,type:'session/title'|'user/message'|'assistant/message',time:number|null,surface:Surface|null}} Candidate */
/** @typedef {{snippet:string,snippetStart:number,fieldLength:number,ranges:Range[]}} Snippet */
/** @typedef {Snippet & {kind:'title'|'message',sessionId:string,seq:number|null,messageId:string|null,role:Role|null,type:Candidate['type'],time:number|null,surface:Surface|null,snippetField:'title'|'text'|'attachment',attachmentIndex:number|null,matchType:MatchType,matchSource:MatchSource}} Hit */
/** @typedef {Session & {hits:Hit[],totalHits:number,titleRanges:Range[]}} Group */

const TIER = { exact: 0, phrase: 1, all_terms: 2, partial: 3, fuzzy: 4 }
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const FALSE_DISTANCE = 127

/** @param {Query} query */
export function searchPlan(query) {
  const phrase = normalizeText(query.query).text
  const mode = query.mode ?? 'smart'
  const terms = termsOf(phrase)
  const exact = literalAnchors(query.query)
  const literal = new Set([exact])
  const fuzzy = mode === 'fuzzy' ? [phrase, ...terms] : [phrase]
  const seeds = mode === 'exact' ? [] : fuzzy.flatMap(seedsOf)
  const evidence = new Set()
  if (seeds.length) {
    for (const text of fuzzy) {
      const points = [...text]
      for (const width of [2, 3]) {
        const step = Math.max(1, Math.ceil(points.length / 16))
        for (let i = 0; i + width <= points.length && evidence.size < 32; i += step) {
          evidence.add(points.slice(i, i + width).join(''))
        }
      }
    }
  }
  if (mode !== 'exact' && phrase) {
    for (const value of [phrase, ...terms]) literal.add(literalAnchors(value))
  }
  const anchors = new Set([...literal, ...seeds.map(seed => anchorOf(seed.text))])
  return { mode, raw: query.query, phrase, terms, exact, literal: [...literal], anchors: [...anchors],
    seeds: [...new Set(seeds.map(seed => seed.text))], evidence: [...evidence] }
}

/** @param {string} field @param {string} value */
function occurrences(field, value) {
  /** @type {Range[]} */
  const ranges = []
  if (!value) return ranges
  let from = 0
  while (ranges.length < 32) {
    const start = field.indexOf(value, from)
    if (start < 0) break
    from = start + value.length
    ranges.push({ start, end: from })
  }
  return ranges
}

/** @param {number[]} sorted @param {number} value */
function lowerBound(sorted, value) {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (sorted[mid] < value) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * True thresholded Damerau–Levenshtein distance to all eligible end positions
 * of a window. Cells outside the diagonal band already cost more than k.
 * @param {string[]} needle @param {string[]} haystack @param {number} start @param {number} k
 * @param {Uint8Array} matrix
 */
function distanceAt(needle, haystack, start, k, matrix) {
  const m = needle.length
  const n = Math.min(m + k, haystack.length - start)
  const width = k * 2 + 1
  /** @param {number} i @param {number} j */
  const get = (i, j) => i < 0 || j < 0 || Math.abs(i - j) > k ? FALSE_DISTANCE : matrix[i * width + j - i + k]
  /** @param {number} i @param {number} j @param {number} cost */
  const set = (i, j, cost) => { matrix[i * width + j - i + k] = cost }
  /** @type {Map<string,number>} */
  const previousNeedle = new Map()
  /** @type {Map<string,number>} */
  const leftOfBand = new Map()
  for (let j = 0; j <= Math.min(k, n); j += 1) set(0, j, j)
  for (let i = 1; i <= m; i += 1) {
    const a = needle[i - 1]
    const from = Math.max(1, i - k)
    if (from > 1) leftOfBand.set(haystack[start + from - 2], from - 1)
    if (i <= k) set(i, 0, i)
    let latestB = leftOfBand.get(a) ?? 0
    for (let j = from; j <= Math.min(n, i + k); j += 1) {
      const b = haystack[start + j - 1]
      const prevA = previousNeedle.get(b) ?? 0
      const swap = get(prevA - 1, latestB - 1) + (i - prevA - 1) + 1 + (j - latestB - 1)
      set(i, j, Math.min(FALSE_DISTANCE, get(i - 1, j) + 1, get(i, j - 1) + 1,
        get(i - 1, j - 1) + Number(a !== b), swap))
      if (a === b) latestB = j
    }
    previousNeedle.set(a, i)
  }
  let best = k + 1
  let end = m
  for (let j = m - k; j <= n; j += 1) {
    const cost = get(m, j)
    if (cost < best || (cost === best && Math.abs(m - j) < Math.abs(m - end))) {
      best = cost
      end = j
    }
  }
  return best <= k ? { distance: best, end: end + start } : null
}

/** @param {import('./search-text.js').Normalized} field @param {string} value @param {()=>void} guard */
export function fuzzyWindow(field, value, guard) {
  const k = editLimit(value)
  if (!k) return null
  const exact = field.text.indexOf(value)
  if (exact >= 0) return { distance: 0, range: { start: exact, end: exact + value.length } }
  const needle = [...value]
  if (field.points.length < needle.length - k) return null
  const attempted = new Set()
  const matrix = new Uint8Array((needle.length + 1) * (k * 2 + 1))
  /** @type {{distance:number,range:Range}|null} */
  let best = null
  let probes = 0
  for (const seed of seedsOf(value)) {
    let next = 0
    while (next <= field.text.length) {
      const found = field.text.indexOf(seed.text, next)
      if (found < 0) break
      next = found + 1
      if (probes++ % 32 === 0) guard()
      const aligned = lowerBound(field.offsets, found) - seed.start
      for (let start = Math.max(0, aligned - k); start <= Math.min(field.points.length - needle.length + k, aligned + k); start += 1) {
        if (best?.distance === 1 && field.offsets[start] >= best.range.start) break
        if (attempted.has(start)) continue
        attempted.add(start)
        const match = distanceAt(needle, field.points, start, k, matrix)
        if (!match) continue
        const range = { start: field.offsets[start], end: field.offsets[match.end] }
        if (!best || match.distance < best.distance || (match.distance === best.distance && range.start < best.range.start)) {
          best = { distance: match.distance, range }
        }
      }
    }
  }
  return best
}

/** @param {string} raw @param {ReturnType<typeof searchPlan>} plan @param {()=>void} guard @returns {Match|null} */
function verifyField(raw, plan, guard) {
  const exact = occurrences(raw, plan.raw)
  if (exact.length) return { type: 'exact', ranges: alignRanges(raw, exact), coverage: 0, distance: 0 }
  if (plan.mode === 'exact') return null
  const normalized = normalizeText(raw)
  const phrase = occurrences(normalized.text, plan.phrase)
  /** @param {MatchType} type @param {Range[]} ranges @param {number} [coverage] @param {number} [distance] @returns {Match} */
  const withMap = (type, ranges, coverage = 0, distance = 0) => {
    const mapped = normalizeText(raw, true)
    const originals = mapped.map.length ? ranges.flatMap(range => {
      const first = mapped.map[lowerBound(mapped.offsets, range.start)]
      const last = mapped.map[lowerBound(mapped.offsets, range.end) - 1]
      return first && last ? [{ start: first.start, end: last.end }] : []
    }) : []
    return { type, ranges: alignRanges(raw, originals), coverage, distance }
  }
  if (phrase.length) return withMap('phrase', phrase)

  const literal = plan.terms.map(term => occurrences(normalized.text, term))
  const covered = literal.filter(ranges => ranges.length).length
  const quorum = Math.ceil(plan.terms.length / 2)
  if (covered && covered >= quorum) {
    return withMap(covered === plan.terms.length ? 'all_terms' : 'partial', literal.flat(), covered)
  }
  /** @type {{ranges:Range[],coverage:number,distance:number}|null} */
  let fuzzy = null
  const window = fuzzyWindow(normalized, plan.phrase, guard)
  if (window?.distance) fuzzy = { ranges: [window.range], coverage: plan.terms.length, distance: window.distance }
  if (plan.mode === 'fuzzy' && plan.terms.length > 1) {
    const ranges = literal.flat()
    let distance = 0
    let matches = covered
    for (const [index, term] of plan.terms.entries()) {
      if (literal[index].length) continue
      const match = fuzzyWindow(normalized, term, guard)
      if (!match?.distance) continue
      matches += 1
      distance += match.distance
      ranges.push(match.range)
    }
    if (matches >= quorum && distance && (!fuzzy || distance < fuzzy.distance)) fuzzy = { ranges, coverage: matches, distance }
  }
  return fuzzy ? withMap('fuzzy', fuzzy.ranges, fuzzy.coverage, fuzzy.distance) : null
}

/** @param {Match} a @param {Match} b */
function compareMatching(a, b) {
  return TIER[a.type] - TIER[b.type] || (a.type === 'partial' ? b.coverage - a.coverage : a.distance - b.distance)
}

/** @param {Field} field @param {Range[]} ranges @returns {Snippet} */
export function makeSnippet(field, ranges) {
  const { raw } = field
  const first = ranges[0]
  let start = first?.start ?? 0
  if (asciiGraphemes(raw)) {
    if (!first || first.end - start <= 168) start = Math.max(0, start - 72)
    const end = Math.min(raw.length, start + 240)
    return { snippet: raw.slice(start, end), snippetStart: start, fieldLength: field.length,
      ranges: excerptRanges(ranges, start, end) }
  }
  const context = first && start + boundedSlice(raw, 168, 672, start).length < first.end ? 0 : 72
  for (let i = 0; start > 0 && i < context; i += 1) {
    start -= 1
    if (!scalarBoundary(raw, start)) start -= 1
  }
  const placement = segments.segment(raw)
  start = placement.containing(start)?.index ?? start
  const slice = boundedSlice(raw, 240, 960, start)
  let end = start + slice.length
  const cut = placement.containing(end)
  if (cut && cut.index > start) end = cut.index
  const highlights = cut && cut.index === start ? [] : excerptRanges(ranges, start, end)
  return { snippet: raw.slice(start, end), snippetStart: start, fieldLength: field.length, ranges: highlights }
}

/** @param {Range[]} ranges @param {number} start @param {number} end */
function excerptRanges(ranges, start, end) {
  return ranges.filter(range => range.start < end && range.end > start)
    .map(range => ({ start: Math.max(0, range.start - start), end: Math.min(end, range.end) - start }))
}

/** @typedef {{match:Match,hit:Hit,session:Session}} Ranked */
/** @param {Candidate} candidate @param {ReturnType<typeof searchPlan>} plan @param {()=>void} guard @returns {Ranked|null} */
function candidateHit(candidate, plan, guard) {
  /** @type {{match:Match,field:Field}|null} */
  let best = null
  for (const field of candidate.fields) {
    guard()
    const match = verifyField(field.raw, plan, guard)
    if (match && (!best || compareMatching(match, best.match) < 0)) best = { match, field }
    if (best?.match.type === 'exact') break
  }
  if (!best) return null
  const { session, seq, messageId, role, type, time, surface } = candidate
  const isTitle = seq === -1
  const { match, field } = best
  return {
    match, session,
    hit: {
      ...makeSnippet(field, match.ranges), kind: isTitle ? 'title' : 'message',
      sessionId: session.sessionId, seq: isTitle ? null : seq, messageId, role, type, time, surface,
      matchType: match.type, matchSource: isTitle ? 'title' : 'content',
      snippetField: isTitle ? 'title' : field.index < 0 ? 'text' : 'attachment',
      attachmentIndex: field.index < 0 ? null : field.index,
    },
  }
}

/** @param {string} a @param {string} b */
export const compareId = (a, b) => a < b ? -1 : Number(a > b)

/**
 * @param {Candidate[]} rows @param {Query} query @param {number} deadline
 * @param {Int32Array} [cancelled]
 * @returns {Group[]}
 */
export function rankCandidates(rows, query, deadline, cancelled) {
  const plan = searchPlan(query)
  const guard = () => {
    if (cancelled && Atomics.load(cancelled, 0)) throw new RecallError('cancelled')
    if (Date.now() >= deadline) throw new RecallError('timeout')
  }
  /** @param {Ranked} a @param {Ranked} b */
  const compare = (a, b) => compareMatching(a.match, b.match)
    || Number(b.hit.kind === 'title') - Number(a.hit.kind === 'title')
    || Number(Boolean(query.currentCwd && b.session.cwd === query.currentCwd)) - Number(Boolean(query.currentCwd && a.session.cwd === query.currentCwd))
    || (b.hit.time ?? -1) - (a.hit.time ?? -1)
    || compareId(a.hit.sessionId, b.hit.sessionId) || (a.hit.seq ?? -1) - (b.hit.seq ?? -1)
  /** @type {Map<string,{session:Session,content:Ranked[],title:Ranked|null,titleTime:number|null}>} */
  const sessions = new Map()
  for (const row of rows) {
    guard()
    const result = candidateHit(row, plan, guard)
    if (!result) continue
    const id = row.session.sessionId
    const group = sessions.get(id) ?? { session: row.session, content: [], title: null, titleTime: row.titleTime }
    if (row.seq === -1) group.title = result
    else group.content.push(result)
    sessions.set(id, group)
  }
  /** @type {{best:Ranked,group:Group}[]} */
  const ranked = []
  for (const group of sessions.values()) {
    guard()
    let titleMatch = group.title
    if (!query.field && !titleMatch && group.content.length && group.session.title !== null &&
        (query.since === undefined || (group.titleTime !== null && group.titleTime >= query.since)) &&
        (query.until === undefined || (group.titleTime !== null && group.titleTime <= query.until))) {
      const annotation = verifyField(group.session.title, plan, guard)
      if (annotation) {
        titleMatch = { session: group.session, match: annotation, hit: {
          ...makeSnippet({ raw: group.session.title, length: group.session.title.length, index: -1 }, annotation.ranges),
          kind: 'title', sessionId: group.session.sessionId, seq: null, messageId: null,
          role: null, type: 'session/title', time: group.titleTime, surface: null,
          snippetField: 'title', attachmentIndex: null, matchType: annotation.type, matchSource: 'title',
        } }
      }
    }
    const all = group.content.length ? group.content : group.title ? [group.title] : []
    all.sort(compare)
    const strongest = all[0]
    if (!strongest) continue
    const best = titleMatch && compare(titleMatch, strongest) < 0 ? titleMatch : strongest
    const hits = all.map(item => item.hit.kind === 'message' && titleMatch
      ? { ...item.hit, matchSource: /** @type {const} */ ('both') } : item.hit)
    ranked.push({ best, group: { ...group.session, titleRanges: titleMatch?.match.ranges ?? [], hits, totalHits: hits.length } })
  }
  return ranked.sort((a, b) => compare(a.best, b.best)).map(({ group }) => group)
}
