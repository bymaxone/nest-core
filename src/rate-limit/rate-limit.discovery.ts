/**
 * @fileoverview Reads every controller once at boot: each `@RateLimit` has to name a configured
 * bucket, and no two handlers of a `client-route` bucket may count under one name.
 * @layer Core
 */
import { MetadataScanner } from '@nestjs/core'
import type { DiscoveryService } from '@nestjs/core'

import { bootError } from '../boot-error'
import { escapeUnseen } from '../escape-unseen'
import { RATE_LIMIT_BUCKET_METADATA } from './rate-limit.decorators'
import { routeScope } from './rate-limit.key'
import { isUncounted } from './rate-limit.marks'
import type { LimitsElsewhere } from './rate-limit.marks'
import type { ResolvedRateLimitBucket } from './rate-limit.types'

/** The metadata key Nest's `@Get`, `@Post` and the other method decorators write. */
const ROUTE_METADATA = 'method'

/** The most handlers listed for one bucket. */
const MAX_LISTED_HANDLERS = 500

/** One route handler and where it was found. */
interface Route {
  readonly controller: Function
  readonly handler: Function
  readonly module: string
}

/** Every route handler of every controller. */
function routesOf(discovery: DiscoveryService): Route[] {
  const scanner = new MetadataScanner()
  return discovery.getControllers().flatMap((wrapper) => {
    // A controller is always a class, registered in a module.
    const controller = wrapper.metatype as Function
    const prototype = controller.prototype as Record<string, unknown>
    return scanner
      .getAllMethodNames(prototype)
      .map((name) => prototype[name] as Function)
      .filter((handler) => Reflect.getMetadata(ROUTE_METADATA, handler) !== undefined)
      .map((handler) => ({ controller, handler, module: String(wrapper.host?.name) }))
  })
}

/** The bucket the route names: the handler's, else the class's. */
function namedBucket(controller: Function, handler: Function): unknown {
  return (
    Reflect.getMetadata(RATE_LIMIT_BUCKET_METADATA, handler) ??
    Reflect.getMetadata(RATE_LIMIT_BUCKET_METADATA, controller)
  )
}

/** The bucket a route counts in: the handler's, else the class's, else the default. */
export function bucketFor(
  buckets: readonly ResolvedRateLimitBucket[],
  controller: Function,
  handler: Function
): ResolvedRateLimitBucket | undefined {
  const named = namedBucket(controller, handler)
  return buckets.find((bucket) => (named === undefined ? bucket.isDefault : bucket.name === named))
}

/** Refuse a route whose bucket is not configured. */
function configuredBucket(
  buckets: readonly ResolvedRateLimitBucket[],
  { controller, handler }: Route
): ResolvedRateLimitBucket {
  const bucket = bucketFor(buckets, controller, handler)
  if (bucket !== undefined) return bucket
  const configured = buckets.map(({ name }) => name)
  throw bootError(
    `[BymaxRateLimitModule] @RateLimit on ${named(controller, handler)} names a bucket that is ` +
      `not configured. Configured: ${configured.join(', ')}.`,
    { handlerKey: `${controller.name}.${handler.name}`, configured }
  )
}

/** A handler as a boot message writes it. */
function named(controller: Function, handler: Function): string {
  return escapeUnseen(`${controller.name}.${handler.name}`)
}

/**
 * @param discovery - Nest's discovery service.
 * @param buckets - The configured buckets.
 * @param limitsElsewhere - This application's answer for routes another limiter counts.
 * @throws Error On an unknown bucket, or two handlers of a `client-route` bucket with one scope.
 */
export function checkRoutes(
  discovery: DiscoveryService,
  buckets: readonly ResolvedRateLimitBucket[],
  limitsElsewhere?: LimitsElsewhere
): void {
  const scopes = new Map<string, Route>()
  for (const route of routesOf(discovery)) {
    const bucket = configuredBucket(buckets, route)
    if (
      bucket.scope !== 'client-route' ||
      isUncounted(route.controller, route.handler, limitsElsewhere)
    ) {
      continue
    }
    const scope = `${bucket.name}\0${routeScope(route.controller, route.handler)}`
    const first = scopes.get(scope)
    scopes.set(scope, route)
    if (first === undefined) continue
    // One class listed in two modules is one handler.
    if (first.controller === route.controller && first.handler === route.handler) continue
    throw sharedCount(bucket.name, first, route)
  }
}

/**
 * The counted handlers that name each bucket with `@RateLimit`, on themselves or their class.
 *
 * @param discovery - Nest's discovery service.
 * @param limitsElsewhere - This application's answer for routes another limiter counts.
 * @returns For each named bucket, `<ControllerClass>.<handler>` sorted, at most 500.
 */
export function handlersByBucket(
  discovery: DiscoveryService,
  limitsElsewhere?: LimitsElsewhere
): ReadonlyMap<unknown, readonly string[]> {
  const named = new Map<unknown, Set<string>>()
  for (const { controller, handler } of routesOf(discovery)) {
    const bucket = namedBucket(controller, handler)
    if (bucket === undefined || isUncounted(controller, handler, limitsElsewhere)) continue
    const handlers = named.get(bucket) ?? new Set<string>()
    named.set(bucket, handlers.add(routeScope(controller, handler)))
  }
  return new Map(
    [...named].map(([bucket, handlers]) => [
      bucket,
      Object.freeze([...handlers].sort().slice(0, MAX_LISTED_HANDLERS))
    ])
  )
}

/** The refusal of two handlers that would count as one. */
function sharedCount(bucket: string, first: Route, second: Route): Error {
  const [one, other] = [first, second].map(
    ({ controller, handler, module }) => `${named(controller, handler)} in ${escapeUnseen(module)}`
  )
  return bootError(
    `[BymaxRateLimitModule] ${one} and ${other} would share one count in a client-route bucket. ` +
      'Rename one or use another key.',
    {
      bucket,
      handlerKeys: [first, second].map(
        ({ controller, handler }) => `${controller.name}.${handler.name}`
      ),
      modules: [first.module, second.module]
    }
  )
}
