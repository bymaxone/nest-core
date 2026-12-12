/**
 * Tests for the metric catalogue against a real `@prometheus-io/client` registry (0.16.1): labels
 * read from the runtime metric instance, units resolved for every default collector, and the
 * fail-safe paths for a client that does not expose the label list.
 * @layer application
 */
import { normalizeCoreOptions } from '../core.options'
import { createMetricsRegistry } from '../metrics/metrics.registry'
import type { MetricsRegistry } from '../metrics/metrics.registry'
import { unitOf } from './metric-unit'
import { MetricsCatalogueService } from './metrics-catalogue.service'

/** A registry with the default collectors, and a labelled counter, gauge, histogram and summary. */
async function realRegistry(): Promise<MetricsRegistry> {
  const options = normalizeCoreOptions({
    metrics: { enabled: true, collectDefaultMetrics: true, defaultLabels: { app: 'demo' } }
  })
  const registry = await createMetricsRegistry(options)
  const client = await import('@prometheus-io/client')
  new client.Counter({
    name: 'app_jobs_total',
    help: 'Jobs.',
    labelNames: ['queue'],
    registers: [registry]
  })
  new client.Gauge({
    name: 'app_queue_depth_requests',
    help: 'Depth.',
    labelNames: ['queue'],
    registers: [registry]
  })
  new client.Histogram({
    name: 'app_job_duration_seconds',
    help: 'Duration.',
    labelNames: ['queue'],
    registers: [registry]
  })
  new client.Summary({
    name: 'app_job_size_bytes',
    help: 'Size.',
    labelNames: ['queue'],
    registers: [registry]
  })
  return registry
}

describe('MetricsCatalogueService on @prometheus-io/client 0.16.1', () => {
  it('lists every registered metric with a resolvable unit, default collectors included', async () => {
    const list = new MetricsCatalogueService(await realRegistry()).listMetrics()
    expect(list.length).toBeGreaterThan(10)
    expect(list.filter((metric) => unitOf(metric.name) === undefined).map((m) => m.name)).toEqual(
      []
    )
    expect(list.filter((metric) => metric.help === '')).toEqual([])
  })

  it('reads labels from the runtime instance and never advertises le, quantile or default labels', async () => {
    const service = new MetricsCatalogueService(await realRegistry())
    const byName = Object.fromEntries(service.listMetrics().map((m) => [m.name, m]))
    expect(byName['app_jobs_total']).toMatchObject({
      type: 'counter',
      labels: ['queue'],
      unit: 'count'
    })
    expect(byName['app_queue_depth_requests']).toMatchObject({ type: 'gauge', labels: ['queue'] })
    expect(byName['app_job_duration_seconds']).toMatchObject({
      type: 'histogram',
      labels: ['queue'],
      unit: 'seconds'
    })
    expect(byName['app_job_size_bytes']).toMatchObject({
      type: 'summary',
      labels: ['queue'],
      unit: 'bytes'
    })
    for (const metric of Object.values(byName)) {
      expect(metric.labels).not.toContain('le')
      expect(metric.labels).not.toContain('quantile')
      expect(metric.labels).not.toContain('app')
    }
  })

  it('finds a metric by name', async () => {
    const service = new MetricsCatalogueService(await realRegistry())
    expect(service.find('app_jobs_total')?.name).toBe('app_jobs_total')
    expect(service.find('nope')).toBeUndefined()
  })

  it('refuses with core.not_configured when metrics are not enabled', () => {
    expect(() => new MetricsCatalogueService().listMetrics()).toThrow(
      expect.objectContaining({ code: 'core.not_configured' })
    )
  })
})

describe('MetricsCatalogueService when the client does not expose a list of label names', () => {
  /** A registry stub whose one metric has the given `labelNames`. */
  function stub(extra: Record<string, unknown>, type = 'counter'): MetricsCatalogueService {
    const metric = { name: 'x_total', help: 'h', type, ...extra }
    return new MetricsCatalogueService({
      getMetricsAsArray: () => [metric]
    } as unknown as MetricsRegistry)
  }

  it.each([
    ['absent', {}],
    ['not an array', { labelNames: 'queue' }],
    ['an entry that is not a string', { labelNames: ['queue', 1] }]
  ])('degrades to no labels when labelNames is %s', (_case, extra) => {
    expect(stub(extra).listMetrics()[0]?.labels).toEqual([])
  })

  it('skips a metric of a type the catalogue does not describe', () => {
    expect(stub({ labelNames: [] }, 'unknown').listMetrics()).toEqual([])
  })

  it('removes the reserved label of a histogram and a summary only', () => {
    expect(
      stub({ labelNames: ['le', 'quantile', 'a'] }, 'histogram').listMetrics()[0]?.labels
    ).toEqual(['quantile', 'a'])
    expect(
      stub({ labelNames: ['le', 'quantile', 'a'] }, 'summary').listMetrics()[0]?.labels
    ).toEqual(['le', 'a'])
  })

  it('falls back to count for a name that states no unit', () => {
    const service = new MetricsCatalogueService({
      getMetricsAsArray: () => [{ name: 'mystery', help: 'h', type: 'gauge' }]
    } as unknown as MetricsRegistry)
    expect(service.listMetrics()[0]?.unit).toBe('count')
  })
})

describe('MetricsCatalogueService reserved labels and refusals', () => {
  const only = (type: string): readonly string[] | undefined =>
    new MetricsCatalogueService({
      getMetricsAsArray: () => [
        { name: 'x_total', help: 'h', type, labelNames: ['le', 'quantile', 'a'] }
      ]
    } as unknown as MetricsRegistry).listMetrics()[0]?.labels

  it('keeps le and quantile on a counter and a gauge, which reserve neither', () => {
    expect(only('counter')).toEqual(['le', 'quantile', 'a'])
    expect(only('gauge')).toEqual(['le', 'quantile', 'a'])
  })

  it('drops quantile only from a summary and le only from a histogram', () => {
    expect(only('summary')).toEqual(['le', 'a'])
    expect(only('histogram')).toEqual(['quantile', 'a'])
  })

  it('says the registry is not configured', () => {
    expect(() => new MetricsCatalogueService().listMetrics()).toThrow(
      'the metrics registry is not configured'
    )
  })
})
