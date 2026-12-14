/**
 * @fileoverview The two counters of the limiter, on the package's metrics registry. A write
 * `@prometheus-io/client` refuses is dropped: nothing a metric does may change what a request answers.
 * @layer Metrics
 */
import type { Counter } from '@prometheus-io/client'

import type { MetricsRegistry, PromClientModule } from '../metrics/metrics.registry'
import type { RateLimitFailMode } from './rate-limit.types'

/** Metric name for the refused requests. */
const REFUSALS_TOTAL = 'bymax_core_rate_limit_refusals_total'

/** Metric name for the store calls that failed. */
const STORE_ERRORS_TOTAL = 'bymax_core_rate_limit_store_errors_total'

/** What a refused client was counted by. */
export type RateLimitKeyKind = 'subject' | 'address' | 'unknown'

/** The limiter's counters. */
export class RateLimitMetrics {
  private readonly refusals: Counter<'bucket' | 'route' | 'key_kind'>
  private readonly storeErrors: Counter<'fail_mode'>

  /**
   * @param registry - The registry the counters join.
   * @param promClient - The loaded optional peer.
   */
  constructor(registry: MetricsRegistry, promClient: PromClientModule) {
    this.refusals = new promClient.Counter({
      name: REFUSALS_TOTAL,
      help: 'Requests refused by the rate limiter.',
      labelNames: ['bucket', 'route', 'key_kind'],
      registers: [registry]
    })
    this.storeErrors = new promClient.Counter({
      name: STORE_ERRORS_TOTAL,
      help: 'Rate limit store calls that failed, timed out or answered something unreadable.',
      labelNames: ['fail_mode'],
      registers: [registry]
    })
  }

  /** Count one refused request. */
  refused(bucket: string, route: string, keyKind: RateLimitKeyKind): void {
    try {
      this.refusals.inc({ bucket, route, key_kind: keyKind })
    } catch {
      // Dropped: the refusal answers whether or not it was counted.
    }
  }

  /** Count one failed store call. */
  storeFailed(failMode: RateLimitFailMode): void {
    try {
      this.storeErrors.inc({ fail_mode: failMode })
    } catch {
      // Dropped: the fail mode answers whether or not the failure was counted.
    }
  }
}
