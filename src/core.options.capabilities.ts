/**
 * @fileoverview The `capabilities` option block: its consumer and resolved shapes, its defaults and
 * its validation.
 * @layer Configuration
 */
import { CAPABILITIES_KEYS } from './core.options.keys'
import { booleanOption, checkedBlock, refusal } from './option-validation'

/** The public capability document and the collection of contributions behind it. */
export interface CapabilitiesOptions {
  /**
   * Collect capability contributions at bootstrap and publish the public ones through
   * `CapabilitiesService` of `./capabilities`. Default: `false`: no contributor runs and the
   * document is empty.
   */
  enabled?: boolean
  /** How long a client may reuse the public document, in seconds, 0 to 86400. Default: `300`. */
  maxAgeSeconds?: number
}

/** Fully-resolved capability options. */
export interface ResolvedCapabilitiesOptions {
  /** Whether contributions are collected. */
  enabled: boolean
  /** The `max-age` of the public document. */
  maxAgeSeconds: number
}

/** The default {@link CapabilitiesOptions.maxAgeSeconds}. */
const DEFAULT_MAX_AGE_SECONDS = 300

/** The longest a client may reuse the public document: one day. */
const MAX_MAX_AGE_SECONDS = 86_400

/**
 * Resolve capability options against their defaults.
 *
 * @param given - The consumer block, if any.
 * @returns The resolved block.
 * @throws Error When `maxAgeSeconds` is not an integer from 0 to 86400, or the block is malformed.
 */
export function resolveCapabilities(given: unknown): ResolvedCapabilitiesOptions {
  const raw = checkedBlock<CapabilitiesOptions>('capabilities', given, CAPABILITIES_KEYS)
  const maxAgeSeconds = raw?.maxAgeSeconds ?? DEFAULT_MAX_AGE_SECONDS
  if (
    !Number.isSafeInteger(maxAgeSeconds) ||
    maxAgeSeconds < 0 ||
    maxAgeSeconds > MAX_MAX_AGE_SECONDS
  ) {
    throw refusal('capabilities.maxAgeSeconds', 'an integer from 0 to 86400', maxAgeSeconds)
  }
  return { enabled: booleanOption('capabilities.enabled', raw?.enabled, false), maxAgeSeconds }
}
