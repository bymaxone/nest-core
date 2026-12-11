/**
 * @fileoverview Lazy `@prometheus-io/client` registry factory. `@prometheus-io/client` is an
 * optional peer dependency: consumers who never enable metrics never install it
 * and never load it. Every runtime touch of `@prometheus-io/client` in the whole package
 * stays behind the dynamic `import()` executed inside {@link loadPromClient}, so
 * a static top-level import never leaks the dependency into consumers who leave
 * metrics disabled. The `import type` references below are erased at compile
 * time and never load the module at runtime.
 * @layer Provider
 */
import type * as PromClient from '@prometheus-io/client'

import type { ResolvedCoreOptions } from '../core.options'
import { isMissingModuleError, missingPeerMessage } from '../optional-peer'

/** The dedicated `@prometheus-io/client` `Registry` backing the metrics endpoint. */
export type MetricsRegistry = PromClient.Registry

/**
 * The subset of the `@prometheus-io/client` module surface this package constructs at
 * runtime. Declared structurally, and only over a type-only namespace import, so
 * the lazily loaded module is fully typed without a top-level runtime import
 * that would defeat the optional-peer contract.
 */
export interface PromClientModule {
  /** The registry constructor, instantiated once per enabled metrics feature. */
  readonly Registry: new () => PromClient.Registry
  /** The counter constructor, used by the timing-sink bridge. */
  readonly Counter: new <T extends string>(
    configuration: PromClient.CounterConfiguration<T>
  ) => PromClient.Counter<T>
  /** The histogram constructor, used by the timing-sink bridge. */
  readonly Histogram: new <T extends string>(
    configuration: PromClient.HistogramConfiguration<T>
  ) => PromClient.Histogram<T>
  /** The gauge constructor, used by the health-status gauge. */
  readonly Gauge: new <T extends string>(
    configuration: PromClient.GaugeConfiguration<T>
  ) => PromClient.Gauge<T>
  /** Wire process CPU, memory, and event-loop metrics against a registry. */
  readonly collectDefaultMetrics: (
    config?: PromClient.DefaultMetricsCollectorConfiguration<PromClient.PrometheusContentType>
  ) => void
}

/**
 * Guidance shown when metrics are enabled but the optional peer is absent. Names
 * the package and the exact install command so the failure is self-explanatory
 * at boot rather than a cryptic module-resolution error at request time.
 */
const MISSING_PEER_MESSAGE = missingPeerMessage('metrics.enabled', '@prometheus-io/client')

/**
 * Load `@prometheus-io/client` lazily through a dynamic import. This is the only runtime
 * access to the optional peer in the whole package; a module-not-found failure
 * is rethrown as a descriptive boot error naming the package and the install
 * command, so enabling metrics without the peer fails fast and legibly instead
 * of surfacing a cryptic resolution error at the first scrape.
 *
 * @returns The loaded `@prometheus-io/client` module.
 * @throws Error When `@prometheus-io/client` is not installed.
 */
export async function loadPromClient(): Promise<PromClientModule> {
  try {
    return await import('@prometheus-io/client')
  } catch (cause) {
    if (isMissingModuleError(cause)) {
      throw new Error(MISSING_PEER_MESSAGE, { cause })
    }
    throw cause
  }
}

/**
 * Create the dedicated `@prometheus-io/client` `Registry` backing the metrics endpoint.
 * `@prometheus-io/client` is loaded here, lazily, and only when this factory runs, which
 * the module wires exclusively when `metrics.enabled` resolves true. The
 * resolved `defaultLabels` are applied to every metric the registry emits, and
 * `collectDefaultMetrics` (process CPU, memory, event-loop lag) is wired only
 * when the resolved options opt in.
 *
 * @param options - The resolved core options; supplies the metrics block.
 * @returns The configured registry, ready to bind under `BYMAX_METRICS_REGISTRY`.
 * @throws Error When the optional peer `@prometheus-io/client` is not installed.
 */
export async function createMetricsRegistry(
  options: ResolvedCoreOptions
): Promise<MetricsRegistry> {
  const promClient = await loadPromClient()
  const registry = new promClient.Registry()
  registry.setDefaultLabels(options.metrics.defaultLabels)
  if (options.metrics.collectDefaultMetrics) {
    promClient.collectDefaultMetrics({ register: registry })
    containDefaultWrites(registry)
  }
  return registry
}

/** The methods of a metric that write a value. */
const WRITERS = ['set', 'inc', 'observe'] as const

/**
 * Three default collectors of `@prometheus-io/client` write outside the scrape: the garbage-collection
 * histogram from a `PerformanceObserver` callback, the event-loop lag gauge from a `setImmediate` the
 * collection schedules, and the event-loop utilization summary and histogram from a 100 ms interval. A
 * throw there is an uncaught exception that ends the process, and `@prometheus-io/client` throws when a
 * name planted on `Object.prototype` is enumerable (it checks the labels with `for...in`). Every write of
 * the default metrics is contained: the value is dropped, and the scrape, which refuses beside a changed
 * `Object.prototype`, answers `503`.
 */
function containDefaultWrites(registry: MetricsRegistry): void {
  for (const metric of registry.getMetricsAsArray()) {
    for (const name of WRITERS) {
      const write: unknown = Reflect.get(metric, name)
      if (typeof write !== 'function') continue
      Reflect.set(metric, name, (...args: unknown[]): unknown => {
        try {
          return Reflect.apply(write, metric, args)
        } catch {
          return undefined
        }
      })
    }
  }
}
