/**
 * @fileoverview The options of the rate limiter, validated once at registration or when the async
 * factory answers. A refusal names the option and never holds a string the host wrote.
 * @layer Configuration
 */
import { assertObjectPrototypeClean } from '../object-prototype'
import { booleanOption, checkedBlock, refusal, stringOption } from '../option-validation'
import { describeValue } from '../option-validation'
import { positiveSafeInteger } from '../positive-integer'
import { readOptions } from '../read-options'
import type {
  BymaxRateLimitModuleOptions,
  RateLimitBucketOptions,
  RateLimitTopRefusedOptions,
  ResolvedRateLimitBucket,
  ResolvedRateLimitOptions
} from './rate-limit.types'

/** The names a bucket may have. */
const BUCKET_NAME = /^[a-z][a-z0-9_]{0,31}$/

/** The most buckets one limiter has. */
const MAX_BUCKETS = 20

/** The largest limit a window allows. */
const MAX_LIMIT = 1_000_000

/** The longest window or block, one day. */
const MAX_SECONDS = 86_400

/** How long one store call may take. */
const DEFAULT_STORE_TIMEOUT_MS = 250
const MAX_STORE_TIMEOUT_MS = 10_000

/** The most excluded prefixes. */
const MAX_EXCLUDED_PATHS = 50

/** The bounds of the most-refused read, and the most instances an application declares. */
const CAPACITY = { name: 'topRefused.capacity', min: 10, max: 5000, fallback: 500 } as const
const WINDOW = {
  name: 'topRefused.windowSeconds',
  min: 60,
  max: MAX_SECONDS,
  fallback: 3600
} as const
const INSTANCES = { name: 'instanceCount', min: 1, max: 10_000, fallback: 1 } as const

/** The tables the options are read by. */
const BUCKET_KEYS = {
  name: 0,
  limit: 0,
  windowSeconds: 0,
  blockSeconds: 0,
  scope: 0,
  isDefault: 0
} as const
const TOP_KEYS = { capacity: 0, windowSeconds: 0 } as const
const OPTION_KEYS = {
  enabled: 0,
  buckets: [BUCKET_KEYS],
  failMode: 0,
  storeTimeoutMs: 0,
  clientIpSource: 0,
  excludePaths: 0,
  topRefused: TOP_KEYS,
  instanceCount: 0
} as const

/** One of two words, the first of them the default. */
function choice<T extends string>(name: string, value: unknown, choices: readonly [T, T]): T {
  const given = stringOption(name, value, choices[0])
  const found = choices.find((word) => word === given)
  if (found === undefined) {
    throw refusal(name, `'${choices[0]}' or '${choices[1]}'`, value)
  }
  return found
}

/** An integer within its bounds, or the default: out of range is refused, never clamped. */
function within(
  { name, min, max, fallback }: { name: string; min: number; max: number; fallback: number },
  value: unknown
): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(
      `${name} must be an integer from ${min} to ${max}, received ${describeValue(value)}`
    )
  }
  return value
}

/** The most-refused block, its defaults applied. */
function topRefusedOptions(given: unknown): ResolvedRateLimitOptions['topRefused'] {
  const block = checkedBlock<RateLimitTopRefusedOptions>('topRefused', given, TOP_KEYS)
  return Object.freeze({
    capacity: within(CAPACITY, block?.capacity),
    windowSeconds: within(WINDOW, block?.windowSeconds)
  })
}

/** A block's duration: 0 is no block. */
function blockSeconds(name: string, value: unknown): number {
  if (value === undefined) return 0
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_SECONDS) {
    throw new Error(
      `${name} must be an integer from 0 to ${MAX_SECONDS}, received ${describeValue(value)}`
    )
  }
  return value
}

/** One bucket, its defaults applied. */
function bucketOptions(given: unknown, index: number): ResolvedRateLimitBucket {
  const at = `buckets[${index}]`
  const block = checkedBlock<RateLimitBucketOptions>(at, given, BUCKET_KEYS)
  if (block === undefined) throw refusal(at, 'an object', given)
  const { name } = block
  if (typeof name !== 'string' || !BUCKET_NAME.test(name)) {
    throw refusal(`${at}.name`, `a name matching ${BUCKET_NAME.source}`, name)
  }
  return Object.freeze({
    name,
    limit: positiveSafeInteger(`${at}.limit`, block.limit, MAX_LIMIT),
    windowSeconds: positiveSafeInteger(`${at}.windowSeconds`, block.windowSeconds, MAX_SECONDS),
    blockSeconds: blockSeconds(`${at}.blockSeconds`, block.blockSeconds),
    scope: choice(`${at}.scope`, block.scope, ['client', 'client-route']),
    isDefault: booleanOption(`${at}.isDefault`, block.isDefault, false)
  })
}

/** The buckets: unique names and one default. A disabled limiter may give none. */
function buckets(given: unknown, isEnabled: boolean): readonly ResolvedRateLimitBucket[] {
  if (given === undefined && !isEnabled) return Object.freeze([])
  const expected = `a list of 1 to ${MAX_BUCKETS} buckets`
  if (!Array.isArray(given)) throw refusal('buckets', expected, given)
  if (given.length === 0 || given.length > MAX_BUCKETS) {
    throw refusal('buckets', expected, given.length)
  }
  const resolved = given.map(bucketOptions)
  if (new Set(resolved.map(({ name }) => name)).size !== resolved.length) {
    throw new Error('buckets must have unique names')
  }
  const defaults = resolved.filter(({ isDefault }) => isDefault).length
  if (defaults !== 1) {
    throw new Error(`buckets must have exactly one with isDefault true, received ${defaults}`)
  }
  return Object.freeze(resolved)
}

/** A path with no trailing slash, the root kept as `/`. */
export function withoutTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path
}

/** The excluded prefixes, copied. */
function excludedPaths(given: unknown): readonly string[] {
  if (given === undefined) return Object.freeze([])
  const expected = `a list of at most ${MAX_EXCLUDED_PATHS} paths`
  if (!Array.isArray(given)) throw refusal('excludePaths', expected, given)
  if (given.length > MAX_EXCLUDED_PATHS) throw refusal('excludePaths', expected, given.length)
  const paths = given.map((path: unknown, index) => {
    if (typeof path !== 'string' || !path.startsWith('/') || /[\s?#]/.test(path)) {
      throw refusal(
        `excludePaths[${index}]`,
        'a path starting with "/", with no space, query or fragment',
        path
      )
    }
    return withoutTrailingSlash(path)
  })
  return Object.freeze(paths)
}

/**
 * Validate the options and give each its default.
 *
 * @param given - What the host passed.
 * @returns The frozen resolved options.
 * @throws Error When an option is missing or malformed; the message starts `[BymaxRateLimitModule]`.
 */
export function resolveRateLimitOptions(given: unknown): ResolvedRateLimitOptions {
  try {
    assertObjectPrototypeClean()
    const read = readOptions(given, OPTION_KEYS)
    const raw = checkedBlock<BymaxRateLimitModuleOptions>('options', read, OPTION_KEYS)
    if (raw === undefined) throw refusal('options', 'an object', given)
    const enabled = booleanOption('enabled', raw.enabled, false)
    return Object.freeze({
      enabled,
      buckets: buckets(raw.buckets, enabled),
      failMode: choice('failMode', raw.failMode, ['open', 'closed']),
      storeTimeoutMs: positiveSafeInteger(
        'storeTimeoutMs',
        raw.storeTimeoutMs ?? DEFAULT_STORE_TIMEOUT_MS,
        MAX_STORE_TIMEOUT_MS
      ),
      clientIpSource: choice('clientIpSource', raw.clientIpSource, ['peer', 'trusted-proxy']),
      excludePaths: excludedPaths(raw.excludePaths),
      topRefused: topRefusedOptions(raw.topRefused),
      instanceCount: within(INSTANCES, raw.instanceCount)
    })
  } catch (error) {
    const refused = error as Error
    refused.message = `[BymaxRateLimitModule] ${refused.message}`
    throw refused
  }
}
