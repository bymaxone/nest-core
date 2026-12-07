/**
 * Integration tests for providers that are not singletons, on every path that reads one.
 *
 * Layer: integration.
 * Goal: discovery and the health service use one instance built at boot, so a marked or bound
 * provider that has none fails the boot by name instead of being served as an empty object or
 * quietly rebuilding the health service on every request.
 * Mocks: none. Real Nest applications with in-file providers.
 */
import { Global, Inject, Injectable, Module, Scope } from '@nestjs/common'
import type { DynamicModule, INestApplication, Provider, Type } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { BymaxCoreModule } from './core.module'
import type { BymaxCoreModuleOptions } from './core.options'
import { BYMAX_HEALTH_INDICATORS, BYMAX_HEALTH_TRANSITION_SINK } from './core.tokens'
import { BymaxHealthIndicator } from './health/health.marker'
import { BymaxMetricsContributor } from './metrics/metrics.contract'
import { applyBymaxOpenApi } from './openapi/openapi.bootstrap'
import { BYMAX_OPENAPI_CONTRACT_VERSION, BymaxOpenApiContributor } from './openapi/openapi.contract'

type Shape = 'singleton' | 'request' | 'transient' | 'consumed transient' | 'inherited'

@Injectable({ scope: Scope.REQUEST })
class PerRequest {}

/** Gives `target` the scope or the dependency `shape` names, and returns what to register. */
function shaped(shape: Shape, target: Type): Provider[] {
  const scope = {
    singleton: Scope.DEFAULT,
    inherited: Scope.DEFAULT,
    request: Scope.REQUEST,
    transient: Scope.TRANSIENT,
    'consumed transient': Scope.TRANSIENT
  }[shape]
  Injectable({ scope })(target)
  if (shape === 'singleton') {
    return [PerRequest, target]
  }
  if (shape === 'inherited') {
    Inject(PerRequest)(target, undefined, 0)
    return [PerRequest, target]
  }
  if (shape !== 'consumed transient') {
    return [target]
  }
  class Consumer {
    constructor(readonly dependency: unknown) {}
  }
  Injectable()(Consumer)
  Inject(target)(Consumer, undefined, 0)
  return [target, Consumer]
}

/** A marked readiness indicator. */
function indicator(shape: Shape): Provider[] {
  class ScopedIndicator {
    readonly name = 'scoped'
    async check() {
      return { status: 'up' as const }
    }
  }
  BymaxHealthIndicator()(ScopedIndicator)
  return shaped(shape, ScopedIndicator)
}

/** A marked metrics contributor. */
function metricsContributor(shape: Shape): Provider[] {
  class ScopedContributor {
    registerMetrics(): void {}
  }
  BymaxMetricsContributor()(ScopedContributor)
  return shaped(shape, ScopedContributor)
}

/** A marked OpenAPI contributor. */
function openApiContributor(shape: Shape): Provider[] {
  class ScopedDescriber {
    contributeOpenApi() {
      return { contractVersion: BYMAX_OPENAPI_CONTRACT_VERSION }
    }
  }
  BymaxOpenApiContributor()(ScopedDescriber)
  return shaped(shape, ScopedDescriber)
}

/** A global module registering `providers` and exporting `exported`. */
function moduleOf(providers: Provider[], exported: symbol[] = []): DynamicModule {
  class Host {}
  Global()(Host)
  Module({})(Host)
  return { module: Host, providers, exports: exported }
}

let app: INestApplication | undefined

afterEach(async () => {
  await app?.close()
  app = undefined
})

/** Boots the core module beside `host`. */
async function boot(core: DynamicModule, host: DynamicModule): Promise<INestApplication> {
  const compiled = await Test.createTestingModule({ imports: [core, host] }).compile()
  app = compiled.createNestApplication({ logger: false })
  await app.init()
  return app
}

const REFUSAL =
  '[BymaxCoreModule] a marked provider is not a singleton, so no instance of it exists to call. ' +
  'Make it a singleton, with no request-scoped dependency.'
const SCOPED_SERVICE =
  '[BymaxCoreModule] HealthService is request-scoped, because a binding it injects is ' +
  'request-scoped or depends on a request-scoped provider. Bind a singleton to ' +
  'BYMAX_HEALTH_INDICATORS and BYMAX_HEALTH_TRANSITION_SINK.'

const PATHS = [
  {
    path: 'health discovery',
    provider: 'ScopedIndicator',
    run: async (shape: Shape) => {
      const core = BymaxCoreModule.forRoot({ health: { autoDiscover: true } })
      await boot(core, moduleOf(indicator(shape)))
    }
  },
  {
    path: 'metrics contribution',
    provider: 'ScopedContributor',
    run: async (shape: Shape) => {
      const core = BymaxCoreModule.forRoot({ metrics: { enabled: true } })
      await boot(core, moduleOf(metricsContributor(shape)))
    }
  },
  {
    path: 'OpenAPI contribution',
    provider: 'ScopedDescriber',
    run: async (shape: Shape) => {
      const core = BymaxCoreModule.forRoot({ openapi: { enabled: true } })
      await applyBymaxOpenApi(await boot(core, moduleOf(openApiContributor(shape))))
    }
  }
]

describe.each(PATHS)('$path', ({ provider, run }) => {
  /** A singleton is the supported shape, and a request-scoped provider nobody marked is not read. */
  it('accepts a marked singleton', async () => {
    await expect(run('singleton')).resolves.toBeUndefined()
  })

  /** Every other shape leaves the container with no built instance to hand over. */
  it.each([
    ['request', 'request'],
    ['transient', 'transient'],
    ['consumed transient', 'transient'],
    ['inherited', 'request, inherited from a dependency']
  ] as const)('refuses a marked %s provider by name and scope', async (shape, scope) => {
    const refused = run(shape)

    await expect(refused).rejects.toMatchObject({ message: REFUSAL, provider, scope })
  })
})

/** The application's own binding of `token`, to a provider of the given shape. */
function bound(token: symbol, shape: Shape): DynamicModule {
  class Bound {
    readonly name = 'bound'
    async check() {
      return { status: 'up' as const }
    }
    record(): void {}
  }
  const wrap = (value: Bound) => (token === BYMAX_HEALTH_INDICATORS ? [value] : value)
  const binding = { provide: token, useFactory: wrap, inject: [Bound] }
  return moduleOf([...shaped(shape, Bound), binding], [token])
}

const HEALTH: BymaxCoreModuleOptions = { health: { enabled: true } }
const REGISTRATIONS = [
  { path: 'forRoot', core: () => BymaxCoreModule.forRoot(HEALTH) },
  { path: 'forRootAsync', core: () => BymaxCoreModule.forRootAsync({ useFactory: () => HEALTH }) }
]

describe.each(REGISTRATIONS)('explicit bindings the health service injects, $path', ({ core }) => {
  /** A transient binding is built once for the one health service, so it works as a singleton does. */
  it.each(['singleton', 'transient'] as const)('serves a %s indicator', async (shape) => {
    const running = await boot(core(), bound(BYMAX_HEALTH_INDICATORS, shape))

    const response = await request(running.getHttpServer()).get('/health/ready')

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ status: 'ok', checks: [{ name: 'bound', status: 'up' }] })
  })

  /** A request-scoped binding makes the health service itself request-scoped. */
  it.each([
    ['an indicator', 'request', BYMAX_HEALTH_INDICATORS],
    ['an indicator', 'inherited', BYMAX_HEALTH_INDICATORS],
    ['a transition sink', 'request', BYMAX_HEALTH_TRANSITION_SINK]
  ] as const)('refuses a binding of %s that is %s', async (_what, shape, token) => {
    const refused = boot(core(), bound(token, shape))

    const error = { message: SCOPED_SERVICE, providers: [String(token)], scope: 'request' }
    await expect(refused).rejects.toMatchObject(error)
  })
})

/** With readiness off nothing reads the binding, so it cannot fail a boot that never asked for it. */
it('ignores a request-scoped indicator binding while health is disabled', async () => {
  const core = BymaxCoreModule.forRootAsync({ useFactory: () => ({ health: { enabled: false } }) })

  await expect(boot(core, bound(BYMAX_HEALTH_INDICATORS, 'request'))).resolves.toBeDefined()
})
