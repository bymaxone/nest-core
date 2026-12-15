/**
 * @fileoverview What the administration reads of the limiter answer. The file holds types only, so
 * it erases at build time.
 * @layer public-api
 */
import type { RateLimitKeyKind } from './rate-limit.metrics'
import type { RateLimitClientIpSource, RateLimitFailMode, RateLimitScope } from './rate-limit.types'

/** One configured bucket, as `describe()` reports it. */
export interface RateLimitBucketDescription {
  /** The bucket's name. */
  readonly name: string
  /** How many requests one window allows. */
  readonly limit: number
  /** The length of the window. */
  readonly windowSeconds: number
  /** The least time a client past the limit stays refused; 0 for until the window ends. */
  readonly blockSeconds: number
  /** Whether a route without `@RateLimit` counts here. */
  readonly isDefault: boolean
  /** By client, or by client and handler. */
  readonly scope: RateLimitScope
  /** What a key in this bucket is made of, for display. */
  readonly key: 'subject-or-address' | 'address'
  /**
   * The counted handlers that name this bucket with `@RateLimit`, on themselves or their class, as
   * `<ControllerClass>.<handler>`. Sorted, at most 500.
   */
  readonly handlers: readonly string[]
}

/**
 * The limiter as configured. When `isConfigured` is `false` every other member holds an empty
 * value. While `isEnabled` is `false` nothing is counted, so no other member describes live
 * behaviour: `failMode: 'open'` is not a setting in force, `storeKind` is `'none'` and
 * `isIdentityBound` is `false` because neither port is looked up. With `isEnabled` `true`, a
 * missing store fails the boot, and an unbound identity port counts every client by address.
 */
export interface RateLimitDescription {
  /** `false` when `BymaxRateLimitModule` is not wired. */
  readonly isConfigured: boolean
  /** Whether requests are counted. */
  readonly isEnabled: boolean
  /** What a store failure does. */
  readonly failMode: RateLimitFailMode
  /** Where an anonymous client's address comes from. */
  readonly clientIpSource: RateLimitClientIpSource
  /** The kind of the bound store; `'none'` when none is in use. */
  readonly storeKind: 'memory' | 'external' | 'none'
  /** How long one store call may take. */
  readonly storeTimeoutMs: number
  /** Whether an identity port is in use. */
  readonly isIdentityBound: boolean
  /** The configured buckets. */
  readonly buckets: readonly RateLimitBucketDescription[]
  /** The path prefixes never counted. */
  readonly excludedPaths: readonly string[]
  /** The bounds of the most-refused read. */
  readonly topRefused: {
    /** The most clients remembered. */
    readonly capacity: number
    /** How long a client is remembered after its last refusal; not a span `refusals` is counted over. */
    readonly windowSeconds: number
    /** The largest `limit` a read accepts. */
    readonly maxTopRefused: number
    /** `false` when `instanceCount` is above 1: the read covers this instance only. */
    readonly isProcessWide: boolean
  }
  /** Whether the refusal counter is on the metrics registry. */
  readonly isRefusalMetricRegistered: boolean
}

/** One client the limiter refused. */
export interface RateLimitRefusedClient {
  /** The store key digest: a handle for this entry, not a client identifier. */
  readonly entryId: string
  /** The bucket that refused. */
  readonly bucket: string
  /** What the client was counted by. */
  readonly keyKind: RateLimitKeyKind
  /** Masked, as `maskRateLimitClient` writes it. */
  readonly client: string
  /** The subject's tenant; present only when `keyKind` is `'subject'`. */
  readonly tenantId?: string
  /**
   * Refusals since first seen, that is since this entry was made: not a rate and not a count over
   * the last `windowSeconds`. The entry is dropped after `windowSeconds` without a refusal, and the
   * client's next one starts again. An upper estimate when entries were evicted.
   */
  readonly refusals: number
  /** ISO 8601. */
  readonly lastRefusedAt: string
  /** The route template most recently refused. */
  readonly lastRoute: string
}

/** The most-refused clients, most refused first, then latest. */
export interface RateLimitTopRefused {
  /** The selected clients. */
  readonly items: readonly RateLimitRefusedClient[]
  /** How long a client is remembered after its last refusal; not a span `refusals` is counted over. */
  readonly windowSeconds: number
  /** `false` when entries were evicted within the window, or this instance is one of several. */
  readonly isComplete: boolean
}

/** What `listTopRefused` accepts. */
export interface RateLimitTopRefusedQuery {
  /** An integer from 1 to `maxTopRefused`. Default 10. */
  readonly limit?: number | undefined
  /** A configured bucket's name. */
  readonly bucket?: string | undefined
  /**
   * 1 to 200 characters: only the subjects of this tenant. A tenant administrator has to get it
   * from their own session, never from the request.
   */
  readonly tenantId?: string | undefined
}

/** How the administration services reach the limiter across the subpath bundles. */
export interface IRateLimitReport {
  /** The limiter as configured. */
  describe(): RateLimitDescription
  /** The read of a query already validated, its `limit` decided. */
  listTopRefused(query: RateLimitTopRefusedQuery & { readonly limit: number }): RateLimitTopRefused
  /** A refused client this process holds; `undefined` when it does not. */
  hold(entryId: string): RateLimitHeldClient | undefined
}

/** A refused client held at one moment, whatever the record does with it afterwards. */
export interface RateLimitHeldClient {
  /** The client, masked. */
  readonly target: RateLimitEntryTarget
  /**
   * Forget the counter and the block of the client.
   *
   * @returns Whether the store held something.
   * @throws Error When the store fails, times out or answers what is not a boolean.
   */
  unblock(): Promise<boolean>
}

/** What an unblock acts on: a refused client, masked. */
export interface RateLimitEntryTarget {
  readonly bucket: string
  readonly keyKind: 'subject' | 'address' | 'unknown'
  /** Masked. */
  readonly client: string
}

/** What `unblockClient` answers. */
export interface RateLimitUnblockResult {
  /** `false` when the counter and the block were already gone. */
  readonly isCleared: boolean
}
