/**
 * Integration tests for application bindings the exception filter injects.
 *
 * Layer: integration.
 * Goal: a request-scoped binding the filter takes from the application fails the boot: a correlation
 * provider or error sink on both registration paths, a trace context where `forRoot` binds none.
 * Nest refuses such a global filter; these rows hold the package to it on the peer floor too.
 * Mocks: none. Real Nest applications.
 */
import { Global, Inject, Injectable, Module, Scope } from '@nestjs/common'
import type { DynamicModule, INestApplication, Provider } from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import { ExpressAdapter } from '@nestjs/platform-express'
import request from 'supertest'

import { BymaxCoreModule } from '../core.module'
import type { BymaxCoreModuleOptions } from '../core.options'
import { normalizeCoreOptions } from '../core.options'
import {
  BYMAX_CORRELATION_PROVIDER,
  BYMAX_HEALTH_INDICATORS,
  BYMAX_TRACE_CONTEXT,
  BYMAX_UNEXPECTED_ERROR_SINK
} from '../core.tokens'
import { BymaxHealthIndicator } from '../health/health.marker'

type Shape = 'singleton' | 'request' | 'inherited' | 'aliased'

@Injectable({ scope: Scope.REQUEST })
class PerRequest {}

/** A global module binding `token` to a provider of the given shape. */
function bound(token: symbol, shape: Shape): DynamicModule {
  class Bound {
    getCorrelationId(): string {
      return 'abc'
    }
    getTraceContext(): { traceId: string } {
      return { traceId: 'trace-1' }
    }
    record(): void {}
  }
  Injectable({ scope: shape === 'request' || shape === 'aliased' ? Scope.REQUEST : Scope.DEFAULT })(
    Bound
  )
  if (shape === 'inherited') {
    Inject(PerRequest)(Bound, undefined, 0)
  }
  const providers: Provider[] =
    shape === 'aliased'
      ? [Bound, { provide: token, useExisting: Bound }]
      : [PerRequest, { provide: token, useClass: Bound }]
  class Host {}
  Global()(Host)
  Module({})(Host)
  return { module: Host, providers, exports: [token] }
}

let app: INestApplication | undefined

afterEach(async () => {
  await app?.close()
  app = undefined
})

/** Boots an application importing `imports`, rejecting where the boot fails. */
async function boot(
  imports: DynamicModule[],
  providers: Provider[] = []
): Promise<INestApplication> {
  class App {}
  Module({ imports, providers })(App)
  app = await NestFactory.create(App, new ExpressAdapter(), {
    logger: false,
    abortOnError: false
  })
  await app.init()
  return app
}

/** The two registration paths, each given the same options. */
const REGISTRATIONS = [
  { path: 'forRoot', core: (o: BymaxCoreModuleOptions) => BymaxCoreModule.forRoot(o) },
  {
    path: 'forRootAsync',
    core: (o: BymaxCoreModuleOptions) => BymaxCoreModule.forRootAsync({ useFactory: () => o })
  }
]

/** Nest's own refusal of a global filter whose dependencies cannot be built once. */
const REFUSAL = /APP_FILTER provider .* depends on a request-scoped provider/

describe.each(REGISTRATIONS)('bindings the exception filter injects, $path', ({ core }) => {
  /** Request-scoped itself, through a dependency, or through the provider an alias stands for. */
  it.each([
    ['a correlation provider', 'request', BYMAX_CORRELATION_PROVIDER],
    ['a correlation provider', 'inherited', BYMAX_CORRELATION_PROVIDER],
    ['a correlation provider', 'aliased', BYMAX_CORRELATION_PROVIDER],
    ['an error sink', 'request', BYMAX_UNEXPECTED_ERROR_SINK],
    ['an error sink', 'inherited', BYMAX_UNEXPECTED_ERROR_SINK]
  ] as const)('refuses %s that is %s', async (_what, shape, token) => {
    await expect(boot([core({}), bound(token, shape)])).rejects.toThrow(REFUSAL)
  })

  /** A singleton binding is read by the filter, so the envelope carries what it returns. */
  it('serves a singleton correlation provider', async () => {
    const running = await boot([core({}), bound(BYMAX_CORRELATION_PROVIDER, 'singleton')])

    const response = await request(running.getHttpServer()).get('/nowhere')

    expect(response.status).toBe(404)
    expect(response.body).toMatchObject({ code: 'BYMAX_NOT_FOUND', correlationId: 'abc' })
  })

  /** The health refusal reads the container API, which the floor job runs on its own release. */
  it('refuses a request-scoped health indicator binding', async () => {
    const options = { health: { enabled: true } }

    const refused = boot([core(options), bound(BYMAX_HEALTH_INDICATORS, 'aliased')])

    await expect(refused).rejects.toMatchObject({ providers: [String(BYMAX_HEALTH_INDICATORS)] })
  })
})

/** With telemetry off, `forRoot` binds no trace context, so the application's reaches the filter. */
describe('an application trace context on forRoot with telemetry off', () => {
  /** The same rule as the other two bindings. */
  it.each(['request', 'inherited', 'aliased'] as const)('refuses one that is %s', async (shape) => {
    const core = BymaxCoreModule.forRoot({})

    await expect(boot([core, bound(BYMAX_TRACE_CONTEXT, shape)])).rejects.toThrow(REFUSAL)
  })

  /** A singleton binding is the one the filter reads. */
  it('serves a singleton one', async () => {
    const core = BymaxCoreModule.forRoot({ telemetry: { exposeTraceId: true } })
    const running = await boot([core, bound(BYMAX_TRACE_CONTEXT, 'singleton')])

    const response = await request(running.getHttpServer()).get('/nowhere')

    expect(response.status).toBe(404)
    expect(response.body).toMatchObject({ code: 'BYMAX_NOT_FOUND', traceId: 'trace-1' })
  })
})

/** `forRootAsync` always binds its own trace context, which the filter reads over any other. */
it('ignores a request-scoped application trace context on forRootAsync', async () => {
  const options = { telemetry: { exposeTraceId: true } }
  const core = BymaxCoreModule.forRootAsync({ useFactory: () => options })
  const running = await boot([core, bound(BYMAX_TRACE_CONTEXT, 'request')])

  const response = await request(running.getHttpServer()).get('/nowhere')

  expect(response.status).toBe(404)
  expect(response.body).toMatchObject({ code: 'BYMAX_NOT_FOUND' })
  expect(response.body).not.toHaveProperty('traceId')
})

/** The discovery refusal reads the container's instance wrappers. */
it('refuses a marked request-scoped provider', async () => {
  class Marked {}
  BymaxHealthIndicator()(Marked)
  Injectable({ scope: Scope.REQUEST })(Marked)

  const refused = boot([BymaxCoreModule.forRoot({ health: { autoDiscover: true } })], [Marked])

  await expect(refused).rejects.toMatchObject({ provider: 'Marked', scope: 'request' })
})

/** A module built by hand has no container to ask, so the checks have nothing to refuse. */
it('checks nothing without a ModuleRef', () => {
  const module = new BymaxCoreModule(normalizeCoreOptions({ health: { enabled: true } }))

  expect(() => module.onModuleInit()).not.toThrow()
})

/** With the envelope off `forRoot` registers no filter, so its bindings cannot fail the boot. */
it('boots forRoot with a request-scoped correlation provider and no envelope', async () => {
  const core = BymaxCoreModule.forRoot({ envelope: { enabled: false } })

  await expect(boot([core, bound(BYMAX_CORRELATION_PROVIDER, 'request')])).resolves.toBeDefined()
})

/** `forRootAsync` registers the filter's factory before the options exist, so Nest checks it. */
it('refuses that provider on forRootAsync with the envelope disabled', async () => {
  const options = { envelope: { enabled: false } }
  const core = BymaxCoreModule.forRootAsync({ useFactory: () => options })

  await expect(boot([core, bound(BYMAX_CORRELATION_PROVIDER, 'request')])).rejects.toThrow(
    /APP_FILTER provider \(useFactory\) depends on a request-scoped provider/
  )
})
