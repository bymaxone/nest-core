/**
 * @fileoverview The readiness metrics. `bymax_core_health_status` is one series per check, `1` while
 * its dependency answers healthy and `0` while it does not; `bymax_core_health_check_duration_seconds`
 * is how long each executed check took. Both are fed by the readiness aggregator, so a check that is
 * up from the first probe reads `1` without a transition. The only label is the check's name, which
 * the application's own indicators declare, so its cardinality is the number of indicators.
 * `@prometheus-io/client` is passed in by the registry seam and never imported here.
 * @layer Provider
 */
import type { Gauge, Histogram } from '@prometheus-io/client'

import type { ResolvedCoreOptions } from '../core.options'
import type { IHealthStatusRecorder } from '../health/health.status-recorder'
import { loadPromClient } from './metrics.registry'
import type { MetricsRegistry, PromClientModule } from './metrics.registry'

/** The gauge's metric name. */
export const HEALTH_STATUS_METRIC = 'bymax_core_health_status'

/** The duration histogram's metric name. */
export const HEALTH_DURATION_METRIC = 'bymax_core_health_check_duration_seconds'

/** Buckets suited to a dependency ping, in seconds. */
const DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5]

/** Records each readiness check's state and duration on the metrics registry. */
export class HealthStatusGauge implements IHealthStatusRecorder {
  private readonly gauge: Gauge<'indicator'>
  private readonly durations: Histogram<'indicator'>

  /**
   * @param registry - The registry the metrics are registered against.
   * @param promClient - The lazily loaded `@prometheus-io/client` module.
   */
  constructor(registry: MetricsRegistry, promClient: PromClientModule) {
    this.gauge = new promClient.Gauge({
      name: HEALTH_STATUS_METRIC,
      help: 'Readiness state of each health check: 1 while its dependency is up, 0 while it is down.',
      labelNames: ['indicator'],
      registers: [registry]
    })
    this.durations = new promClient.Histogram({
      name: HEALTH_DURATION_METRIC,
      help: 'How long each executed health check took, in seconds.',
      labelNames: ['indicator'],
      buckets: [...DURATION_BUCKETS],
      registers: [registry]
    })
  }

  /**
   * Set the check's series to `1` when up and `0` when down. A write `@prometheus-io/client` refuses (it throws on an
   * enumerable name planted on `Object.prototype`) is dropped: the scrape refuses beside that, and the
   * readiness answer must not depend on the gauge.
   */
  record(name: string, isUp: boolean): void {
    try {
      this.gauge.set({ indicator: name }, isUp ? 1 : 0)
    } catch {
      // Dropped: nothing a metric does may change what a probe answers.
    }
  }

  /** Observe one executed check's duration. A refused write is dropped, as in {@link record}. */
  observeDuration(name: string, seconds: number): void {
    try {
      this.durations.observe({ indicator: name }, seconds)
    } catch {
      // Dropped: nothing a metric does may change what a probe answers.
    }
  }
}

/**
 * Resolve the recorder the readiness aggregator is given: these metrics when metrics and health are both
 * enabled, and nothing otherwise, so a disabled combination never loads the optional peer.
 *
 * @param options - The resolved core options.
 * @param registry - The resolved metrics registry.
 * @returns The recorder, or `undefined` when metrics or health is off.
 * @throws Error When metrics are enabled but the optional peer is not installed.
 */
export async function resolveHealthStatusRecorder(
  options: ResolvedCoreOptions,
  registry: MetricsRegistry
): Promise<IHealthStatusRecorder | undefined> {
  if (!options.metrics.enabled || !options.health.enabled) return undefined
  return new HealthStatusGauge(registry, await loadPromClient())
}
