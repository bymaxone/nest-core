/**
 * @fileoverview Bounded, read-only series queries over a Prometheus-compatible store. A caller
 * names a catalogue metric and label names; this service builds the query, so no query language
 * crosses the boundary.
 * @layer Application
 */
import { Inject, Injectable } from '@nestjs/common'

import {
  invalidQuery,
  limitExceeded,
  notConfigured,
  StoreFault,
  storeUnavailable
} from './metrics-admin.error'
import { FILTER_RECORD_RULE, isFilterRecord } from './metrics-admin.options'
import type { ResolvedMetricsAdminOptions } from './metrics-admin.options'
import { BYMAX_METRICS_ADMIN_OPTIONS } from './metrics-admin.tokens'
import { MetricsCatalogueService } from './metrics-catalogue.service'
import type { CatalogueMetric } from './metrics-catalogue.service'
import { byClause, escapeLabelValue, labelName, metricName, selectorOf } from './promql'
import { foldToTopN } from './series-result'
import type { FoldMode, SeriesEntry, SeriesResult } from './series-result'
import { StoreClient } from './store-client'
import type { StoreSeries } from './store-client'

/** The quantiles a histogram or summary read accepts. */
export const QUANTILES: readonly number[] = [0.5, 0.9, 0.95, 0.99]

/** How a gauge's series are combined across the dropped labels. */
export type GaugeAggregation = 'sum' | 'avg' | 'max'

/** What a caller asks `querySeries` for. */
export interface SeriesQuery {
  /** A catalogue metric name. */
  readonly metric: string
  /** Window start, epoch milliseconds. */
  readonly from: number
  /** Window end, epoch milliseconds. */
  readonly to: number
  /** Resolution in whole seconds. */
  readonly stepSeconds: number
  /** Catalogue labels to break the series down by. */
  readonly groupBy?: readonly string[]
  /**
   * Label equalities; each name a catalogue label, each value bounded and escaped. A filter whose
   * value is `undefined` is not applied.
   */
  readonly filters?: Readonly<Record<string, string | undefined>>
  /** Histograms and summaries only. Default `0.99`. */
  readonly quantile?: number
  /** Series kept before the rest fold into one remainder. */
  readonly topN?: number
  /** Gauges only. Default `sum`. */
  readonly aggregation?: GaugeAggregation
  /** Cancels the read. */
  readonly signal?: AbortSignal
}

/** What `describeConfig` reports: bounds and reachability, never a URL or a header. */
export interface MetricsAdminConfigReport {
  readonly isStoreConfigured: boolean
  readonly isStoreReachable: boolean
  readonly maxPoints: number
  readonly maxWindowMs: number
  readonly retentionHours: number
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly maxTopN: number
  readonly nodeVersion: string
}

const MAX_GROUP_BY = 4

/** Sums add up in the remainder; a quantile or maximum never exceeds its largest. */
function foldMode(metric: CatalogueMetric, aggregation: GaugeAggregation): FoldMode {
  if (metric.type === 'counter') return 'sum'
  return metric.type === 'gauge' && aggregation === 'sum' ? 'sum' : 'max'
}

/** Whether a metric's seconds counter is served as cores. */
function isSecondsCounter(metric: CatalogueMetric): boolean {
  return metric.type === 'counter' && metric.name.endsWith('_seconds_total')
}

/** Reads series from the store. */
@Injectable()
export class MetricsSeriesService {
  private readonly client: StoreClient

  constructor(
    @Inject(BYMAX_METRICS_ADMIN_OPTIONS) private readonly options: ResolvedMetricsAdminOptions,
    @Inject(MetricsCatalogueService) private readonly catalogue: MetricsCatalogueService
  ) {
    this.client = new StoreClient(options)
  }

  /** Bounds, whether a store is configured and whether it answers. */
  async describeConfig(signal?: AbortSignal): Promise<MetricsAdminConfigReport> {
    const isStoreConfigured = this.client.isConfigured
    return {
      isStoreConfigured,
      isStoreReachable: isStoreConfigured && (await this.client.isReachable(signal)),
      maxPoints: this.options.maxPoints,
      maxWindowMs: this.options.maxWindowMs,
      retentionHours: this.options.retentionHours,
      timeoutMs: this.options.timeoutMs,
      maxResponseBytes: this.options.maxResponseBytes,
      maxTopN: this.options.maxTopN,
      nodeVersion: process.version
    }
  }

  /**
   * Read one metric over a window.
   *
   * @throws {MetricsAdminError} `core.invalid_query`, `core.limit_exceeded`, `core.not_configured` or `core.store_unavailable`.
   */
  async querySeries(query: SeriesQuery): Promise<SeriesResult> {
    if (!this.client.isConfigured) throw notConfigured('the metrics store')
    const metric = this.resolveMetric(query.metric)
    this.checkWindow(query)
    const groupBy = this.groupBy(metric, query.groupBy)
    const equalities = this.equalities(metric, query.filters)
    const topN = this.topN(query.topN)
    const quantile = this.quantile(metric, query.quantile)
    const aggregation = this.aggregation(metric, query.aggregation)
    const window = `${this.rateWindowSeconds(query.stepSeconds)}s`
    const text = this.build(metric, {
      groupBy,
      selector: selectorOf(equalities),
      window,
      quantile,
      aggregation
    })
    const raw = await this.client.queryRange(
      text,
      query.from,
      query.to,
      query.stepSeconds,
      query.signal
    )
    let entries: SeriesEntry[]
    try {
      entries = raw.map((series) => this.entry(metric, groupBy, series))
    } catch (cause) {
      throw storeUnavailable(cause)
    }
    const folded = foldToTopN(entries, topN, foldMode(metric, aggregation))
    return { series: folded.series, unit: this.unit(metric), topN, isComplete: folded.isComplete }
  }

  private resolveMetric(name: unknown): CatalogueMetric {
    if (typeof name !== 'string') throw invalidQuery('metric', 'must be a string')
    const metric = this.catalogue.find(name)
    if (metric === undefined) throw invalidQuery('metric', 'is not a registered metric')
    metricName(metric.name)
    return metric
  }

  private checkWindow(query: SeriesQuery): void {
    const { from, to, stepSeconds } = query
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || to <= from) {
      throw invalidQuery('from', 'and to must be epoch milliseconds with to after from')
    }
    if (!Number.isSafeInteger(stepSeconds) || stepSeconds < 1) {
      throw invalidQuery('stepSeconds', 'must be a positive integer')
    }
    if (to - from > this.options.maxWindowMs)
      throw limitExceeded('to', 'makes the window wider than maxWindowMs')
    if (stepSeconds * 1000 > to - from) {
      throw limitExceeded('stepSeconds', 'is longer than the window')
    }
    if (Math.floor((to - from) / (1000 * stepSeconds)) + 1 > this.options.maxPoints) {
      throw limitExceeded('stepSeconds', 'would return more points than maxPoints')
    }
  }

  /** Four scrapes or one step, never past `maxWindowMs`. */
  private rateWindowSeconds(stepSeconds: number): number {
    const wanted = Math.max(stepSeconds, 4 * this.options.scrapeIntervalSeconds)
    return Math.min(wanted, Math.ceil(this.options.maxWindowMs / 1000))
  }

  private groupBy(
    metric: CatalogueMetric,
    given: readonly string[] | undefined
  ): readonly string[] {
    if (given === undefined) return []
    if (
      !Array.isArray(given) ||
      given.length > MAX_GROUP_BY ||
      new Set(given).size !== given.length
    ) {
      throw invalidQuery('groupBy', `must be up to ${MAX_GROUP_BY} distinct label names`)
    }
    return given.map((name) => this.catalogueLabel(metric, 'groupBy', name))
  }

  private catalogueLabel(metric: CatalogueMetric, parameter: string, name: unknown): string {
    if (typeof name !== 'string') throw invalidQuery(parameter, 'has a name that is not a string')
    labelName(parameter, name)
    if (!metric.labels.includes(name))
      throw invalidQuery(parameter, 'names a label the metric does not have')
    return name
  }

  private equalities(
    metric: CatalogueMetric,
    filters: SeriesQuery['filters']
  ): (readonly [string, string])[] {
    const fixed = this.options.selector
    const asked: unknown = filters ?? {}
    if (!isFilterRecord(asked)) throw invalidQuery('filters', FILTER_RECORD_RULE)
    const sent = Object.entries(asked as Record<string, string>).filter(
      ([, value]: [string, string | undefined]) => value !== undefined
    )
    const given = sent.map(([name, value]) => {
      this.catalogueLabel(metric, 'filters', name)
      if (fixed.some(([fixedName]) => fixedName === name))
        throw invalidQuery('filters', 'cannot override the fixed selector')
      escapeLabelValue('filters', value)
      return [name, value] as const
    })
    return [...fixed, ...given]
  }

  private topN(given: number | undefined): number {
    if (given === undefined) return this.options.topN
    if (!Number.isSafeInteger(given) || given < 1)
      throw invalidQuery('topN', 'must be a positive integer')
    if (given > this.options.maxTopN) throw limitExceeded('topN', 'is above maxTopN')
    return given
  }

  private quantile(metric: CatalogueMetric, given: number | undefined): number {
    const quantiled = metric.type === 'histogram' || metric.type === 'summary'
    if (given !== undefined && !quantiled)
      throw invalidQuery('quantile', 'applies to histograms and summaries only')
    if (given === undefined) return 0.99
    if (!QUANTILES.includes(given))
      throw invalidQuery('quantile', `must be one of ${QUANTILES.join(', ')}`)
    return given
  }

  private aggregation(
    metric: CatalogueMetric,
    given: GaugeAggregation | undefined
  ): GaugeAggregation {
    if (given !== undefined && metric.type !== 'gauge')
      throw invalidQuery('aggregation', 'applies to gauges only')
    if (given === undefined) return 'sum'
    if (given !== 'sum' && given !== 'avg' && given !== 'max')
      throw invalidQuery('aggregation', 'must be sum, avg or max')
    return given
  }

  private build(
    metric: CatalogueMetric,
    parts: {
      groupBy: readonly string[]
      selector: string
      window: string
      quantile: number
      aggregation: GaugeAggregation
    }
  ): string {
    const { groupBy, selector, window, quantile, aggregation } = parts
    const name = metric.name
    switch (metric.type) {
      case 'counter':
        return `sum${byClause(groupBy)} (rate(${name}${selector}[${window}]))`
      case 'histogram':
        return `histogram_quantile(${quantile}, sum${byClause(['le', ...groupBy])} (rate(${name}_bucket${selector}[${window}])))`
      case 'summary': {
        const equalities =
          selector === ''
            ? `{quantile="${quantile}"}`
            : `${selector.slice(0, -1)},quantile="${quantile}"}`
        return `max${byClause(groupBy)} (${name}${equalities})`
      }
      case 'gauge':
        return `${aggregation}${byClause(groupBy)} (${name}${selector})`
    }
  }

  private unit(metric: CatalogueMetric): string {
    if (isSecondsCounter(metric)) return 'cores'
    if (metric.type === 'counter') return 'per_second'
    return metric.unit
  }

  private entry(
    metric: CatalogueMetric,
    groupBy: readonly string[],
    series: StoreSeries
  ): SeriesEntry {
    const label =
      groupBy.length === 0
        ? metric.name
        : groupBy
            .map((name) => {
              const value = Object.entries(series.metric).find(([key]) => key === name)?.[1] ?? ''
              return `${name}=${value.replace(/[\\,=]/g, '\\$&')}`
            })
            .join(',')
    const points = series.values.flatMap(([seconds, text]): [number, number][] => {
      if (['NaN', '+Inf', '-Inf', 'Inf'].includes(text)) return []
      const value = Number(text)
      if (text.trim() === '' || Number.isNaN(value)) throw new StoreFault('sample is not a number')
      if (!Number.isFinite(value)) return []
      return [[Math.round(seconds * 1000), value]]
    })
    points.sort((a, b) => a[0] - b[0])
    return { label, points, isRemainder: false }
  }
}
