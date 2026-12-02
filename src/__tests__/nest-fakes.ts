/**
 * @fileoverview Typed stand-ins for the Nest host objects the specs hand to production code:
 * each is built from the members the code under test reads and widened with one assertion
 * from a `Pick` or `Partial` of the real type, so no spec needs to launder a shape through
 * `unknown`.
 * @layer test support
 */
import type { ArgumentsHost } from '@nestjs/common'
import type { HttpServer } from '@nestjs/common'
import type { HttpAdapterHost } from '@nestjs/core'

/** An `HttpAdapterHost` whose adapter carries only the members the code under test calls. */
export function fakeHttpAdapterHost(httpAdapter: Partial<HttpServer>): HttpAdapterHost {
  const host: { httpAdapter: Partial<HttpServer> } = { httpAdapter }
  return host as HttpAdapterHost
}

/** An HTTP `ArgumentsHost` of the given context type exposing one request and response. */
export function fakeHttpArgumentsHost(
  request: unknown,
  response: unknown = {},
  contextType = 'http'
): ArgumentsHost {
  const host: Pick<ArgumentsHost, 'getType' | 'switchToHttp'> = {
    getType: <TContext extends string>(): TContext => contextType as TContext,
    switchToHttp: () => ({
      getRequest: <T>(): T => request as T,
      getResponse: <T>(): T => response as T,
      getNext: <T>(): T => undefined as T
    })
  }
  return host as ArgumentsHost
}

/** A test double for `T` built from the members the code under test reads. */
export function fakeOf<T extends object>(members: Partial<T>): T {
  return members as T
}
