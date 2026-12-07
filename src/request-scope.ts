/**
 * @fileoverview Asks the container whether what is bound to a token can be built once.
 * @layer Core
 */
import { Scope } from '@nestjs/common'
import type { ModuleRef } from '@nestjs/core'

/** Whether the provider bound to `token` is request-scoped; `false` when nothing binds it. */
export function isRequestScoped(moduleRef: ModuleRef, token: symbol): boolean {
  try {
    return moduleRef.introspect(token).scope === Scope.REQUEST
  } catch {
    return false
  }
}
