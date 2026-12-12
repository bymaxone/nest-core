/**
 * @fileoverview Collecting every capability contribution of the application, once, and refusing two
 * contributors that claim the same thing. One instance serves the public document and the runtime
 * description, so no contributor is called twice.
 * @layer Service
 */
import { Inject, Injectable, Optional } from '@nestjs/common'
import type { OnApplicationBootstrap } from '@nestjs/common'
import { DiscoveryService, Reflector } from '@nestjs/core'

import { bootError } from '../boot-error'
import type { ResolvedCoreOptions } from '../core.options'
import { BYMAX_CORE_OPTIONS } from '../core.tokens'
import { findMarkedProviders } from '../discovery'
import type { MarkedProvider, ProviderScanner } from '../discovery'
import {
  BYMAX_CAPABILITY_CONTRIBUTOR_METADATA,
  BYMAX_CORE_CAPABILITIES
} from './capability.contract'
import { readContribution } from './capability.validation'
import type { CollectedContribution } from './capability.validation'

/** The most contributors an application may have. */
export const MAX_CAPABILITY_CONTRIBUTORS = 200

/** The first segment any number of the application's own contributors may use. */
const SHARED_SEGMENT = 'app'

/** How this package is named where it claims its own segment. */
const CORE_LABEL = 'BymaxCoreModule'

/**
 * Refuse a name or a first segment claimed twice, naming both claimants. The core's own names are
 * claimed first.
 *
 * @throws Error When two claims collide.
 */
function assertDistinct(contributions: readonly CollectedContribution[]): void {
  const names = new Map<string, string>(BYMAX_CORE_CAPABILITIES.map((name) => [name, CORE_LABEL]))
  const segments = new Map<string, string>([['core', CORE_LABEL]])
  for (const [at, { label, capabilities }] of contributions.entries()) {
    // The position tells apart two contributors of one class name.
    const claimant = `${at}:${label}`
    for (const { name } of capabilities) {
      const segment = name.split('.', 1)[0] as string
      const owner = segments.get(segment)
      if (names.has(name)) {
        throw collision('one capability name', names.get(name) as string, label, name)
      }
      if (segment !== SHARED_SEGMENT && owner !== undefined && owner !== claimant) {
        throw collision('one first segment', owner, label, segment)
      }
      names.set(name, claimant)
      segments.set(segment, claimant)
    }
  }
}

/** The refusal of two claims, with the position prefix taken off the earlier one. */
function collision(what: string, earlier: string, later: string, claimed: string): Error {
  return bootError(`[BymaxCoreModule] two capability contributors claim ${what}`, {
    contributors: [earlier.slice(earlier.indexOf(':') + 1), later],
    claimed
  })
}

/**
 * Run every marked contributor, sorted by class name.
 *
 * @throws Error When there are too many, when one breaks the contract or when two collide.
 */
function collect(
  discovery: ProviderScanner,
  reflector: Reflector
): readonly CollectedContribution[] {
  const marked: readonly MarkedProvider[] = findMarkedProviders(
    discovery,
    reflector,
    BYMAX_CAPABILITY_CONTRIBUTOR_METADATA,
    (marker) => marker !== undefined
  )
  if (marked.length > MAX_CAPABILITY_CONTRIBUTORS) {
    throw bootError(
      `[BymaxCoreModule] more than ${MAX_CAPABILITY_CONTRIBUTORS} capability contributors`,
      {}
    )
  }
  const contributions = [...marked]
    .sort((left, right) => left.label.localeCompare(right.label))
    .map(({ instance, label, marker }) => readContribution(instance, marker, label))
  assertDistinct(contributions)
  return Object.freeze(contributions)
}

/** Holds what the contributors said, collected once. */
@Injectable()
export class CapabilityRegistry implements OnApplicationBootstrap {
  private collected: readonly CollectedContribution[] | undefined

  /**
   * @param options - Resolved core options; `capabilities.enabled` gates the scan.
   * @param discovery - Nest's provider-graph reader, present when `DiscoveryModule` is imported.
   * @param reflector - Nest's metadata reader.
   */
  constructor(
    @Inject(BYMAX_CORE_OPTIONS) private readonly options: ResolvedCoreOptions,
    @Optional() @Inject(DiscoveryService) private readonly discovery?: ProviderScanner,
    @Optional() @Inject(Reflector) private readonly reflector?: Reflector
  ) {}

  /** Collect at bootstrap, so a broken contribution fails the boot and not a request. */
  onApplicationBootstrap(): void {
    this.contributions()
  }

  /**
   * Every contribution, collected on the first call and reused. Empty while capabilities are
   * disabled, in which case no contributor runs.
   *
   * @throws Error When the collection fails, or capabilities are enabled without Nest's discovery
   *   services.
   */
  contributions(): readonly CollectedContribution[] {
    if (this.collected !== undefined) return this.collected
    if (!this.options.capabilities.enabled) return []
    if (this.discovery === undefined || this.reflector === undefined) {
      throw new Error(
        "[BymaxCoreModule] capabilities are enabled but Nest's DiscoveryService is not " +
          'available. Register them through BymaxCoreModule, which imports DiscoveryModule.'
      )
    }
    this.collected = collect(this.discovery, this.reflector)
    return this.collected
  }
}
