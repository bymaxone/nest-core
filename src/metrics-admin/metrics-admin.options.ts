/**
 * @fileoverview The options of the metrics administration surface, and the one place they are
 * validated and given their defaults. Every bound the services enforce is resolved here, at
 * registration, so a bad value fails the boot rather than the first read.
 * @layer Configuration
 */
import { describeValue, isPlainRecord } from '../option-validation'
import { MetricsAdminConfigError } from './metrics-admin.error'

/** The longest a fixed selector value, or a filter value, may be. */
export const MAX_LABEL_VALUE_LENGTH = 256

/** Prometheus refuses a range query with more than this many points; a larger `maxPoints` cannot succeed. */
export const MAX_POINTS_CEILING = 11_000

/** The largest `topN` a host may configure. */
export const MAX_TOP_N_CEILING = 50

/** A label name as Prometheus accepts it, and not one of its reserved `__` names. */
const LABEL_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/

/** What a `selector` must be, for a refusal. */
const WHOLE_RECORD_RULE = 'must be a plain object whose every member is an own enumerable value'

/** What a query's `filters` must be, for a refusal. */
export const FILTER_RECORD_RULE = 'must be an object whose every member is an own enumerable value'

/** Whether every own key of `value` is a string naming an enumerable data property. */
function hasDeclaredMembers(value: object): boolean {
  return Reflect.ownKeys(value).every((key) => {
    const member = Object.getOwnPropertyDescriptor(value, key)
    return typeof key === 'string' && member?.enumerable === true && 'value' in member
  })
}

/**
 * Whether `value` is a plain object of declared values only. `Object.entries` reads an inherited,
 * hidden or symbol member as absent, and an absent label equality widens a query; a getter is code
 * rather than a declared value.
 */
function isWholeRecord(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  return hasDeclaredMembers(value)
}

/**
 * Whether every string key on the prototypes of `value` names a non-enumerable method, `__proto__`
 * aside. An accessor or a value found there is a member `Object.entries` would leave out.
 */
function inheritsOnlyMethods(value: object): boolean {
  const prototype = Object.getPrototypeOf(value) as object | null
  if (prototype === null) return true
  const methodsOnly = Reflect.ownKeys(prototype).every((key) => {
    const member = Object.getOwnPropertyDescriptor(prototype, key)
    if (typeof key === 'symbol' || key === '__proto__') return true
    return member?.enumerable === false && typeof member.value === 'function'
  })
  return methodsOnly && inheritsOnlyMethods(prototype)
}

/**
 * Whether `value` holds its filters as declared values of its own, whatever its class: a request
 * pipeline hands over class instances.
 */
export function isFilterRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  return inheritsOnlyMethods(value) && hasDeclaredMembers(value)
}

/** Whether `value` holds a control character no PromQL escape covers (tab, line feed and carriage return have one). */
export function hasUnescapable(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0)
    if ((code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f)
      return true
  }
  return false
}

/** What a host passes to `MetricsAdminModule.forRoot`. */
export interface MetricsAdminOptions {
  /** Base URL of the Prometheus-compatible store: absolute `http(s)`, no credentials, query or fragment. Unset: reads refuse with `core.not_configured`. */
  readonly storeUrl?: string
  /** The `Authorization` header value sent to the store. Never logged, returned or put in an error. */
  readonly authorization?: string
  /** Fixed label equalities appended to every query, for a store shared with other services. Cannot be overridden by a caller. */
  readonly selector?: Readonly<Record<string, string>>
  /** The store's scrape interval; the rate window is at least four scrapes. Default `15`. */
  readonly scrapeIntervalSeconds?: number
  /** How long the store keeps samples, reported by `describeConfig`. Default `360` (Prometheus' 15 days). */
  readonly retentionHours?: number
  /** The widest `to - from` a read accepts, in milliseconds. Default 24 hours. */
  readonly maxWindowMs?: number
  /** The most points one series may hold: `(to - from) / step` is checked before any request. Default `1500`. */
  readonly maxPoints?: number
  /** The request deadline in milliseconds. Default `10000`. */
  readonly timeoutMs?: number
  /** The most response bytes read, counted as they stream. Default 4 MiB. */
  readonly maxResponseBytes?: number
  /** Series kept when a caller names none; the rest fold into one remainder series. Default `8`. */
  readonly topN?: number
  /** The largest `topN` a caller may ask for. Default `20`. */
  readonly maxTopN?: number
  /** A `fetch` to use instead of the global one. */
  readonly fetch?: typeof fetch
  /** Register globally. Default `false`: an administration surface is wired where it is used. */
  readonly isGlobal?: boolean
}

/** The validated options the services read. */
export interface ResolvedMetricsAdminOptions {
  /** The base URL without a trailing slash, or `undefined` when no store is configured. */
  readonly storeUrl: string | undefined
  readonly authorization: string | undefined
  /** Validated `[name, value]` equalities. */
  readonly selector: readonly (readonly [string, string])[]
  readonly scrapeIntervalSeconds: number
  readonly retentionHours: number
  readonly maxWindowMs: number
  readonly maxPoints: number
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly topN: number
  readonly maxTopN: number
  readonly fetch: typeof fetch | undefined
  readonly isGlobal: boolean
}

const KNOWN = new Set([
  'storeUrl',
  'authorization',
  'selector',
  'scrapeIntervalSeconds',
  'retentionHours',
  'maxWindowMs',
  'maxPoints',
  'timeoutMs',
  'maxResponseBytes',
  'topN',
  'maxTopN',
  'fetch',
  'isGlobal'
])

/** An integer option in `[1, max]`, or `fallback` when unset. */
function bounded(name: string, value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new MetricsAdminConfigError(
      name,
      `must be an integer from 1 to ${max}, received ${describeValue(value)}`
    )
  }
  return value
}

/** Whether `name` is a label name a query may use. */
export function isLabelName(name: string): boolean {
  return LABEL_NAME.test(name) && !name.startsWith('__')
}

/** The store URL: absolute http(s) with no credentials, query or fragment, trailing slash removed. */
function storeUrlOption(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') {
    throw new MetricsAdminConfigError(
      'storeUrl',
      `must be a string, received ${describeValue(value)}`
    )
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new MetricsAdminConfigError('storeUrl', 'must be an absolute URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new MetricsAdminConfigError('storeUrl', 'must use http or https')
  }
  if (url.username !== '' || url.password !== '') {
    throw new MetricsAdminConfigError('storeUrl', 'must not carry credentials: use authorization')
  }
  // The text, not the parsed URL: a bare `?` or `#` parses to an empty query or fragment.
  if (value.includes('?') || value.includes('#')) {
    throw new MetricsAdminConfigError('storeUrl', 'must not carry a query or a fragment')
  }
  return url.href.replace(/\/+$/, '')
}

/**
 * The `authorization` value: one `Headers` accepts. `fetch` quotes a value it refuses in its error,
 * so the refusal belongs at registration, in words that hold none of it.
 */
function authorizationOption(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value === '') {
    throw new MetricsAdminConfigError('authorization', 'must be a non-empty string')
  }
  try {
    new Headers({ authorization: value })
  } catch {
    throw new MetricsAdminConfigError('authorization', 'must be a valid HTTP header value')
  }
  return value
}

/** The fixed selector: label names that are valid and values that are bounded strings. */
function selectorOption(value: unknown): readonly (readonly [string, string])[] {
  if (value === undefined || value === null) return []
  if (!isPlainRecord(value)) {
    throw new MetricsAdminConfigError(
      'selector',
      `must be an object, received ${describeValue(value)}`
    )
  }
  if (!isWholeRecord(value)) throw new MetricsAdminConfigError('selector', WHOLE_RECORD_RULE)
  return Object.entries(value).map(([name, label]) => {
    if (!isLabelName(name))
      throw new MetricsAdminConfigError('selector', 'has a name that is not a label name')
    if (typeof label !== 'string' || label.length === 0 || label.length > MAX_LABEL_VALUE_LENGTH) {
      throw new MetricsAdminConfigError(
        'selector',
        `has a value that is not a string of 1 to ${MAX_LABEL_VALUE_LENGTH} characters`
      )
    }
    if (hasUnescapable(label)) {
      throw new MetricsAdminConfigError('selector', 'has a value with a control character')
    }
    return [name, label] as const
  })
}

/**
 * Validate the options and give each its default.
 *
 * @param given - What the host passed.
 * @returns The resolved options.
 * @throws {MetricsAdminConfigError} When an option is malformed; the message names the option, never its value.
 */
export function resolveMetricsAdminOptions(given: unknown): ResolvedMetricsAdminOptions {
  if (given === undefined || given === null) given = {}
  if (!isPlainRecord(given)) {
    throw new MetricsAdminConfigError(
      'options',
      `must be an object, received ${describeValue(given)}`
    )
  }
  const stray = Object.keys(given).find((key) => !KNOWN.has(key))
  if (stray !== undefined) throw new MetricsAdminConfigError('options', 'has an unknown option')
  const raw = given as MetricsAdminOptions
  if (raw.fetch !== undefined && typeof raw.fetch !== 'function') {
    throw new MetricsAdminConfigError('fetch', 'must be a function')
  }
  if (raw.isGlobal !== undefined && typeof raw.isGlobal !== 'boolean') {
    throw new MetricsAdminConfigError('isGlobal', 'must be true or false')
  }
  const maxTopN = bounded('maxTopN', raw.maxTopN, 20, MAX_TOP_N_CEILING)
  const topN = bounded('topN', raw.topN, 8, MAX_TOP_N_CEILING)
  if (topN > maxTopN) throw new MetricsAdminConfigError('topN', 'must not exceed maxTopN')
  return Object.freeze({
    storeUrl: storeUrlOption(raw.storeUrl),
    authorization: authorizationOption(raw.authorization),
    selector: Object.freeze(selectorOption(raw.selector)),
    scrapeIntervalSeconds: bounded('scrapeIntervalSeconds', raw.scrapeIntervalSeconds, 15, 3600),
    retentionHours: bounded('retentionHours', raw.retentionHours, 360, 24 * 365 * 10),
    maxWindowMs: bounded('maxWindowMs', raw.maxWindowMs, 24 * 3_600_000, 365 * 24 * 3_600_000),
    maxPoints: bounded('maxPoints', raw.maxPoints, 1500, MAX_POINTS_CEILING),
    timeoutMs: bounded('timeoutMs', raw.timeoutMs, 10_000, 2 ** 31 - 1),
    maxResponseBytes: bounded(
      'maxResponseBytes',
      raw.maxResponseBytes,
      4 * 1024 * 1024,
      256 * 1024 * 1024
    ),
    topN,
    maxTopN,
    fetch: raw.fetch,
    isGlobal: raw.isGlobal ?? false
  })
}
