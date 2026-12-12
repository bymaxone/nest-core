/**
 * @fileoverview The error codes of the metrics administration surface. Each is the `code` of an error
 * the services throw, so the envelope filter passes it through with the status it was thrown with.
 * The dotted form is shared with the sibling administration subpaths of the other Bymax libraries.
 * @layer Constants
 */

/** `503`: the metrics store could not be read: unreachable, timed out, a failure status or an unparseable body. */
export const CORE_STORE_UNAVAILABLE = 'core.store_unavailable'

/** `400`: a parameter failed validation. */
export const CORE_INVALID_QUERY = 'core.invalid_query'

/** `400`: a request went past a published bound. */
export const CORE_LIMIT_EXCEEDED = 'core.limit_exceeded'

/** `503`: the feature is not configured: no store URL, or no metrics registry. */
export const CORE_NOT_CONFIGURED = 'core.not_configured'
