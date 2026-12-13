/**
 * @fileoverview The capability contribution contract: what a library or an application implements to
 * say which features it offers, the marker that makes it discoverable, and the names this package
 * contributes itself.
 * @layer Contract
 */
import { SetMetadata } from '@nestjs/common'
import type { CustomDecorator } from '@nestjs/common'

/** The revision of this contract. A contribution declaring another one fails the boot. */
export const BYMAX_CAPABILITY_CONTRACT_VERSION = 1

/** Reflect metadata key carrying the contributor marker: the tuple of names it may contribute. */
export const BYMAX_CAPABILITY_CONTRIBUTOR_METADATA = 'bymax-one:capability-contributor'

/** The names this package contributes. The README says what each means and whether it is public. */
export const BYMAX_CORE_CAPABILITIES = Object.freeze([
  'core.openapi',
  'core.routeCatalogue',
  'core.metrics',
  'core.health',
  'core.rateLimit'
] as const)

/** One feature, on or off. */
export interface CapabilityEntry {
  /**
   * Dotted camelCase segments, `[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)*`, at most 64 characters,
   * such as `realtime` or `auth.apiKeys`. A name is a constant: never build one from configuration,
   * a tenant, a route or any other runtime value.
   */
  readonly name: string
  /** Whether this deployment has the feature switched on. */
  readonly isEnabled: boolean
  /** Whether the public document may carry this entry. Default: `false`. */
  readonly isPublic?: boolean
}

/** What one contributor says about itself. */
export interface CapabilityContribution {
  /** The revision of the contract the contribution is written against. */
  readonly contractVersion: typeof BYMAX_CAPABILITY_CONTRACT_VERSION
  /** The npm package describing itself, such as `@scope/name`. Never published. */
  readonly package: string
  /** That package's own version. Never published. */
  readonly version: string
  /** At most 50 entries. */
  readonly capabilities: readonly CapabilityEntry[]
}

/** A provider that contributes capabilities. Mark it with {@link BymaxCapabilityContributor}. */
export interface ICapabilityContributor {
  /** Called once at bootstrap, after options resolve. Must be synchronous and must not throw. */
  contributeCapabilities(): CapabilityContribution
}

/**
 * Mark a provider class as a capability contributor. It runs only when
 * `capabilities.enabled` is on.
 *
 * @param names - The closed list of names this contributor may use. A contribution naming
 *   anything else fails the boot. A contributor owns the first segment of its names, which no
 *   other contributor may use, except `app`, which belongs to the application's own contributors.
 * @returns The class decorator carrying the marker.
 * @example
 *   const NAMES = Object.freeze(['app.invoicing'] as const)
 *
 *   \@BymaxCapabilityContributor(NAMES)
 *   \@Injectable()
 *   export class AppCapabilities implements ICapabilityContributor {
 *     contributeCapabilities(): CapabilityContribution {
 *       return {
 *         contractVersion: BYMAX_CAPABILITY_CONTRACT_VERSION,
 *         package: 'my-app',
 *         version: '1.0.0',
 *         capabilities: [{ name: 'app.invoicing', isEnabled: true, isPublic: true }]
 *       }
 *     }
 *   }
 */
export function BymaxCapabilityContributor(names: readonly string[]): CustomDecorator<string> {
  return SetMetadata(BYMAX_CAPABILITY_CONTRIBUTOR_METADATA, names)
}
