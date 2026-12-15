/**
 * @fileoverview The public capability document: booleans keyed by capability name, and the cache
 * headers that go with it. It has no controller; the application mounts its own route.
 * @layer Service
 */
import { createHash } from 'node:crypto'

import { Inject, Injectable } from '@nestjs/common'
import type { OnApplicationBootstrap } from '@nestjs/common'

import type { ResolvedCoreOptions } from '../core.options'
import {
  BYMAX_CAPABILITY_REGISTRY,
  BYMAX_CORE_OPTIONS,
  BYMAX_OPENAPI_SERVED_STATE,
  BYMAX_RATE_LIMIT_STATE
} from '../core.tokens'
import type { OpenApiServedState } from '../openapi/openapi.served-state'
import { BYMAX_CAPABILITY_CONTRACT_VERSION } from './capability.contract'
import type { CapabilityEntry } from './capability.contract'
import { coreCapabilities } from './core-capabilities'
import type { RateLimitState } from './rate-limit.state'

/** What any client may read. It holds nothing but the contract version and booleans. */
export interface PublicCapabilities {
  /** The revision of the contract. */
  readonly contractVersion: typeof BYMAX_CAPABILITY_CONTRACT_VERSION
  /** The entries contributed with `isPublic: true`. A name that is absent reads as `false`. */
  readonly capabilities: Readonly<Record<string, boolean>>
}

/** The headers to send with the public document. */
export interface PublicCapabilitiesCacheHeaders {
  /** `public, max-age=<capabilities.maxAgeSeconds>`. */
  readonly 'cache-control': string
  /** A strong validator over the serialized document. */
  readonly etag: string
}

/** What this service reads of the collected contributions. */
interface ContributionSource {
  contributions(): readonly { readonly capabilities: readonly Required<CapabilityEntry>[] }[]
}

/** The document and the validator computed from its serialized form. */
interface Published {
  readonly document: PublicCapabilities
  readonly etag: string
  /** Whether the OpenAPI document was mounted when this was built. */
  readonly isOpenApiServed: boolean
}

/**
 * Serves the public capability document. Contributions are fixed at boot; the one value that can
 * change later is whether the OpenAPI document is mounted, and the document is rebuilt when it does.
 */
@Injectable()
export class CapabilitiesService implements OnApplicationBootstrap {
  private published: Published | undefined

  /**
   * @param options - Resolved core options.
   * @param registry - What the contributors said.
   * @param openapi - Whether the OpenAPI document was mounted.
   * @param rateLimit - Whether a rate limiter is counting.
   */
  constructor(
    @Inject(BYMAX_CORE_OPTIONS) private readonly options: ResolvedCoreOptions,
    @Inject(BYMAX_CAPABILITY_REGISTRY) private readonly registry: ContributionSource,
    @Inject(BYMAX_OPENAPI_SERVED_STATE) private readonly openapi: OpenApiServedState,
    @Inject(BYMAX_RATE_LIMIT_STATE) private readonly rateLimit: RateLimitState
  ) {}

  /** Compute the document at bootstrap. */
  onApplicationBootstrap(): void {
    this.publish()
  }

  /**
   * The public document, frozen. With `capabilities.enabled` off it holds no capability.
   *
   * @returns The same object for as long as the document does not change.
   */
  getPublicDocument(): PublicCapabilities {
    return this.publish().document
  }

  /**
   * The cache headers of the public document. The `etag` changes when and only when the document
   * does.
   */
  getPublicCacheHeaders(): PublicCapabilitiesCacheHeaders {
    return Object.freeze({
      'cache-control': `public, max-age=${this.options.capabilities.maxAgeSeconds}`,
      etag: this.publish().etag
    })
  }

  /** Build the document, with its names sorted so equal content serializes equally. */
  private publish(): Published {
    const isOpenApiServed = this.openapi.isServed(this.options)
    if (this.published?.isOpenApiServed === isOpenApiServed) return this.published
    const entries = this.options.capabilities.enabled
      ? [
          ...coreCapabilities(this.options, isOpenApiServed, undefined, this.rateLimit.isEnabled()),
          ...this.registry.contributions().flatMap(({ capabilities }) => capabilities)
        ]
      : []
    // The default sort reads each pair as `name,isEnabled`, and a comma sorts before every character
    // a name may hold, so the pairs come out in the order of their names.
    const capabilities = Object.fromEntries(
      entries
        .filter(({ isPublic }) => isPublic)
        .map(({ name, isEnabled }) => [name, isEnabled] as const)
        .sort()
    )
    const document: PublicCapabilities = Object.freeze({
      contractVersion: BYMAX_CAPABILITY_CONTRACT_VERSION,
      capabilities: Object.freeze(capabilities)
    })
    const digest = createHash('sha256').update(JSON.stringify(document)).digest('base64url')
    this.published = { document, etag: `"${digest}"`, isOpenApiServed }
    return this.published
  }
}
