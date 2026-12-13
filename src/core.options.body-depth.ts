/**
 * @fileoverview The `bodyDepth` option block: its consumer and resolved shapes, its default and its
 * validation.
 * @layer Configuration
 */
import { BODY_DEPTH_KEYS } from './core.options.keys'
import { booleanOption, checkedBlock } from './option-validation'
import { positiveSafeInteger } from './positive-integer'

/** Request-body nesting limit, applied before the application's own validation runs. */
export interface BodyDepthOptions {
  /**
   * Refuse a parsed request body nested deeper than {@link BodyDepthOptions.maxDepth} with a
   * `400` through the error envelope. Default: `false`.
   *
   * Off by default because turning it on rejects bodies that are accepted today. Enable it:
   * a body of a few thousand nested arrays is only a few kilobytes, and a recursive validator
   * or transformer overflows the stack on it, so the request is answered `500`, with no
   * credential needed. The check runs before routing, on the body the parser already produced, so it covers the Express adapter and a body parsed by
   * Nest's own parsers; it does not cover Fastify.
   */
  enabled?: boolean
  /**
   * The deepest nesting a body may have: `[[1]]` is depth 2, a flat object or array is depth 1,
   * and a scalar is depth 0. Must be a positive safe integer. Default: `32`.
   */
  maxDepth?: number
}

/** Fully-resolved body-depth options. */
export interface ResolvedBodyDepthOptions {
  enabled: boolean
  maxDepth: number
}

/** The default {@link BodyDepthOptions.maxDepth}. */
export const DEFAULT_MAX_BODY_DEPTH = 32

/**
 * Resolve body-depth options against their defaults, failing at boot on a limit that could
 * never admit a body or never refuse one.
 *
 * @param given - The consumer bodyDepth block, if any.
 * @returns The fully-populated body-depth options.
 * @throws Error When `maxDepth` is not a positive safe integer.
 */
export function resolveBodyDepth(given: unknown): ResolvedBodyDepthOptions {
  const raw = checkedBlock<BodyDepthOptions>('bodyDepth', given, BODY_DEPTH_KEYS)
  const maxDepth = positiveSafeInteger(
    'bodyDepth.maxDepth',
    raw?.maxDepth ?? DEFAULT_MAX_BODY_DEPTH
  )
  return { enabled: booleanOption('bodyDepth.enabled', raw?.enabled, false), maxDepth }
}
