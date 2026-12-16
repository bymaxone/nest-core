/**
 * Tests pinning the published surface of the `./metrics-admin` barrel.
 * @layer unit
 */
import * as barrel from './index'

describe('the metrics-admin barrel', () => {
  it('exports exactly the documented runtime names', () => {
    expect(Object.keys(barrel).sort()).toEqual(
      [
        'BYMAX_METRICS_ADMIN_LIMIT_EXCEEDED',
        'BYMAX_METRICS_ADMIN_NOT_CONFIGURED',
        'BYMAX_METRICS_ADMIN_OPTIONS',
        'BYMAX_METRICS_ADMIN_STORE_UNAVAILABLE',
        'CORE_INVALID_QUERY',
        'CORE_LIMIT_EXCEEDED',
        'CORE_NOT_CONFIGURED',
        'CORE_STORE_UNAVAILABLE',
        'MetricsAdminConfigError',
        'MetricsAdminError',
        'MetricsAdminModule',
        'MetricsCatalogueService',
        'MetricsSeriesService',
        'QUANTILES'
      ].sort()
    )
  })

  it('resolves every export to a defined value', () => {
    for (const name of Object.keys(barrel)) expect(Reflect.get(barrel, name)).toBeDefined()
  })

  it('mints the options token in the shared registry', () => {
    expect(barrel.BYMAX_METRICS_ADMIN_OPTIONS).toBe(
      Symbol.for('@bymax-one/nest-core:metrics-admin-options')
    )
  })
})
