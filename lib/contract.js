import { randomBytes } from 'node:crypto'
import { normalizeText, termsOf } from './search-text.js'

/** @typedef {'user'|'assistant'} Role */
/** @typedef {'smart'|'exact'|'fuzzy'} Mode */
/** @typedef {'title'|'text'|'attachment'} SearchField */
/** @typedef {'current'|'shadowed'|'log-only'} Surface */
/** @typedef {'none'|'partial'|'complete'} Coverage */
/** @typedef {{requestId?:string}} RequestBase */
/** @typedef {{sessionId:string,title:string|null,cwd:string|null,workspaceId:string|null,workspaceTitle:string|null,createdAt:number|null,live:boolean}} Session */
/** @typedef {{sessionId:string,seq:number,messageId:string,role:Role,type:'user/message'|'assistant/message',time:number|null,surface:Surface}} Msg */
/** @typedef {RequestBase & {query:string,mode?:Mode,field?:SearchField,limit?:number,offset?:number,searchId?:string,cwd?:string|null,roles?:Role[],since?:number,until?:number,currentCwd?:string|null}} Query */
/** @typedef {RequestBase & {searchId:string,sessionId:string,limit?:number,offset?:number}} Expand */
/** @typedef {RequestBase & {sessionId:string,seq:number|null,before?:number,after?:number,textOffset?:number,generation?:string}} Preview */
/** @typedef {RequestBase & {sessionId:string,seq:number,start?:number,end?:number,expectedHash?:string,generation?:string}} Quote */
/** @typedef {RequestBase & {limit?:number,offset?:number,generation?:string}} Facets */
/** @typedef {RequestBase & {full?:boolean}} BuildRequest */
/** @typedef {RequestBase & {buildId?:string,pause?:boolean}} CancelRequest */
/** @typedef {{id:string,trigger:'startup'|'auto'|'manual',mode:'incremental'|'full',status:'running'|'cancelling'|'succeeded'|'partial'|'cancelled'|'failed',startedAt:number,finishedAt:number|null,done:number,total:number|null,failed:number,code:string|null}} Build */
/** @typedef {{'index/stats':RequestBase,'index/build':BuildRequest,'index/cancel':CancelRequest,'index/clear':RequestBase,'index/facets':Facets,'index/query':Query,'index/query/group':Expand,'index/preview':Preview,'quote/resolve':Quote}} Requests */
/** @typedef {keyof Requests} Endpoint */
/** @typedef {{id?:string,principal?:{kind?:string},signal?:AbortSignal}} Peer */

export const BODY_BYTES = 16 * 1024
export const WIRE_BYTES = 20 * 1024
export const BODY_MS = 5_000
export const QUOTE_CHARS = 8000
export const QUOTE_BYTES = 32768
export const API_PREFIX = '/plugins/dsh-recall-search/api'
export const RPC_CHANNEL = '/dsh-recall-search'

export const httpErrors = Object.freeze({
  'invalid-json': 400, 'invalid-argument': 400,
  unauthenticated: 401, forbidden: 403,
  'endpoint-not-found': 404, 'not-found': 404, 'source-gone': 404,
  'method-not-allowed': 405, 'length-required': 411, 'payload-too-large': 413, 'unsupported-media-type': 415,
  'stale-result': 409, 'stale-build': 409, 'index-busy': 409, 'preview-required': 409,
  'bad-range': 422, 'no-text': 422, 'quote-too-large': 422, 'rate-limited': 429,
  cancelled: 499, timeout: 504, 'index-unavailable': 503, 'index-degraded': 503,
  'storage-unsafe': 503, 'source-unavailable': 503, 'clear-failed': 500, internal: 500,
})
/** @typedef {keyof typeof httpErrors} ErrorName */
/** @typedef {{ok:false,error:{code:`recall/${ErrorName}`,message:`recall/${ErrorName}`,details:Record<string,string|number>}}} Failure */

/** @param {unknown} n @returns {n is number} */
export function uint(n) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && !Object.is(n, -0)
}

/** @param {number} max @param {number} [min] */
const count = (max, min = 0) => (/** @type {unknown} */ value) => uint(value) && value >= min && value <= max
/** @param {unknown} value */
const bool = value => typeof value === 'boolean'
/** @param {unknown} value */
const opaque = value => typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/u.test(value)
/** @param {unknown} value */
const requestId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/u.test(value)
/** @param {unknown} value */
const hash = value => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/u.test(value)
/** @param {unknown} value @param {number} max */
const utf8 = (value, max) => typeof value === 'string' && value.length <= max && value.isWellFormed() && Buffer.byteLength(value) <= max
/** @param {unknown} value @returns {value is string} */
export const sessionId = value => typeof value === 'string' && value.length > 0 && utf8(value, 512) && !/\p{Cc}/u.test(value)
/** @param {unknown} value */
const cwd = value => value === null || (typeof value === 'string' && value.length > 0 && utf8(value, 4096) && !/\p{Cc}/u.test(value))
/** @param {unknown} value */
const query = value => typeof value === 'string' && utf8(value, 4096) && !value.includes('\0')
  && [...value].length <= 256 && normalizeText(value).text.split(' ').filter(Boolean).length <= 16
/** @param {unknown} value */
const mode = value => value === 'smart' || value === 'exact' || value === 'fuzzy'
/** @param {unknown} value */
const field = value => value === 'title' || value === 'text' || value === 'attachment'
/** @param {unknown} value */
const roles = value => Array.isArray(value) && value.length >= 1 && value.length <= 2
  && [...value].every(role => role === 'user' || role === 'assistant') && new Set(value).size === value.length
const limit = count(100, 1)
const offset = count(500)
const context = count(5)

/** @typedef {(value:unknown)=>boolean} Validator */
/** @typedef {{fields:Record<string,Validator>,required?:string[]}} Schema */
/** @type {Record<Endpoint,Schema>} */
const schemas = Object.freeze({
  'index/stats': { fields: {} },
  'index/build': { fields: { full: bool } },
  'index/cancel': { fields: { buildId: opaque, pause: bool } },
  'index/clear': { fields: {} },
  'index/facets': { fields: { generation: opaque, limit, offset: uint } },
  'index/query': { fields: { query, mode, field, limit, offset, searchId: opaque, cwd, roles, since: uint, until: uint, currentCwd: cwd }, required: ['query'] },
  'index/query/group': { fields: { sessionId, searchId: opaque, limit, offset }, required: ['searchId', 'sessionId'] },
  'index/preview': { fields: { sessionId, seq: value => value === null || uint(value), before: context, after: context, textOffset: uint, generation: opaque }, required: ['sessionId', 'seq'] },
  'quote/resolve': { fields: { sessionId, seq: uint, start: uint, end: uint, expectedHash: hash, generation: opaque }, required: ['sessionId', 'seq'] },
})
const knownFields = new Set(['requestId', ...Object.values(schemas).flatMap(schema => Object.keys(schema.fields))])

export class RecallError extends Error {
  /** @param {ErrorName} name @param {Record<string,string|number>} [details] */
  constructor(name, details = {}) {
    super(`recall/${name}`)
    this.kind = name
    this.details = details
  }
}

/** @param {unknown} error @param {AbortSignal} [signal] @returns {Failure} */
export function failure(error, signal) {
  const fault = signal?.aborted ? signal.reason : error
  const safe = fault instanceof RecallError && Object.hasOwn(httpErrors, fault.kind)
    ? fault : new RecallError(signal?.aborted ? 'cancelled' : 'internal')
  const code = /** @type {const} */ (`recall/${safe.kind}`)
  /** @type {Record<string,string|number>} */
  const details = {}
  const data = safe.details
  if (safe.kind === 'invalid-argument' && typeof data.field === 'string' && knownFields.has(data.field)) details.field = data.field
  if (safe.kind === 'index-busy' && typeof data.buildId === 'string' && opaque(data.buildId)) details.buildId = data.buildId
  if (safe.kind === 'rate-limited' && uint(data.retryAfterMs)) details.retryAfterMs = data.retryAfterMs
  if (safe.kind === 'quote-too-large' && uint(data.chars) && uint(data.bytes)) {
    Object.assign(details, { chars: data.chars, bytes: data.bytes, maxChars: QUOTE_CHARS, maxBytes: QUOTE_BYTES })
  }
  return { ok: false, error: { code, message: code, details } }
}

/** @param {string} [field] */
function invalid(field) {
  throw new RecallError('invalid-argument', field ? { field } : undefined)
}

/** @param {unknown} endpoint @returns {endpoint is Endpoint} */
export function isEndpoint(endpoint) {
  return typeof endpoint === 'string' && Object.hasOwn(schemas, endpoint)
}

/** @param {unknown} value @returns {value is Record<string,unknown>} */
export function record(value) {
  if (!value || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * @template {Endpoint} E
 * @param {E} endpoint
 * @param {unknown} value
 * @returns {Requests[E]}
 */
export function validate(endpoint, value) {
  if (!isEndpoint(endpoint)) throw new RecallError('endpoint-not-found')
  if (!record(value)) throw new RecallError('invalid-argument')
  let json
  try {
    json = JSON.stringify(value)
  } catch {
    throw new RecallError('invalid-json')
  }
  if (typeof json !== 'string') throw new RecallError('invalid-argument')
  if (Buffer.byteLength(json) > BODY_BYTES) throw new RecallError('payload-too-large')
  const schema = schemas[endpoint]
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string') throw new RecallError('invalid-argument')
    const validator = key === 'requestId' ? requestId : Object.hasOwn(schema.fields, key) ? schema.fields[key] : null
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!validator || !descriptor || !('value' in descriptor) || !validator(descriptor.value)) invalid(key)
  }
  for (const key of schema.required ?? []) {
    if (!Object.hasOwn(value, key)) invalid(key)
  }
  if (endpoint === 'index/query') {
    if (value.field === 'title' && value.roles !== undefined) invalid('roles')
    if (uint(value.offset) && value.offset > 0 && !value.searchId) invalid('searchId')
    if (uint(value.since) && uint(value.until) && value.since > value.until) invalid('until')
  }
  if (endpoint === 'index/facets' && uint(value.offset) && value.offset > 0 && !value.generation) invalid('generation')
  if (endpoint === 'index/preview' && value.seq === null) {
    for (const key of ['before', 'after', 'textOffset']) {
      if (Object.hasOwn(value, key)) invalid(key)
    }
  }
  if (endpoint === 'quote/resolve' && (value.start !== undefined || value.end !== undefined)) {
    if (!uint(value.start)) invalid('start')
    if (!uint(value.end)) invalid('end')
    if (!value.expectedHash) invalid('expectedHash')
    if (Number(value.start) >= Number(value.end)) throw new RecallError('bad-range')
  }
  return /** @type {Requests[E]} */ (/** @type {unknown} */ (value))
}

/** @param {Peer|null|undefined} peer @returns {asserts peer is Peer} */
export function requireOwner(peer) {
  if (!peer || !(peer.signal instanceof AbortSignal) || peer.signal.aborted) throw new RecallError('unauthenticated')
  if (peer.principal?.kind !== 'owner') throw new RecallError('forbidden')
}

export function token() { return randomBytes(16).toString('base64url') }

/** @param {AbortSignal|undefined} signal */
export function checkAbort(signal) {
  if (signal?.aborted) {
    throw signal.reason instanceof RecallError ? signal.reason : new RecallError('cancelled')
  }
}

/** @param {string} text */
export function isBlankQuery(text) {
  return !termsOf(normalizeText(text).text).length
}
