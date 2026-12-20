/**
 * @fileoverview Whether a route is left uncounted: skipped, or limited by another library.
 * @layer Utility
 */
import { RATE_LIMIT_SKIP_METADATA } from './rate-limit.skip'
import { BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA } from './rate-limit.tokens'

/** Answers, for one application, whether another limiter counts a route. Never throws. */
export type LimitsElsewhere = (controller: Function, handler: Function) => boolean

/** Whether the route is skipped, marked by the metadata, or `limitsElsewhere` says so. */
export function isUncounted(
  controller: Function,
  handler: Function,
  limitsElsewhere?: LimitsElsewhere
): boolean {
  return (
    [handler, controller].some(
      (target) =>
        Reflect.getMetadata(RATE_LIMIT_SKIP_METADATA, target) === true ||
        Reflect.getMetadata(BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA, target) === true
    ) || limitsElsewhere?.(controller, handler) === true
  )
}
