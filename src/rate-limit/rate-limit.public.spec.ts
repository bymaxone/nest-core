/**
 * Test of the public surface of the rate limit and testing subpaths.
 *
 * Layer: unit.
 * Goal: each barrel exports exactly the names the documentation lists.
 * Mocks: none.
 */
import * as testing from '../testing'
import * as surface from './index'

describe('the rate limit barrel', () => {
  it('exports the module, the guard, the decorators, the tokens, the store and the code', () => {
    expect(Object.values(surface).every((member) => member !== undefined)).toBe(true)
    expect(Object.keys(surface).sort()).toEqual([
      'BYMAX_RATE_LIMIT_EXTERNAL_LIMITER',
      'BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA',
      'BYMAX_RATE_LIMIT_IDENTITY',
      'BYMAX_RATE_LIMIT_OPTIONS',
      'BYMAX_RATE_LIMIT_STORE',
      'BYMAX_RATE_LIMIT_STORE_UNAVAILABLE',
      'BymaxRateLimitGuard',
      'BymaxRateLimitModule',
      'InMemoryRateLimitStore',
      'RateLimit',
      'SkipRateLimit',
      'maskRateLimitClient'
    ])
  })

  it('exports the store contract from the testing barrel', () => {
    expect(Object.keys(testing)).toEqual(['describeRateLimitStoreContract'])
  })
})
