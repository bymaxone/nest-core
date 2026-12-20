/**
 * @fileoverview Counts each HTTP request in its bucket and refuses the one past the limit with 429
 * and `Retry-After`. The answer never names the bucket, the limit or the key.
 * @layer Guard
 */
import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common'
import type { CanActivate, ExecutionContext } from '@nestjs/common'

import { BYMAX_TOO_MANY_REQUESTS } from '../envelope/error-codes'
import { setReplyHeader } from '../idempotency/idempotency.response'
import type { ReplyLike } from '../idempotency/idempotency.response'
import { readRequestInfo } from '../timing/request-info.accessor'
import { BYMAX_RATE_LIMIT_STORE_UNAVAILABLE } from './rate-limit.codes'
import { bucketFor } from './rate-limit.discovery'
import { rateLimitKey, routeScope } from './rate-limit.key'
import { isUncounted } from './rate-limit.marks'
import { isExcludedPath } from './rate-limit.request'
import type { LimitedRequest } from './rate-limit.request'
import { RateLimitRuntime } from './rate-limit.runtime'
import type { RateLimitHit, ResolvedRateLimitBucket } from './rate-limit.types'

/** The seconds a refused client is told to wait: the block's rest, else the window's. */
function retryAfterSeconds({ blockResetMs, resetMs }: RateLimitHit): number {
  const ms = blockResetMs > 0 ? blockResetMs : resetMs
  return Math.max(1, Math.ceil(ms / 1000))
}

/** The rate limiting guard, bound as `APP_GUARD` by `BymaxRateLimitModule`. */
@Injectable()
export class BymaxRateLimitGuard implements CanActivate {
  constructor(@Inject(RateLimitRuntime) private readonly runtime: RateLimitRuntime) {}

  /**
   * @returns `true` when the request is allowed or is not counted.
   * @throws HttpException 429 past the limit; 503 when the store failed and `failMode` is closed.
   */
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { enabled, excludePaths } = this.runtime.options
    if (!enabled || context.getType() !== 'http') return true
    const request = context.switchToHttp().getRequest<LimitedRequest>()
    if (isExcludedPath(request, excludePaths)) return true
    if (isUncounted(context.getClass(), context.getHandler(), this.runtime.limitsElsewhere))
      return true
    return this.count(context, request)
  }

  /** Count the request and act on the store's answer. */
  private async count(context: ExecutionContext, request: LimitedRequest): Promise<boolean> {
    const controller = context.getClass()
    const handler = context.getHandler()
    // Boot refused every route whose bucket is not configured.
    const bucket = bucketFor(
      this.runtime.options.buckets,
      controller,
      handler
    ) as ResolvedRateLimitBucket
    const sender = await this.runtime.senderOf(request)
    const scope = bucket.scope === 'client' ? '*' : routeScope(controller, handler)
    const key = rateLimitKey(bucket.name, scope, sender.tracker)
    const hit = await this.runtime.count(key, bucket)
    if (hit === undefined) return this.unavailable()
    if (!hit.isBlocked) return true
    this.runtime.refused(key, bucket.name, readRequestInfo(request).route, sender)
    const reply = context.switchToHttp().getResponse<ReplyLike>()
    setReplyHeader(reply, 'Retry-After', String(retryAfterSeconds(hit)))
    throw new HttpException(
      { code: BYMAX_TOO_MANY_REQUESTS, message: 'Too many requests' },
      HttpStatus.TOO_MANY_REQUESTS
    )
  }

  /** What a failed store does: let the request through, or answer 503. */
  private unavailable(): boolean {
    if (this.runtime.options.failMode === 'open') return true
    throw new HttpException(
      { code: BYMAX_RATE_LIMIT_STORE_UNAVAILABLE, message: 'Rate limit store is unavailable' },
      HttpStatus.SERVICE_UNAVAILABLE
    )
  }
}
