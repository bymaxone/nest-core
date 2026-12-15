/**
 * @fileoverview The limiter as an administrator reads it: what is configured and who was refused.
 * `RateLimitAdminService` reaches it through a token, across the subpath bundles.
 * @layer Service
 */
import { Inject, Injectable } from '@nestjs/common'
import { DiscoveryService } from '@nestjs/core'

import { handlersByBucket } from './rate-limit.discovery'
import { MAX_TOP_REFUSED } from './rate-limit.limits'
import type {
  IRateLimitReport,
  RateLimitBucketDescription,
  RateLimitDescription,
  RateLimitEntryTarget,
  RateLimitTopRefused,
  RateLimitTopRefusedQuery
} from './rate-limit.report.types'
import { RateLimitRuntime } from './rate-limit.runtime'

/** The limiter's reads. */
@Injectable()
export class RateLimitReport implements IRateLimitReport {
  private handlers: ReadonlyMap<unknown, readonly string[]> | undefined

  constructor(
    @Inject(RateLimitRuntime) private readonly runtime: RateLimitRuntime,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService
  ) {}

  describe(): RateLimitDescription {
    const { options, storeKind, isIdentityBound } = this.runtime
    return Object.freeze({
      isConfigured: true,
      isEnabled: options.enabled,
      failMode: options.failMode,
      clientIpSource: options.clientIpSource,
      storeKind,
      storeTimeoutMs: options.storeTimeoutMs,
      isIdentityBound,
      buckets: this.buckets(),
      excludedPaths: options.excludePaths,
      topRefused: Object.freeze({
        ...options.topRefused,
        maxTopRefused: MAX_TOP_REFUSED,
        isProcessWide: options.instanceCount === 1
      }),
      isRefusalMetricRegistered: this.runtime.isRefusalMetricRegistered
    })
  }

  listTopRefused(
    query: RateLimitTopRefusedQuery & { readonly limit: number }
  ): RateLimitTopRefused {
    const { options, refusals } = this.runtime
    return Object.freeze({
      items: refusals?.top(query) ?? Object.freeze([]),
      windowSeconds: options.topRefused.windowSeconds,
      isComplete: options.instanceCount === 1 && (refusals?.isComplete() ?? true)
    })
  }

  peek(entryId: string): RateLimitEntryTarget | undefined {
    return this.runtime.peek(entryId)
  }

  unblock(entryId: string): Promise<boolean | undefined> {
    return this.runtime.unblock(entryId)
  }

  /** The buckets, each with the handlers that name it. Controllers do not change after boot. */
  private buckets(): readonly RateLimitBucketDescription[] {
    const handlers = (this.handlers ??= handlersByBucket(this.discovery))
    const key = this.runtime.isIdentityBound ? 'subject-or-address' : 'address'
    const buckets = this.runtime.options.buckets.map((bucket) =>
      Object.freeze({
        ...bucket,
        key,
        handlers: handlers.get(bucket.name) ?? Object.freeze([])
      } as const)
    )
    return Object.freeze(buckets)
  }
}
