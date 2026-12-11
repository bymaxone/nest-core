/**
 * @fileoverview The dependency-injection token of the metrics administration options. Minted with
 * `Symbol.for`, like every token of this package, so the identity is the same in every bundle.
 * @layer Constants
 */

/** Provides the resolved, frozen {@link ResolvedMetricsAdminOptions}. */
export const BYMAX_METRICS_ADMIN_OPTIONS: unique symbol = Symbol.for(
  '@bymax-one/nest-core:metrics-admin-options'
)
