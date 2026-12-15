/**
 * @fileoverview What an administrator reads about the rate limiter. It answers whether or not
 * `BymaxRateLimitModule` is wired. Mount it behind an administrator check.
 * @layer Service
 */
import { Inject, Injectable } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'

import { MAX_TOP_REFUSED } from '../rate-limit/rate-limit.limits'
import type {
  IRateLimitReport,
  RateLimitDescription,
  RateLimitTopRefused,
  RateLimitTopRefusedQuery
} from '../rate-limit/rate-limit.report.types'
import { BYMAX_RATE_LIMIT_REPORT } from '../rate-limit/rate-limit.tokens'
import { invalidAdminQuery } from './admin.errors'

/** How many clients a read answers without a `limit`. */
const DEFAULT_TOP_REFUSED = 10

/** The longest tenant id a read is filtered by. */
const MAX_TENANT_LENGTH = 200

/** What `describe()` answers without a limiter. The values are placeholders, not settings. */
const NOT_CONFIGURED: RateLimitDescription = Object.freeze({
  isConfigured: false,
  isEnabled: false,
  failMode: 'open',
  clientIpSource: 'peer',
  storeKind: 'none',
  storeTimeoutMs: 0,
  isIdentityBound: false,
  buckets: Object.freeze([]),
  excludedPaths: Object.freeze([]),
  topRefused: Object.freeze({
    capacity: 0,
    windowSeconds: 0,
    maxTopRefused: MAX_TOP_REFUSED,
    isProcessWide: true
  }),
  isRefusalMetricRegistered: false
})

/** What `listTopRefused()` answers without a limiter. */
const NOTHING_REFUSED: RateLimitTopRefused = Object.freeze({
  items: Object.freeze([]),
  windowSeconds: 0,
  isComplete: true
})

/** The `limit` of a query, decided. */
function readLimit(given: unknown): number {
  if (given === undefined) return DEFAULT_TOP_REFUSED
  if (!Number.isInteger(given) || (given as number) < 1 || (given as number) > MAX_TOP_REFUSED) {
    throw invalidAdminQuery('limit', `must be an integer from 1 to ${MAX_TOP_REFUSED}`)
  }
  return given as number
}

/** A parameter the caller set on the object itself, never one inherited from a prototype. */
function own(given: object, name: keyof RateLimitTopRefusedQuery): unknown {
  return Object.hasOwn(given, name) ? (given as Record<string, unknown>)[name] : undefined
}

/** A query with every parameter checked. */
function readQuery(
  given: unknown,
  buckets: RateLimitDescription['buckets']
): RateLimitTopRefusedQuery & { readonly limit: number } {
  if (typeof given !== 'object' || given === null) {
    throw invalidAdminQuery('params', 'must be an object')
  }
  const limit = own(given, 'limit')
  const bucket = own(given, 'bucket')
  const tenantId = own(given, 'tenantId')
  if (bucket !== undefined && !buckets.some(({ name }) => name === bucket)) {
    throw invalidAdminQuery('bucket', 'must be the name of a configured bucket')
  }
  if (tenantId !== undefined && !isTenantId(tenantId)) {
    throw invalidAdminQuery('tenantId', `must be 1 to ${MAX_TENANT_LENGTH} characters`)
  }
  return {
    limit: readLimit(limit),
    bucket: bucket as string | undefined,
    tenantId: tenantId as string | undefined
  }
}

/** A string a subject's tenant can be asked by. */
function isTenantId(value: unknown): boolean {
  return typeof value === 'string' && value !== '' && value.length <= MAX_TENANT_LENGTH
}

/** Reports the rate limiter to an administrator. */
@Injectable()
export class RateLimitAdminService {
  constructor(@Inject(ModuleRef) private readonly moduleRef: ModuleRef) {}

  /**
   * The limiter as configured. Without `BymaxRateLimitModule`, `isConfigured` is `false`. While
   * `isEnabled` is `false` the other values are not settings in force: `failMode: 'open'` there
   * does not mean requests are let through on a store failure, because none are counted. With
   * `isEnabled` `true`, a missing store fails the boot, and an unbound identity port counts every
   * client by address.
   */
  describe(): RateLimitDescription {
    return this.report()?.describe() ?? NOT_CONFIGURED
  }

  /**
   * The most-refused clients of this instance, masked. Without `tenantId` it covers every tenant:
   * give it to a platform administrator only. A tenant administrator may be given
   * `listTopRefused({ tenantId })` with the tenant taken from their own session.
   *
   * @throws HttpException 400 `BYMAX_ADMIN_INVALID_QUERY` on a malformed parameter.
   */
  listTopRefused(params: RateLimitTopRefusedQuery = {}): RateLimitTopRefused {
    const report = this.report()
    const query = readQuery(params, this.describe().buckets)
    return report?.listTopRefused(query) ?? NOTHING_REFUSED
  }

  /** The limiter, or `undefined` when the application has none. */
  private report(): IRateLimitReport | undefined {
    try {
      return this.moduleRef.get<symbol, IRateLimitReport>(BYMAX_RATE_LIMIT_REPORT, {
        strict: false
      })
    } catch {
      return undefined
    }
  }
}
