/**
 * @fileoverview Refuses a `HealthService` that Nest built per request. Readiness caching, the drain
 * flag and transition tracking live on one instance, and a request-scoped binding injected into the
 * service takes that instance away.
 * @layer Health
 */
import { Scope } from '@nestjs/common'
import type { ModuleRef } from '@nestjs/core'

import { bootError } from '../boot-error'
import { BYMAX_HEALTH_INDICATORS, BYMAX_HEALTH_TRANSITION_SINK } from '../core.tokens'
import { HealthService } from './health.service'

/** Whether the provider bound to `token` is request-scoped; `false` when nothing binds it. */
function isRequestScoped(moduleRef: ModuleRef, token: symbol): boolean {
  try {
    return moduleRef.introspect(token).scope === Scope.REQUEST
  } catch {
    return false
  }
}

/**
 * Fail the boot when `HealthService` is request-scoped.
 *
 * @param moduleRef - The core module's reference.
 * @throws Error Naming the application bindings that made it so.
 */
export function assertStaticHealthService(moduleRef: ModuleRef): void {
  if (moduleRef.introspect(HealthService).scope !== Scope.REQUEST) {
    return
  }
  const providers = [BYMAX_HEALTH_INDICATORS, BYMAX_HEALTH_TRANSITION_SINK]
    .filter((token) => isRequestScoped(moduleRef, token))
    .map(String)
  throw bootError(
    '[BymaxCoreModule] HealthService is request-scoped, because a binding it injects is ' +
      'request-scoped or depends on a request-scoped provider. Bind a singleton to ' +
      'BYMAX_HEALTH_INDICATORS and BYMAX_HEALTH_TRANSITION_SINK.',
    { providers, scope: 'request' }
  )
}
