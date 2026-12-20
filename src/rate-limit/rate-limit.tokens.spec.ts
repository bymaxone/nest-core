/**
 * Test of the rate limiter's injection tokens and metadata keys.
 *
 * Layer: unit.
 * Goal: each is the registry symbol of its documented key, so every bundle sees the same identity.
 * Mocks: none.
 */
import { RATE_LIMIT_BUCKET_METADATA } from './rate-limit.decorators'
import { RATE_LIMIT_SKIP_METADATA } from './rate-limit.skip'
import {
  BYMAX_RATE_LIMIT_EXTERNAL_LIMITER,
  BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA,
  BYMAX_RATE_LIMIT_IDENTITY,
  BYMAX_RATE_LIMIT_OPTIONS,
  BYMAX_RATE_LIMIT_REPORT,
  BYMAX_RATE_LIMIT_STORE
} from './rate-limit.tokens'

describe('the rate limit tokens', () => {
  it.each([
    ['rate-limit-store', BYMAX_RATE_LIMIT_STORE],
    ['rate-limit-identity', BYMAX_RATE_LIMIT_IDENTITY],
    ['rate-limit-external-limiter', BYMAX_RATE_LIMIT_EXTERNAL_LIMITER],
    ['rate-limit-options', BYMAX_RATE_LIMIT_OPTIONS],
    ['rate-limit-report', BYMAX_RATE_LIMIT_REPORT],
    ['rate-limit-skip', RATE_LIMIT_SKIP_METADATA],
    ['rate-limit-bucket', RATE_LIMIT_BUCKET_METADATA]
  ])('registers %s', (name, token) => {
    expect(token).toBe(Symbol.for(`@bymax-one/nest-core:${name}`))
  })

  it('names the marker of an external limiter as a plain string another library can write', () => {
    expect(BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA).toBe('bymax-one:rate-limit:external')
  })
})
