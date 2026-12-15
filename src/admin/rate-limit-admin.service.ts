/**
 * @fileoverview What an administrator reads about the rate limiter. It answers whether or not
 * `BymaxRateLimitModule` is wired. Mount it behind an administrator check.
 * @layer Service
 */
import { HttpException, Inject, Injectable, Logger, Optional } from '@nestjs/common'
import { ModuleRef } from '@nestjs/core'

import { BYMAX_RATE_LIMIT_STORE_UNAVAILABLE } from '../rate-limit/rate-limit.codes'
import { MAX_TOP_REFUSED } from '../rate-limit/rate-limit.limits'
import type {
  IRateLimitReport,
  RateLimitDescription,
  RateLimitTopRefused,
  RateLimitTopRefusedQuery,
  RateLimitUnblockResult
} from '../rate-limit/rate-limit.report.types'
import { BYMAX_RATE_LIMIT_REPORT } from '../rate-limit/rate-limit.tokens'
import { audited } from './admin-audit'
import type { AdminActor, IAdminAuditSink } from './admin-audit'
import { invalidAdminQuery, rateLimitEntryNotFound, rateLimitNotConfigured } from './admin.errors'
import type { ResolvedCoreAdminOptions } from './admin.options'
import { BYMAX_ADMIN_AUDIT_SINK, BYMAX_CORE_ADMIN_OPTIONS } from './admin.tokens'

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

/** The audit name of an unblock. */
const UNBLOCK_ACTION = 'core.rate_limit.unblock'

/** An entry id: the 64 lowercase hexadecimal characters of a keyed digest. */
const ENTRY_ID = /^[0-9a-f]{64}$/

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

/** The entry id of an unblock, checked. */
function readEntryId(given: unknown): string {
  if (typeof given !== 'object' || given === null) {
    throw invalidAdminQuery('params', 'must be an object')
  }
  const entryId = Object.hasOwn(given, 'entryId') ? (given as { entryId?: unknown }).entryId : ''
  if (typeof entryId !== 'string' || !ENTRY_ID.test(entryId)) {
    throw invalidAdminQuery('entryId', 'must be 64 lowercase hexadecimal characters')
  }
  return entryId
}

/** The refusal of an unblock the store did not answer. */
function storeUnavailable(): HttpException {
  return new HttpException(
    { code: BYMAX_RATE_LIMIT_STORE_UNAVAILABLE, message: 'Rate limit store is unavailable' },
    503
  )
}

/** Reports the rate limiter to an administrator. */
@Injectable()
export class RateLimitAdminService {
  private readonly logger = new Logger(RateLimitAdminService.name)

  constructor(
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(BYMAX_CORE_ADMIN_OPTIONS) private readonly admin: ResolvedCoreAdminOptions,
    @Optional() @Inject(BYMAX_ADMIN_AUDIT_SINK) private readonly sink?: IAdminAuditSink
  ) {}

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

  /**
   * Lift the block and the count of a refused client listed by `listTopRefused`, by its `entryId`.
   * The caller must restrict it to the platform administrator: the service takes no tenant
   * decision. Only an entry this process holds is accepted, and a client held by another instance
   * is lifted there. The action is audited as `core.rate_limit.unblock`, and the store is not
   * called unless `requested` was recorded.
   *
   * @returns `isCleared`, `false` when the store held neither a count nor a block.
   * @throws HttpException 409 `BYMAX_RATE_LIMIT_NOT_CONFIGURED` without the limiter; 400
   *   `BYMAX_ADMIN_INVALID_QUERY` or `BYMAX_ADMIN_INVALID_ACTOR`; 503 `BYMAX_ADMIN_AUDIT_UNAVAILABLE`
   *   or `BYMAX_ADMIN_AUDIT_FAILED`; 404 `BYMAX_RATE_LIMIT_ENTRY_NOT_FOUND`; 503
   *   `BYMAX_RATE_LIMIT_STORE_UNAVAILABLE` when the store fails, whatever `failMode` is.
   */
  async unblockClient(params: {
    readonly entryId: string
    readonly actor: AdminActor
    readonly signal?: AbortSignal
  }): Promise<RateLimitUnblockResult> {
    const report = this.report()
    if (report === undefined) throw rateLimitNotConfigured()
    const entryId = readEntryId(params)
    const held = report.peek(entryId)
    return audited(
      { sink: this.sink, timeoutMs: this.admin.auditTimeoutMs, logger: this.logger },
      {
        action: UNBLOCK_ACTION,
        actor: params.actor,
        target: held === undefined ? { entryId } : { entryId, ...held },
        signal: params.signal,
        run: async () => {
          let isCleared: boolean | undefined
          try {
            isCleared = await report.unblock(entryId)
          } catch {
            throw storeUnavailable()
          }
          if (isCleared === undefined && held === undefined) throw rateLimitEntryNotFound()
          return Object.freeze({ isCleared: isCleared ?? false })
        }
      }
    )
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
