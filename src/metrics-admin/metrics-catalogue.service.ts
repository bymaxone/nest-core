/**
 * @fileoverview The catalogue of the metrics this process registers: name, type, help, labels and
 * unit, read from the registry. It is the allow-list the series service validates against.
 * @layer Application
 */
import { Inject, Injectable, Optional } from '@nestjs/common'

import { BYMAX_METRICS_REGISTRY } from '../core.tokens'
import { unitOf } from './metric-unit'
import type { MetricUnit } from './metric-unit'
import { notConfigured } from './metrics-admin.error'

/** The metric types the catalogue reports. */
export type CatalogueMetricType = 'counter' | 'gauge' | 'histogram' | 'summary'

/** One metric of the catalogue. */
export interface CatalogueMetric {
  readonly name: string
  readonly type: CatalogueMetricType
  readonly help: string
  /** Label names a query may group or filter by; never `le` or `quantile`, never default labels. */
  readonly labels: readonly string[]
  readonly unit: MetricUnit
}

const TYPES: ReadonlySet<string> = new Set(['counter', 'gauge', 'histogram', 'summary'])

/** The labels a metric instance declares, or none when the client does not expose a list of strings. */
function labelsOf(metric: object, type: CatalogueMetricType): readonly string[] {
  const names: unknown = Reflect.get(metric, 'labelNames')
  if (!Array.isArray(names) || !names.every((name) => typeof name === 'string')) return []
  const reserved = type === 'histogram' ? 'le' : type === 'summary' ? 'quantile' : undefined
  return names.filter((name: string) => name !== reserved)
}

/** What the catalogue reads of a metrics registry. */
interface CatalogueRegistry {
  getMetricsAsArray(): readonly {
    readonly name: string
    readonly type: unknown
    readonly help: string
  }[]
}

/** Lists the metrics this process registers. */
@Injectable()
export class MetricsCatalogueService {
  constructor(
    @Optional() @Inject(BYMAX_METRICS_REGISTRY) private readonly registry?: CatalogueRegistry
  ) {}

  /**
   * Every metric the registry holds, default collectors included.
   *
   * @throws {MetricsAdminError} `core.not_configured` when metrics are not enabled.
   */
  listMetrics(): readonly CatalogueMetric[] {
    if (this.registry === undefined) throw notConfigured('the metrics registry')
    return this.registry.getMetricsAsArray().flatMap((metric) => {
      const type = String(metric.type)
      if (!TYPES.has(type)) return []
      const kind = type as CatalogueMetricType
      return [
        {
          name: metric.name,
          type: kind,
          help: metric.help,
          labels: labelsOf(metric, kind),
          unit: unitOf(metric.name) ?? 'count'
        }
      ]
    })
  }

  /** One metric by name, or `undefined`. */
  find(name: string): CatalogueMetric | undefined {
    return this.listMetrics().find((metric) => metric.name === name)
  }
}
