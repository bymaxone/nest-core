/**
 * @fileoverview Finds what the application bound to the two ports, anywhere in it, and refuses a
 * binding the limiter cannot use.
 * @layer Core
 */
import type { ModuleRef } from '@nestjs/core'

import { bootError } from '../boot-error'
import {
  BYMAX_RATE_LIMIT_EXTERNAL_LIMITER,
  BYMAX_RATE_LIMIT_IDENTITY,
  BYMAX_RATE_LIMIT_STORE
} from './rate-limit.tokens'
import type {
  IRateLimitExternalLimiter,
  IRateLimitIdentity,
  IRateLimitStore
} from './rate-limit.types'

/** The one instance bound to `token`, or `undefined` when nothing binds it. */
function boundOnce(moduleRef: ModuleRef, token: symbol): unknown {
  try {
    moduleRef.introspect(token)
  } catch {
    return undefined
  }
  let found: unknown[]
  try {
    found = moduleRef.get(token, { strict: false, each: true }) as unknown[]
  } catch (cause) {
    throw bootError(
      '[BymaxRateLimitModule] a port is bound to a provider that is not a singleton. Make it ' +
        'one, with no request-scoped dependency.',
      { token: String(token) },
      { cause }
    )
  }
  const distinct = [...new Set(found)]
  if (distinct.length > 1) {
    throw bootError('[BymaxRateLimitModule] a port is bound to more than one provider', {
      token: String(token)
    })
  }
  return distinct[0] ?? undefined
}

/** Whether `value` has every one of `methods`. */
function hasMethods(value: unknown, methods: readonly string[]): boolean {
  if (typeof value !== 'object' || value === null) return false
  return methods.every((name) => typeof Reflect.get(value, name) === 'function')
}

/**
 * @returns The bound store.
 * @throws Error When nothing binds a usable store: each instance counting on its own would read as
 *   a shared limit, so there is no default.
 */
export function boundStore(moduleRef: ModuleRef): IRateLimitStore {
  const store = boundOnce(moduleRef, BYMAX_RATE_LIMIT_STORE)
  if (store === undefined) {
    throw bootError(
      '[BymaxRateLimitModule] enabled is true and nothing binds BYMAX_RATE_LIMIT_STORE. Bind a ' +
        'shared store with useExisting, or InMemoryRateLimitStore with useClass for one instance.',
      { token: String(BYMAX_RATE_LIMIT_STORE) }
    )
  }
  const kind = hasMethods(store, ['hit', 'clear'])
    ? Reflect.get(store as object, 'kind')
    : undefined
  if (kind !== 'memory' && kind !== 'external') {
    throw bootError(
      '[BymaxRateLimitModule] what BYMAX_RATE_LIMIT_STORE binds is not an IRateLimitStore: it ' +
        "needs hit, clear and a kind of 'memory' or 'external'",
      { token: String(BYMAX_RATE_LIMIT_STORE) }
    )
  }
  return store as IRateLimitStore
}

/**
 * @returns The bound identity, or `undefined`: clients are then counted by address.
 * @throws Error When something is bound that cannot identify.
 */
export function boundIdentity(moduleRef: ModuleRef): IRateLimitIdentity | undefined {
  const identity = boundOnce(moduleRef, BYMAX_RATE_LIMIT_IDENTITY)
  if (identity !== undefined && !hasMethods(identity, ['identify'])) {
    throw bootError(
      '[BymaxRateLimitModule] what BYMAX_RATE_LIMIT_IDENTITY binds is not an IRateLimitIdentity: ' +
        'it needs identify',
      { token: String(BYMAX_RATE_LIMIT_IDENTITY) }
    )
  }
  return identity as IRateLimitIdentity | undefined
}

/**
 * @returns The bound external limiter, or `undefined`: only the metadata then marks a route.
 * @throws Error When something is bound that cannot answer.
 */
export function boundExternalLimiter(moduleRef: ModuleRef): IRateLimitExternalLimiter | undefined {
  const limiter = boundOnce(moduleRef, BYMAX_RATE_LIMIT_EXTERNAL_LIMITER)
  if (limiter !== undefined && !hasMethods(limiter, ['limitsElsewhere'])) {
    throw bootError(
      '[BymaxRateLimitModule] what BYMAX_RATE_LIMIT_EXTERNAL_LIMITER binds is not an ' +
        'IRateLimitExternalLimiter: it needs limitsElsewhere',
      { token: String(BYMAX_RATE_LIMIT_EXTERNAL_LIMITER) }
    )
  }
  return limiter as IRateLimitExternalLimiter | undefined
}
