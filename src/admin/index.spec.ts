/**
 * Tests pinning the published surface of the `./admin` barrel.
 * @layer unit
 */
import * as barrel from './index'

describe('the admin barrel', () => {
  it('exports exactly the documented runtime names', () => {
    expect(Object.keys(barrel).sort()).toEqual(
      [
        'BYMAX_ADMIN_AUDIT_FAILED',
        'BYMAX_ADMIN_AUDIT_SINK',
        'BYMAX_ADMIN_AUDIT_UNAVAILABLE',
        'BYMAX_ADMIN_INVALID_ACTOR',
        'BYMAX_ADMIN_INVALID_QUERY',
        'BYMAX_CORE_ADMIN_OPTIONS',
        'BYMAX_RATE_LIMIT_ENTRY_NOT_FOUND',
        'BYMAX_RATE_LIMIT_NOT_CONFIGURED',
        'BYMAX_READINESS_UNAVAILABLE',
        'BymaxCoreAdminModule',
        'HealthAdminService',
        'RateLimitAdminService',
        'RouteCatalogueService',
        'RuntimeDescriptionService',
        'prepareBymaxRouteCatalogue'
      ].sort()
    )
  })

  it('resolves every export to a defined value', () => {
    for (const name of Object.keys(barrel)) expect(Reflect.get(barrel, name)).toBeDefined()
  })

  it('mints the audit sink token in the shared registry', () => {
    expect(barrel.BYMAX_ADMIN_AUDIT_SINK).toBe(Symbol.for('@bymax-one/nest-core:admin-audit-sink'))
  })

  it('mints the options token in the shared registry', () => {
    expect(barrel.BYMAX_CORE_ADMIN_OPTIONS).toBe(Symbol.for('@bymax-one/nest-core:admin-options'))
  })
})
