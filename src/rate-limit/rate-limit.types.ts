/**
 * @fileoverview The public types of the rate limiter: its options, the store port and the identity
 * port. The file holds types only, so it erases at build time.
 * @layer public-api
 */
import type { InjectionToken, ModuleMetadata, OptionalFactoryDependency } from '@nestjs/common'

/** What a bucket counts by: the client, or the client on one route handler. */
export type RateLimitScope = 'client' | 'client-route'

/** What a store failure does: let the request through, or answer 503. */
export type RateLimitFailMode = 'open' | 'closed'

/**
 * Where an anonymous client's address comes from: the socket's remote address, or the address the
 * HTTP adapter resolved from the proxy headers it was told to trust.
 */
export type RateLimitClientIpSource = 'peer' | 'trusted-proxy'

/** One named limit. */
export interface RateLimitBucketOptions {
  /** `[a-z][a-z0-9_]{0,31}`, unique among the buckets. */
  readonly name: string
  /** How many requests one window allows, 1 to 1000000. */
  readonly limit: number
  /** The length of the fixed window in seconds, 1 to 86400. */
  readonly windowSeconds: number
  /**
   * The least time a client that passed the limit stays refused, 0 to 86400 seconds; the refusal
   * never ends before the window does. Default 0: it is refused until the window ends.
   */
  readonly blockSeconds?: number
  /** Default `'client'`. */
  readonly scope?: RateLimitScope
  /** Exactly one bucket is the default: the one a route without `@RateLimit` counts in. */
  readonly isDefault?: boolean
}

/** How much of the most-refused clients is remembered. */
export interface RateLimitTopRefusedOptions {
  /** The most clients remembered, 10 to 5000. Default 500. */
  readonly capacity?: number
  /** How long a client is remembered after its last refusal, 60 to 86400 seconds. Default 3600. */
  readonly windowSeconds?: number
}

/** What a host passes to `BymaxRateLimitModule.forRoot`. */
export interface BymaxRateLimitModuleOptions {
  /** Default `false`: the guard lets every request through without reading it. */
  readonly enabled?: boolean
  /** 1 to 20 buckets; required when `enabled`. */
  readonly buckets?: readonly RateLimitBucketOptions[]
  /** Default `'open'`. */
  readonly failMode?: RateLimitFailMode
  /** How long one store call may take, 1 to 10000 milliseconds. Default 250. */
  readonly storeTimeoutMs?: number
  /** Default `'peer'`. */
  readonly clientIpSource?: RateLimitClientIpSource
  /**
   * At most 50 path prefixes, each starting with `/`, never counted. A prefix matches the path the
   * request arrived on, on whole segments and case-sensitively.
   */
  readonly excludePaths?: readonly string[]
  /** The bounds of the most-refused read that `RateLimitAdminService` answers. */
  readonly topRefused?: RateLimitTopRefusedOptions
  /**
   * How many instances of the application run, a positive integer. Default 1. Above 1 the
   * most-refused read reports itself as partial; nothing else changes.
   */
  readonly instanceCount?: number
}

/** Async wiring for `BymaxRateLimitModule.forRootAsync`. */
export interface BymaxRateLimitModuleAsyncOptions {
  /** Modules exporting whatever the factory injects. */
  readonly imports?: ModuleMetadata['imports']
  /** Providers injected into the factory. */
  readonly inject?: (InjectionToken | OptionalFactoryDependency)[]
  /** Builds the options. */
  readonly useFactory: (
    ...args: never[]
  ) => BymaxRateLimitModuleOptions | Promise<BymaxRateLimitModuleOptions>
}

/** One bucket with its defaults applied. */
export type ResolvedRateLimitBucket = Required<RateLimitBucketOptions>

/** The validated options the limiter reads. */
export interface ResolvedRateLimitOptions {
  /** Whether requests are counted. */
  readonly enabled: boolean
  /** The buckets; empty only when `enabled` is `false`. */
  readonly buckets: readonly ResolvedRateLimitBucket[]
  /** What a store failure does. */
  readonly failMode: RateLimitFailMode
  /** How long one store call may take. */
  readonly storeTimeoutMs: number
  /** Where an anonymous client's address comes from. */
  readonly clientIpSource: RateLimitClientIpSource
  /** The excluded prefixes, without a trailing slash. */
  readonly excludePaths: readonly string[]
  /** The bounds of the most-refused read. */
  readonly topRefused: Required<RateLimitTopRefusedOptions>
  /** How many instances of the application run. */
  readonly instanceCount: number
}

/** What a store says about one counted request. */
export interface RateLimitHit {
  /** The requests counted in the current window. */
  readonly hits: number
  /** Milliseconds until the window ends; 0 when it already has. */
  readonly resetMs: number
  /** Whether this request is refused. */
  readonly isBlocked: boolean
  /** Milliseconds until a block ends; 0 when no block is running. */
  readonly blockResetMs: number
}

/**
 * The counter a rate limiter keeps. A fixed window that starts at the first counted request.
 * While a block runs, `hit` neither counts nor extends it. A request past `limit` is refused:
 * with `blockMs` above 0 a block starts, otherwise it is refused until the window ends. A block
 * lasts `blockMs`, or until the window ends if that is later.
 */
export interface IRateLimitStore {
  /** `'memory'` for the bundled store; `'external'` for any shared store. */
  readonly kind: 'memory' | 'external'
  /**
   * Count one request, as one atomic step.
   *
   * @param key - A lowercase hexadecimal digest.
   * @param windowMs - The length of the window.
   * @param limit - How many requests a window allows.
   * @param blockMs - The least time a client past the limit stays refused; 0 for no block.
   */
  hit(key: string, windowMs: number, limit: number, blockMs: number): Promise<RateLimitHit>
  /**
   * Forget a key.
   *
   * @returns Whether something was removed.
   */
  clear(key: string): Promise<boolean>
}

/** Who a request belongs to, once its credential was verified. */
export interface RateLimitSubject {
  /** The tenant; an empty string where the application has none. */
  readonly tenantId: string
  /** The user or client id; never empty. */
  readonly subjectId: string
}

/** Tells the guard which routes of one application another library limits. */
export interface IRateLimitExternalLimiter {
  /**
   * @param controller - The controller class.
   * @param handler - The route handler function.
   * @returns `true` when another limiter counts this route in this application. Anything else, or
   *   a throw, leaves the route counted here: counting twice is safe, counting nowhere is not.
   */
  limitsElsewhere(controller: Function, handler: Function): boolean
}

/** Names the subject of a request, so a signed-in client is counted by identity, not address. */
export interface IRateLimitIdentity {
  /**
   * @param request - The framework's request object. An implementation verifies the credential it
   *   reads: a subject taken from an unverified one lets a client choose whose limit it spends.
   * @returns The subject, or `undefined` for an anonymous request.
   */
  identify(request: unknown): Promise<RateLimitSubject | undefined>
}
