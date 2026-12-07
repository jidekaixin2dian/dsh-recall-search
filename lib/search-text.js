const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const white = /^\p{White_Space}$/u
const han = /\p{Script=Han}/u
const asciiSpace = /^[\t-\r ]$/u
const nonAscii = /\P{ASCII}/u

/** @typedef {{start:number,end:number}} Range */
/** @typedef {{text:string,points:string[],map:Range[],offsets:number[]}} Normalized */

/**
 * Normalize once, retaining the original UTF-16 extent of each normalized scalar.
 * Lowercasing the complete string preserves context-sensitive mappings (e.g. Σ).
 * @param {string} raw
 * @param {boolean} [mapped]
 * @returns {Normalized}
 */
export function normalizeText(raw, mapped = false) {
  if (!nonAscii.test(raw)) return normalizeAscii(raw, mapped)
  const canonical = raw.normalize('NFKC')
  const lower = canonical.toLowerCase()
  const lowerPoints = [...lower]
  /** @type {Range[]} */
  const source = []
  if (mapped) {
    let rebuilt = ''
    for (const { segment, index } of graphemes.segment(raw)) {
      const normalized = segment.normalize('NFKC')
      rebuilt += normalized
      for (const _point of normalized.toLowerCase()) {
        source.push({ start: index, end: index + segment.length })
      }
    }
    if (rebuilt !== canonical || source.length !== lowerPoints.length) source.length = 0
  }
  /** @type {string[]} */
  const points = []
  /** @type {Range[]} */
  const map = []
  const offsets = [0]
  let spaceStart = -1
  for (const [index, point] of lowerPoints.entries()) {
    if (white.test(point) || point === '\ufeff') {
      if (spaceStart < 0) spaceStart = index
      continue
    }
    if (spaceStart >= 0 && points.length && !(han.test(points.at(-1) ?? '') && han.test(point))) {
      points.push(' ')
      offsets.push(offsets[offsets.length - 1] + 1)
      if (source.length) map.push({ start: source[spaceStart].start, end: source[index - 1].end })
    }
    spaceStart = -1
    points.push(point)
    offsets.push(offsets[offsets.length - 1] + point.length)
    if (source.length) map.push(source[index])
  }
  return { text: points.join(''), points, map, offsets }
}

/** @param {string} raw @param {boolean} mapped @returns {Normalized} */
function normalizeAscii(raw, mapped) {
  const lower = raw.toLowerCase()
  /** @type {Range[]} */
  const map = []
  if (!mapped) {
    const text = lower.trim().replace(/[\t-\r ]+/gu, ' ')
    return { text, points: [...text], map, offsets: Array.from({ length: text.length + 1 }, (_, i) => i) }
  }
  /** @type {string[]} */
  const points = []
  let space = -1
  for (let index = 0; index < lower.length; index += 1) {
    const char = lower[index]
    if (asciiSpace.test(char)) {
      if (space < 0) space = index
      continue
    }
    if (space >= 0 && points.length) {
      points.push(' ')
      map.push({ start: space, end: index })
    }
    space = -1
    points.push(char)
    map.push({ start: index, end: index + 1 })
  }
  return { text: points.join(''), points, map, offsets: Array.from({ length: points.length + 1 }, (_, i) => i) }
}

/** @param {string} query */
export function termsOf(query) {
  return [...new Set(query.split(' ').filter(Boolean))]
}

/** @param {string} text */
export function editLimit(text) {
  const length = [...text].length
  return length < 3 ? 0 : length < 8 ? 1 : 2
}

/**
 * A swap can affect two adjoining pieces. With 2k+1 disjoint pieces, at
 * least one is intact in any match within k edits.
 * @param {string} text
 */
export function seedsOf(text) {
  const points = [...text]
  const k = editLimit(text)
  if (!k) return []
  const count = 2 * k + 1
  return Array.from({ length: count }, (_, i) => {
    const start = Math.floor(points.length * i / count)
    const end = Math.floor(points.length * (i + 1) / count)
    return { text: points.slice(start, end).join(''), start }
  })
}

/** @param {string} text */
export function anchorOf(text) {
  const points = [...text]
  const width = Math.min(3, points.length)
  let start = 0
  let best = -1
  for (let i = 0; i <= points.length - width; i += 1) {
    const gram = points.slice(i, i + width)
    const weight = new Set(gram).size + gram.filter(point => /[^a-z0-9 ]/u.test(point)).length * 2
    if (weight > best) {
      start = i
      best = weight
    }
  }
  return tokenOf(points.slice(start, start + width).join(''))
}

/** @param {string} text */
export function literalAnchors(text) {
  const points = [...text]
  const starts = [0, Math.floor((points.length - 3) / 2), points.length - 3]
  const terms = new Set([anchorOf(text)])
  if (points.length > 3) {
    for (const at of starts) terms.add(tokenOf(points.slice(at, at + 3).join('')))
  }
  return '(' + [...terms].join(' AND ') + ')'
}

/** @param {string} value */
function tokenOf(value) {
  return 'g' + Buffer.from(value).toString('hex')
}

/** @param {Set<string>} out @param {string} field */
export function addGrams(out, field) {
  const points = [...field]
  for (let start = 0; start < points.length; start += 1) {
    let gram = ''
    for (let end = start; end < Math.min(points.length, start + 3); end += 1) {
      gram += points[end]
      out.add(gram)
    }
  }
}

// Convert each distinct gram once across a document's chunks and fields.
/** @param {Set<string>} grams */
export function postingTokens(grams) {
  return Array.from(grams, tokenOf).join(' ')
}

/** @param {string} text @param {number} offset */
export function scalarBoundary(text, offset) {
  if (offset < 0 || offset > text.length) return false
  const after = text.charCodeAt(offset)
  const before = text.charCodeAt(offset - 1)
  return !(before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff)
}

/** @param {string} text @param {number} maxPoints @param {number} maxBytes @param {number} [start] */
export function boundedSlice(text, maxPoints, maxBytes, start = 0) {
  let end = start
  let points = 0
  let bytes = 0
  while (end < text.length && points < maxPoints) {
    const cp = text.codePointAt(end) ?? 0
    const size = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4
    if (bytes + size > maxBytes) break
    bytes += size
    points += 1
    end += size === 4 ? 2 : 1
  }
  return text.slice(start, end)
}

/** @param {string} text @param {Range[]} ranges @param {number} [max] */
export function alignRanges(text, ranges, max = 16) {
  if (!ranges.length) return []
  const segments = asciiGraphemes(text) ? null : graphemes.segment(text)
  /** @type {Range[]} */
  const out = []
  for (const range of ranges.toSorted((a, b) => a.start - b.start || a.end - b.end)) {
    if (range.start < 0 || range.end > text.length || range.start >= range.end) continue
    const first = segments?.containing(range.start)
    const last = segments?.containing(range.end - 1)
    if (segments && (!first || !last)) continue
    const start = first?.index ?? range.start
    const end = last ? last.index + last.segment.length : range.end
    const previous = out.at(-1)
    if (previous && start <= previous.end) previous.end = Math.max(previous.end, end)
    else if (out.length < max) out.push({ start, end })
    else break
  }
  return out
}

/** @param {string} text */
export function asciiGraphemes(text) {
  // ASCII cannot form a multi-scalar grapheme except the CRLF pair.
  return !nonAscii.test(text) && !text.includes('\r')
}
