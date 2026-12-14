/**
 * @fileoverview The metadata key that leaves a handler or a class uncounted. It is its own file so
 * the health and metrics controllers can carry it without the rest of the limiter.
 * @layer Constants
 */

/** Set to `true` on a handler or class the guard does not count. */
export const RATE_LIMIT_SKIP_METADATA = Symbol.for('@bymax-one/nest-core:rate-limit-skip')
