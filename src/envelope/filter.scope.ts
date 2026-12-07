/**
 * @fileoverview Refuses application bindings that would leave the exception filter unbuilt. Where
 * Nest does not refuse them itself, a request-scoped correlation provider, error sink or trace context
 * turns every error into the platform's own `500` page, or drops the envelope without a word.
 * @layer Envelope
 */
import { Scope } from '@nestjs/common'
import type { Provider } from '@nestjs/common'
import type { ModuleRef } from '@nestjs/core'

import { bootError } from '../boot-error'
import {
  BYMAX_CORRELATION_PROVIDER,
  BYMAX_TRACE_CONTEXT,
  BYMAX_UNEXPECTED_ERROR_SINK
} from '../core.tokens'
import { isRequestScoped } from '../request-scope'

/** A provider that injects what the filter injects from the application, so it shares its scope. */
const BYMAX_FILTER_BINDINGS: unique symbol = Symbol.for('@bymax-one/nest-core:filter-bindings')

const HOST_TOKENS = [BYMAX_CORRELATION_PROVIDER, BYMAX_UNEXPECTED_ERROR_SINK, BYMAX_TRACE_CONTEXT]

/** Builds the stand-in whose scope {@link assertStaticFilterBindings} reads. */
export function buildFilterBindingsProvider(): Provider {
  return {
    provide: BYMAX_FILTER_BINDINGS,
    useFactory: () => undefined,
    inject: HOST_TOKENS.map((token) => ({ token, optional: true }))
  }
}

/**
 * Fail the boot when a binding the exception filter injects is request-scoped.
 *
 * @param moduleRef - The core module's reference.
 * @throws Error Naming the application bindings that made it so.
 */
export function assertStaticFilterBindings(moduleRef: ModuleRef): void {
  if (moduleRef.introspect(BYMAX_FILTER_BINDINGS).scope !== Scope.REQUEST) {
    return
  }
  const providers = HOST_TOKENS.filter((token) => isRequestScoped(moduleRef, token)).map(String)
  throw bootError(
    '[BymaxCoreModule] the exception filter cannot be built once, because a binding it injects ' +
      'is request-scoped or depends on a request-scoped provider. Bind a singleton to ' +
      'BYMAX_CORRELATION_PROVIDER, BYMAX_UNEXPECTED_ERROR_SINK and BYMAX_TRACE_CONTEXT.',
    { providers, scope: 'request' }
  )
}
