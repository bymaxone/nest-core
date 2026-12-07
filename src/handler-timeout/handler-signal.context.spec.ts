/**
 * Integration tests for `@HandlerSignal()` outside an HTTP route.
 *
 * Layer: integration.
 * Goal: the decorator answers `undefined` wherever there is no HTTP request, whatever the context's
 * first argument is.
 * Mocks: none. A real application, with the handler built by `ExternalContextCreator`, which is how
 * Nest runs parameter decorators for a GraphQL resolver.
 */
import { Injectable } from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { ExternalContextCreator } from '@nestjs/core/helpers/external-context-creator'
import { Test } from '@nestjs/testing'

import { HandlerSignal } from './handler-timeout.decorators'

@Injectable()
class Resolver {
  query(@HandlerSignal() signal?: AbortSignal): string {
    return typeof signal
  }
}

let app: INestApplication

beforeAll(async () => {
  const compiled = await Test.createTestingModule({ providers: [Resolver] }).compile()
  app = compiled.createNestApplication({ logger: false })
  await app.init()
})

afterAll(async () => {
  await app.close()
})

/** A root resolver's first argument, its parent, is `undefined`. */
it.each([
  ['undefined', undefined],
  ['null', null],
  ['an object', {}],
  ['a string', 'payload']
])('answers undefined in a graphql context whose first argument is %s', async (_label, first) => {
  const instance = app.get(Resolver)
  const handler = app
    .get(ExternalContextCreator, { strict: false })
    .create(
      instance,
      instance.query as (...args: unknown[]) => unknown,
      'query',
      '__routeArguments__',
      { exchangeKeyForValue: () => undefined },
      undefined,
      undefined,
      undefined,
      'graphql'
    )

  await expect(handler(first, {}, {}, {})).resolves.toBe('undefined')
})
