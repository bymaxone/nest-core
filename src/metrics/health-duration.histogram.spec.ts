/**
 * Tests for the `bymax_core_health_check_duration_seconds` histogram.
 *
 * Layer: unit.
 * Goal: it is registered with the status gauge, observes each duration under the single label
 * `indicator`, and a refused write never reaches the readiness run.
 * Mocks: none; a name planted on `Object.prototype` makes the client refuse the write.
 */
import { normalizeCoreOptions } from '../core.options'
import { HEALTH_DURATION_METRIC, HealthStatusGauge } from './health-status.gauge'
import { createMetricsRegistry, loadPromClient } from './metrics.registry'
import type { MetricsRegistry } from './metrics.registry'

/** A fresh registry with the health metrics on it. */
async function registered(): Promise<{ registry: MetricsRegistry; gauge: HealthStatusGauge }> {
  const registry = await createMetricsRegistry(normalizeCoreOptions({ metrics: { enabled: true } }))
  return { registry, gauge: new HealthStatusGauge(registry, await loadPromClient()) }
}

describe('the check duration histogram', () => {
  it('counts each observation in its bucket, per indicator', async () => {
    const { registry, gauge } = await registered()

    gauge.observeDuration('db', 0.02)
    gauge.observeDuration('db', 3)

    const body = await registry.metrics()
    expect(HEALTH_DURATION_METRIC).toBe('bymax_core_health_check_duration_seconds')
    expect(body).toContain('# TYPE bymax_core_health_check_duration_seconds histogram')
    expect(body).toContain(
      'bymax_core_health_check_duration_seconds_bucket{le="0.005",indicator="db"} 0'
    )
    expect(body).toContain(
      'bymax_core_health_check_duration_seconds_bucket{le="0.025",indicator="db"} 1'
    )
    expect(body).toContain('bymax_core_health_check_duration_seconds_count{indicator="db"} 2')
  })

  it('has the documented buckets', async () => {
    const { registry, gauge } = await registered()

    gauge.observeDuration('db', 1)

    const bounds = [
      ...(await registry.metrics()).matchAll(/check_duration_seconds_bucket\{le="([^"]+)"/g)
    ].map((match) => match[1])
    expect(bounds).toStrictEqual([
      '0.005',
      '0.01',
      '0.025',
      '0.05',
      '0.1',
      '0.25',
      '0.5',
      '1',
      '2.5',
      '5',
      '+Inf'
    ])
  })

  it('drops a write the client refuses', async () => {
    const { registry, gauge } = await registered()

    Object.defineProperty(Object.prototype, 'planted', {
      value: 'x',
      enumerable: true,
      configurable: true
    })
    try {
      expect(() => gauge.observeDuration('db', 1)).not.toThrow()
    } finally {
      Reflect.deleteProperty(Object.prototype, 'planted')
    }
    expect(await registry.metrics()).not.toContain('check_duration_seconds_count')
  })
})
