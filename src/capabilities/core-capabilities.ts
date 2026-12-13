/**
 * @fileoverview What this package says about itself: one entry per name of
 * `BYMAX_CORE_CAPABILITIES`, read off the resolved options.
 * @layer Utility
 */
import type { ResolvedCoreOptions } from '../core.options'
import { BYMAX_CORE_CAPABILITIES } from './capability.contract'
import type { CapabilityEntry } from './capability.contract'

/** Whether each name is on, and whether the public document may carry it. */
const CORE_ENTRIES: Record<
  (typeof BYMAX_CORE_CAPABILITIES)[number],
  {
    readonly isPublic: boolean
    readonly isOn: (
      options: ResolvedCoreOptions,
      isOpenApiServed: boolean,
      isRouteCataloguePrepared: boolean
    ) => boolean
  }
> = {
  'core.openapi': { isPublic: true, isOn: (_options, isOpenApiServed) => isOpenApiServed },
  // Neither feature exists in this package yet, so both are reported off.
  'core.routeCatalogue': { isPublic: false, isOn: (_options, _served, isPrepared) => isPrepared },
  'core.metrics': { isPublic: false, isOn: (options) => options.metrics.enabled },
  'core.health': { isPublic: false, isOn: (options) => options.health.enabled },
  'core.rateLimit': { isPublic: false, isOn: () => false }
}

/**
 * The core's own entries.
 *
 * @param options - The resolved core options.
 * @param isOpenApiServed - Whether the document is mounted now.
 * @returns One frozen entry per name, in the order of the tuple.
 */
export function coreCapabilities(
  options: ResolvedCoreOptions,
  isOpenApiServed: boolean,
  isRouteCataloguePrepared = false
): readonly Required<CapabilityEntry>[] {
  return Object.freeze(
    BYMAX_CORE_CAPABILITIES.map((name) => {
      const { isPublic, isOn } = CORE_ENTRIES[name]
      return Object.freeze({
        name,
        isEnabled: isOn(options, isOpenApiServed, isRouteCataloguePrepared),
        isPublic
      })
    })
  )
}
