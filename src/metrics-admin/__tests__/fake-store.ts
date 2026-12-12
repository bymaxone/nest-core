/**
 * Test scaffolding for the metrics administration specs: a fake `fetch` that records every request
 * and answers as a Prometheus store would, and a series service built over a stub registry.
 * @layer test
 */
import type { MetricsRegistry } from '../../metrics/metrics.registry'
import { resolveMetricsAdminOptions } from '../metrics-admin.options'
import type { MetricsAdminOptions } from '../metrics-admin.options'
import { MetricsCatalogueService } from '../metrics-catalogue.service'
import { MetricsSeriesService } from '../metrics-series.service'

/** One request the fake store received. */
export interface Seen {
  readonly url: URL
  readonly init: RequestInit
}

/** A matrix response body for the given series. */
export function matrix(
  result: { metric: Record<string, string>; values: [number, string][] }[]
): string {
  return JSON.stringify({ status: 'success', data: { resultType: 'matrix', result } })
}

/** A `fetch` answering every request with `answer`, recording what it was asked. */
export function fakeFetch(answer: (url: URL, init: RequestInit) => Response | Promise<Response>): {
  fetch: typeof fetch
  seen: Seen[]
} {
  const seen: Seen[] = []
  const stub = (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input))
    seen.push({ url, init: init ?? {} })
    return Promise.resolve(answer(url, init ?? {}))
  }
  return { fetch: stub as typeof fetch, seen }
}

/** One metric of a stub registry. */
export interface StubMetric {
  readonly name: string
  readonly help: string
  readonly type: string
  readonly labelNames: readonly string[]
}

/** The metrics of the stub registry. */
const METRICS: readonly StubMetric[] = [
  { name: 'app_jobs_total', help: 'Jobs.', type: 'counter', labelNames: ['queue', 'result'] },
  { name: 'app_cpu_seconds_total', help: 'CPU.', type: 'counter', labelNames: [] },
  { name: 'app_depth_requests', help: 'Depth.', type: 'gauge', labelNames: ['queue'] },
  { name: 'app_wait_seconds', help: 'Wait.', type: 'histogram', labelNames: ['queue', 'le'] },
  { name: 'app_size_bytes', help: 'Size.', type: 'summary', labelNames: ['queue', 'quantile'] }
]

/** A series service over the stub registry and a fake store. */
export function seriesService(
  options: MetricsAdminOptions & { noStore?: boolean; metrics?: readonly StubMetric[] },
  answer: (url: URL, init: RequestInit) => Response | Promise<Response>
): { service: MetricsSeriesService; seen: Seen[] } {
  const { fetch: fake, seen } = fakeFetch(answer)
  const { noStore, metrics, ...given } = options
  const registry = { getMetricsAsArray: () => metrics ?? METRICS } as unknown as MetricsRegistry
  const resolved = resolveMetricsAdminOptions(
    noStore === true
      ? { fetch: fake, ...given }
      : { storeUrl: 'http://prom.test:9090', fetch: fake, ...given }
  )
  return {
    service: new MetricsSeriesService(resolved, new MetricsCatalogueService(registry)),
    seen
  }
}
