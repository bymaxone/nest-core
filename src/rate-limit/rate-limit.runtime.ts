/**
 * @fileoverview What the guard works with: the ports found at boot, the counters, and the two
 * decisions that can fail, who sent a request and whether the store allows it.
 * @layer Service
 */
import { Inject, Injectable, Logger } from '@nestjs/common'
import type { OnModuleInit } from '@nestjs/common'
import { DiscoveryService, ModuleRef } from '@nestjs/core'

import type { RateLimitState } from '../capabilities/rate-limit.state'
import type { ResolvedCoreOptions } from '../core.options'
import { BYMAX_CORE_OPTIONS, BYMAX_METRICS_REGISTRY, BYMAX_RATE_LIMIT_STATE } from '../core.tokens'
import { loadPromClient } from '../metrics/metrics.registry'
import type { MetricsRegistry } from '../metrics/metrics.registry'
import { writeLog } from '../write-log'
import { boundIdentity, boundStore } from './rate-limit.bindings'
import { clientBucket, UNKNOWN_CLIENT } from './rate-limit.client'
import { checkRoutes } from './rate-limit.discovery'
import { addressTracker, readSubject, subjectTracker } from './rate-limit.key'
import { RateLimitMetrics } from './rate-limit.metrics'
import type { RateLimitKeyKind } from './rate-limit.metrics'
import { clientAddress } from './rate-limit.request'
import type { LimitedRequest } from './rate-limit.request'
import { countHit } from './rate-limit.store-call'
import { BYMAX_RATE_LIMIT_OPTIONS } from './rate-limit.tokens'
import type {
  IRateLimitIdentity,
  IRateLimitStore,
  RateLimitHit,
  RateLimitSubject,
  ResolvedRateLimitBucket,
  ResolvedRateLimitOptions
} from './rate-limit.types'

/** The least time between two warnings of one kind. */
const WARNING_INTERVAL_MS = 30_000

/** Who one request is counted as. */
export interface Sender {
  readonly tracker: string
  readonly kind: RateLimitKeyKind
}

/** The limiter's state. */
@Injectable()
export class RateLimitRuntime implements OnModuleInit {
  private readonly logger = new Logger('BymaxRateLimit')
  private readonly warnedAt = new Map<string, number>()
  private store: IRateLimitStore | undefined
  private identity: IRateLimitIdentity | undefined
  private metrics: RateLimitMetrics | undefined

  constructor(
    @Inject(BYMAX_RATE_LIMIT_OPTIONS) readonly options: ResolvedRateLimitOptions,
    @Inject(ModuleRef) private readonly moduleRef: ModuleRef,
    @Inject(DiscoveryService) private readonly discovery: DiscoveryService
  ) {}

  /** Find the ports, check the routes and register the counters. A disabled limiter does nothing. */
  async onModuleInit(): Promise<void> {
    if (!this.options.enabled) return
    this.store = boundStore(this.moduleRef)
    this.identity = boundIdentity(this.moduleRef)
    checkRoutes(this.discovery, this.options.buckets)
    this.fromCore<RateLimitState>(BYMAX_RATE_LIMIT_STATE)?.markEnabled()
    const core = this.fromCore<ResolvedCoreOptions>(BYMAX_CORE_OPTIONS)
    if (core?.metrics.enabled !== true) return
    const registry = this.moduleRef.get<symbol, MetricsRegistry>(BYMAX_METRICS_REGISTRY, {
      strict: false
    })
    this.metrics = new RateLimitMetrics(registry, await loadPromClient())
  }

  /**
   * The subject the identity port names, else the client's address. An identity that throws or
   * answers something that cannot be counted by is reported and ignored.
   */
  async senderOf(request: LimitedRequest): Promise<Sender> {
    const subject = await this.subjectOf(request)
    if (subject !== undefined) return { tracker: subjectTracker(subject), kind: 'subject' }
    const client = clientBucket(clientAddress(request, this.options.clientIpSource))
    const kind = client === UNKNOWN_CLIENT ? 'unknown' : 'address'
    return { tracker: addressTracker(client), kind }
  }

  /** The store's reply, or `undefined` when it failed: the fail mode decides then. */
  async count(key: string, bucket: ResolvedRateLimitBucket): Promise<RateLimitHit | undefined> {
    try {
      const store = this.store as IRateLimitStore
      return await countHit(store, key, bucket, this.options.storeTimeoutMs)
    } catch {
      const { failMode } = this.options
      this.metrics?.storeFailed(failMode)
      this.warn({
        event: 'CORE_RATE_LIMIT_STORE_FAILED',
        message: 'The rate limit store failed',
        failMode
      })
      return undefined
    }
  }

  /** Count a refusal. */
  refused(bucket: string, route: string, kind: RateLimitKeyKind): void {
    this.metrics?.refused(bucket, route, kind)
  }

  /** The verified subject, or `undefined` for an anonymous request. */
  private async subjectOf(request: LimitedRequest): Promise<RateLimitSubject | undefined> {
    if (this.identity === undefined) return undefined
    try {
      const given: unknown = await this.identity.identify(request)
      if (given === undefined || given === null) return undefined
      const subject = readSubject(given)
      if (subject !== undefined) return subject
    } catch {
      // Reported below, with the other answers that cannot be used.
    }
    this.warn({
      event: 'CORE_RATE_LIMIT_IDENTITY_FAILED',
      message: 'The rate limit identity failed; the request is counted by address'
    })
    return undefined
  }

  /**
   * Warn at most once per interval for each event, so a broken dependency cannot flood the log.
   * What was thrown is left out: it may hold a client's address, id or credential.
   */
  private warn(entry: { readonly event: string; readonly [field: string]: string }): void {
    const now = performance.now()
    if (now - (this.warnedAt.get(entry.event) ?? -Infinity) < WARNING_INTERVAL_MS) return
    this.warnedAt.set(entry.event, now)
    writeLog(this.logger, 'warn', entry)
  }

  /** A provider of `BymaxCoreModule`, or `undefined` when the application has no core module. */
  private fromCore<T>(token: symbol): T | undefined {
    try {
      return this.moduleRef.get<symbol, T>(token, { strict: false })
    } catch {
      return undefined
    }
  }
}
