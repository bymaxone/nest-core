/**
 * @fileoverview The error codes of the metrics administration surface. Each is the `code` of an error
 * the services throw, so the envelope filter passes it through with the status it was thrown with.
 * The dotted form is shared with the sibling administration subpaths of the other Bymax libraries.
 * @layer Constants
 */
import {
  BYMAX_ADMIN_INVALID_QUERY,
  BYMAX_METRICS_ADMIN_LIMIT_EXCEEDED,
  BYMAX_METRICS_ADMIN_NOT_CONFIGURED,
  BYMAX_METRICS_ADMIN_STORE_UNAVAILABLE
} from '../envelope/error-codes'

/** `503`: the metrics store could not be read: unreachable, timed out, a failure status or an unparseable body. */
export const CORE_STORE_UNAVAILABLE = 'core.store_unavailable'

/** `400`: a parameter failed validation. */
export const CORE_INVALID_QUERY = 'core.invalid_query'

/** `400`: a request went past a published bound. */
export const CORE_LIMIT_EXCEEDED = 'core.limit_exceeded'

/** `503`: the feature is not configured: no store URL, or no metrics registry. */
export const CORE_NOT_CONFIGURED = 'core.not_configured'

/** The dotted codes the services throw. */
type DottedCode =
  | typeof CORE_STORE_UNAVAILABLE
  | typeof CORE_INVALID_QUERY
  | typeof CORE_LIMIT_EXCEEDED
  | typeof CORE_NOT_CONFIGURED

/**
 * The catalogue name a dotted code answers with beside it, in `details.catalogue`.
 *
 * @param code - One of the four dotted codes.
 * @returns The `BYMAX_*` name of the same condition.
 */
export function catalogueOf(
  code: DottedCode
):
  | typeof BYMAX_METRICS_ADMIN_STORE_UNAVAILABLE
  | typeof BYMAX_ADMIN_INVALID_QUERY
  | typeof BYMAX_METRICS_ADMIN_LIMIT_EXCEEDED
  | typeof BYMAX_METRICS_ADMIN_NOT_CONFIGURED {
  switch (code) {
    case CORE_STORE_UNAVAILABLE:
      return BYMAX_METRICS_ADMIN_STORE_UNAVAILABLE
    case CORE_INVALID_QUERY:
      return BYMAX_ADMIN_INVALID_QUERY
    case CORE_LIMIT_EXCEEDED:
      return BYMAX_METRICS_ADMIN_LIMIT_EXCEEDED
    case CORE_NOT_CONFIGURED:
      return BYMAX_METRICS_ADMIN_NOT_CONFIGURED
  }
}
