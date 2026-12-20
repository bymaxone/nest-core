/**
 * @fileoverview The injection tokens of the rate limiter and the metadata key another library marks
 * its own limited handlers with.
 * @layer public-api
 */

/** Binds the {@link IRateLimitStore} the guard counts in. The application binds it. */
export const BYMAX_RATE_LIMIT_STORE: unique symbol = Symbol.for(
  '@bymax-one/nest-core:rate-limit-store'
)

/** Binds the optional {@link IRateLimitIdentity}. Without one, clients are counted by address. */
export const BYMAX_RATE_LIMIT_IDENTITY: unique symbol = Symbol.for(
  '@bymax-one/nest-core:rate-limit-identity'
)

/** The resolved, frozen options. */
export const BYMAX_RATE_LIMIT_OPTIONS: unique symbol = Symbol.for(
  '@bymax-one/nest-core:rate-limit-options'
)

/**
 * A handler or class that carries this metadata with the value `true` is limited by another
 * library, and this guard leaves it alone.
 */
export const BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA = 'bymax-one:rate-limit:external'

/** Binds the optional {@link IRateLimitExternalLimiter}, read per application. */
export const BYMAX_RATE_LIMIT_EXTERNAL_LIMITER: unique symbol = Symbol.for(
  '@bymax-one/nest-core:rate-limit-external-limiter'
)

/** The limiter's own reads, for the administration subpath. Not part of the public surface. */
export const BYMAX_RATE_LIMIT_REPORT: unique symbol = Symbol.for(
  '@bymax-one/nest-core:rate-limit-report'
)
