/**
 * Unit tests for the lazy `@prometheus-io/client` registry factory.
 *
 * Layer: unit.
 * Goal: prove the factory loads `@prometheus-io/client` lazily and returns a dedicated
 * registry; that `defaultLabels` flow onto scraped output; that
 * `collectDefaultMetrics` is invoked against the registry only when opted in;
 * and that enabling metrics without the optional peer fails fast with a
 * descriptive boot error naming the package and the install command.
 * Mocks: `jest.doMock('@prometheus-io/client')` throwing to simulate the absent peer; the
 * `collectDefaultMetrics` toggle is asserted through the registry's registered
 * metric set rather than a spy, since the module namespace export is read-only.
 */
import { normalizeCoreOptions } from '../core.options'
import type { ResolvedCoreOptions } from '../core.options'
import { createMetricsRegistry, loadPromClient } from './metrics.registry'

/** Build resolved options with an enabled metrics block plus the given overrides. */
function enabledMetrics(
  overrides: Partial<ResolvedCoreOptions['metrics']> = {}
): ResolvedCoreOptions {
  return normalizeCoreOptions({
    metrics: { enabled: true, collectDefaultMetrics: false, ...overrides }
  })
}

describe('createMetricsRegistry', () => {
  /**
   * Default labels reach scraped output.
   *
   * A resolved `defaultLabels` map must be applied to the registry so every
   * emitted metric carries the static labels; a manual counter is scraped to
   * observe the label without depending on process metrics.
   */
  it('applies defaultLabels to every metric on scraped output', async () => {
    const registry = await createMetricsRegistry(enabledMetrics({ defaultLabels: { app: 'svc' } }))
    const promClient = await import('@prometheus-io/client')
    new promClient.Counter({ name: 'probe_total', help: 'probe', registers: [registry] }).inc()

    const text = await registry.metrics()

    expect(text).toContain('app="svc"')
  })

  /**
   * Opt-in process metrics.
   *
   * When `collectDefaultMetrics` is true, the factory must register the
   * process collectors against the created registry, so a scrape exposes the
   * standard `process_*` and `nodejs_*` series.
   */
  it('registers default process metrics against the registry when enabled', async () => {
    const registry = await createMetricsRegistry(enabledMetrics({ collectDefaultMetrics: true }))

    const registered = registry.getMetricsAsArray().map((metric) => metric.name)

    expect(registered).toContain('process_cpu_seconds_total')
  })

  /**
   * Process metrics stay off unless opted in.
   *
   * When `collectDefaultMetrics` is false, no collector runs, so a consumer who
   * wants only their own metrics starts from an empty registry and pays nothing
   * for process metrics.
   */
  it('leaves the registry empty of default metrics when disabled', async () => {
    const registry = await createMetricsRegistry(enabledMetrics({ collectDefaultMetrics: false }))

    expect(registry.getMetricsAsArray()).toHaveLength(0)
  })
})

describe('loadPromClient, absent optional peer', () => {
  afterEach(() => {
    jest.dontMock('@prometheus-io/client')
    jest.resetModules()
  })

  /**
   * Fail fast, descriptively, at load time.
   *
   * With `@prometheus-io/client` unresolvable, the lazy loader must reject with an error
   * naming the missing package and the exact install command, so enabling
   * metrics without the peer fails legibly at boot rather than cryptically at
   * the first scrape.
   */
  it('rejects with a descriptive error naming the package and install command', async () => {
    jest.resetModules()
    jest.doMock('@prometheus-io/client', () => {
      const error = new Error('Cannot find module @prometheus-io/client')
      ;(error as NodeJS.ErrnoException).code = 'MODULE_NOT_FOUND'
      throw error
    })
    const { loadPromClient: load } =
      require('./metrics.registry') as typeof import('./metrics.registry')

    // The whole message: it must name the option that turned the feature on as
    // well as the package, or an operator running several optional features
    // cannot tell which switch produced the failure.
    await expect(load()).rejects.toThrow(
      'metrics.enabled is true but the optional peer @prometheus-io/client is not installed. Run: pnpm add @prometheus-io/client'
    )
  })

  /**
   * Preserve the underlying resolution failure.
   *
   * The descriptive boot error must chain the original module-not-found error
   * as its `cause`, so operators can still see the root resolution failure.
   */
  it('chains the original failure as the error cause', async () => {
    jest.resetModules()
    jest.doMock('@prometheus-io/client', () => {
      const error = new Error('Cannot find module @prometheus-io/client')
      ;(error as NodeJS.ErrnoException).code = 'ERR_MODULE_NOT_FOUND'
      throw error
    })
    const { loadPromClient: load } =
      require('./metrics.registry') as typeof import('./metrics.registry')

    await expect(load()).rejects.toMatchObject({
      cause: expect.objectContaining({ message: 'Cannot find module @prometheus-io/client' })
    })
  })

  /**
   * Non-resolution failures are not masked.
   *
   * A failure that is not a module-not-found error (a syntax or runtime error
   * inside the peer, a broken transitive dependency) must propagate unchanged,
   * so it is not misreported as the peer being uninstalled.
   */
  it('rethrows a non-module-not-found failure unchanged', async () => {
    jest.resetModules()
    jest.doMock('@prometheus-io/client', () => {
      throw new Error('boom: internal @prometheus-io/client failure')
    })
    const { loadPromClient: load } =
      require('./metrics.registry') as typeof import('./metrics.registry')

    await expect(load()).rejects.toThrow(/boom: internal @prometheus-io\/client failure/)
    await expect(load()).rejects.not.toThrow(/@prometheus-io\/client is not installed/)
  })
})

describe('loadPromClient, present optional peer', () => {
  /**
   * Resolve the real module when installed.
   *
   * With `@prometheus-io/client` available, the loader resolves the module exposing its
   * `Registry` constructor, confirming the happy path used by the factory.
   */
  it('resolves the @prometheus-io/client module exposing Registry', async () => {
    const promClient = await loadPromClient()

    expect(typeof promClient.Registry).toBe('function')
  })
})

describe('the writes of the default metrics beside a changed Object.prototype', () => {
  it('are contained for every default metric, so none throws out of an observer or a timer', async () => {
    const registry = await createMetricsRegistry(
      normalizeCoreOptions({ metrics: { enabled: true, collectDefaultMetrics: true } })
    )
    const metrics = registry.getMetricsAsArray() as unknown as Array<{
      // the metric is inspected through members the typed API hides from this view
      name: string
      set?: (labels: object, value: number) => void
      inc?: (labels: object) => void
      observe?: (labels: object, value: number) => void
    }>
    Object.defineProperty(Object.prototype, 'planted', {
      value: 'x',
      enumerable: true,
      configurable: true,
      writable: true
    })
    try {
      expect(metrics.map((metric) => metric.name)).toEqual(
        expect.arrayContaining(['nodejs_gc_duration_seconds', 'nodejs_eventloop_lag_seconds'])
      )
      for (const metric of metrics) {
        expect(() => metric.set?.({}, 1)).not.toThrow()
        expect(() => metric.inc?.({})).not.toThrow()
        expect(() => metric.observe?.({ kind: 'major' }, 0.01)).not.toThrow()
      }
    } finally {
      delete (Object.prototype as Record<string, unknown>)['planted']
    }
  })

  it('add no writer to a metric that has none: a counter has no set and a gauge no observe', async () => {
    const registry = await createMetricsRegistry(
      normalizeCoreOptions({ metrics: { enabled: true, collectDefaultMetrics: true } })
    )
    const counter = registry.getSingleMetric('process_cpu_seconds_total') as unknown as Record<
      // the metric is inspected through members the typed API hides from this view
      string,
      unknown
    >
    const gauge = registry.getSingleMetric('process_start_time_seconds') as unknown as Record<
      // the metric is inspected through members the typed API hides from this view
      string,
      unknown
    >

    expect(typeof counter['set']).toBe('undefined')
    expect(typeof counter['observe']).toBe('undefined')
    expect(typeof gauge['observe']).toBe('undefined')
    expect(typeof counter['inc']).toBe('function')
    expect(typeof gauge['set']).toBe('function')
  })

  it('contain the write of a default counter, gauge and histogram, each through the writers it has', async () => {
    const registry = await createMetricsRegistry(
      normalizeCoreOptions({ metrics: { enabled: true, collectDefaultMetrics: true } })
    )
    const threw = (write: () => void): boolean => {
      try {
        write()
        return false
      } catch {
        return true
      }
    }
    const counter = registry.getSingleMetric('process_cpu_seconds_total') as unknown as {
      inc(labels: object): void
    }
    const gauge = registry.getSingleMetric('process_start_time_seconds') as unknown as {
      inc(labels: object): void
      set(labels: object, value: number): void
    }
    const histogram = registry.getSingleMetric('nodejs_gc_duration_seconds') as unknown as {
      observe(labels: object, value: number): void
    }
    Object.defineProperty(Object.prototype, 'planted', {
      value: 'x',
      enumerable: true,
      configurable: true,
      writable: true
    })
    try {
      expect({
        counter: { inc: threw(() => counter.inc({})) },
        gauge: { inc: threw(() => gauge.inc({})), set: threw(() => gauge.set({}, 1)) },
        histogram: { observe: threw(() => histogram.observe({ kind: 'major' }, 0.01)) }
      }).toStrictEqual({
        counter: { inc: false },
        gauge: { inc: false, set: false },
        histogram: { observe: false }
      })
    } finally {
      delete (Object.prototype as Record<string, unknown>)['planted']
    }
  })

  it('keep writing on the same metric once the name is gone, the refused write not recorded', async () => {
    const registry = await createMetricsRegistry(
      normalizeCoreOptions({ metrics: { enabled: true, collectDefaultMetrics: true } })
    )
    const histogram = registry.getSingleMetric('nodejs_gc_duration_seconds') as unknown as {
      // the metric is inspected through members the typed API hides from this view
      observe(labels: object, value: number): void
    }
    Object.defineProperty(Object.prototype, 'planted', {
      value: 'x',
      enumerable: true,
      configurable: true,
      writable: true
    })
    try {
      histogram.observe({ kind: 'major' }, 0.01)
    } finally {
      delete (Object.prototype as Record<string, unknown>)['planted']
    }

    histogram.observe({ kind: 'major' }, 0.01)

    expect(await registry.metrics()).toContain('nodejs_gc_duration_seconds_count{kind="major"} 1')
  })

  it('are contained on the utilization interval, which records again once the name is gone', async () => {
    const registry = await createMetricsRegistry(
      normalizeCoreOptions({ metrics: { enabled: true, collectDefaultMetrics: true } })
    )
    const ticks = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 350))
    const recorded = async (): Promise<number> =>
      Number(/utilization_histogram_count (\d+)/.exec(await registry.metrics())?.[1])
    Object.defineProperty(Object.prototype, 'planted', {
      value: 'x',
      enumerable: true,
      configurable: true,
      writable: true
    })
    try {
      await ticks()
    } finally {
      delete (Object.prototype as Record<string, unknown>)['planted']
    }
    const whilePlanted = await recorded()

    await ticks()

    expect(whilePlanted).toBe(0)
    expect(await recorded()).toBeGreaterThan(0)
  })
})
