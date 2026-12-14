/**
 * @fileoverview DI tokens of the `./admin` subpath.
 * @layer Contract
 */

/** Provides the validated options of `BymaxCoreAdminModule`. */
export const BYMAX_CORE_ADMIN_OPTIONS: unique symbol = Symbol.for(
  '@bymax-one/nest-core:admin-options'
)

/** Bind an `IAdminAuditSink` here; without one every administration action is refused. */
export const BYMAX_ADMIN_AUDIT_SINK: unique symbol = Symbol.for(
  '@bymax-one/nest-core:admin-audit-sink'
)
