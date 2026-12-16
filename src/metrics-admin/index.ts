/**
 * @fileoverview The `@bymax-one/nest-core/metrics-admin` subpath: a read-only metric catalogue and
 * bounded series queries over a Prometheus-compatible store. Services only: no controller, no guard,
 * no authentication.
 * @layer Public API
 */
export { MetricsAdminModule } from './metrics-admin.module'
export type { MetricsAdminModuleAsyncOptions } from './metrics-admin.module'
export type { MetricsAdminOptions } from './metrics-admin.options'
export { BYMAX_METRICS_ADMIN_OPTIONS } from './metrics-admin.tokens'
export { MetricsAdminError, MetricsAdminConfigError } from './metrics-admin.error'
export type { MetricsAdminCatalogueCode, MetricsAdminErrorCode } from './metrics-admin.error'
export {
  CORE_INVALID_QUERY,
  CORE_LIMIT_EXCEEDED,
  CORE_NOT_CONFIGURED,
  CORE_STORE_UNAVAILABLE
} from './metrics-admin.codes'
export {
  BYMAX_METRICS_ADMIN_LIMIT_EXCEEDED,
  BYMAX_METRICS_ADMIN_NOT_CONFIGURED,
  BYMAX_METRICS_ADMIN_STORE_UNAVAILABLE
} from '../envelope/error-codes'
export { MetricsCatalogueService } from './metrics-catalogue.service'
export type { CatalogueMetric, CatalogueMetricType } from './metrics-catalogue.service'
export { MetricsSeriesService, QUANTILES } from './metrics-series.service'
export type {
  GaugeAggregation,
  MetricsAdminConfigReport,
  SeriesQuery
} from './metrics-series.service'
export type { SeriesEntry, SeriesPoint, SeriesResult } from './series-result'
export type { MetricUnit } from './metric-unit'
