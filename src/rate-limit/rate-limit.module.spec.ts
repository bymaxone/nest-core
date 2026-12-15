/**
 * Integration tests for `BymaxRateLimitModule`: what a client of a running application sees.
 *
 * Layer: integration.
 * Goal: a request past its bucket's limit is refused with 429 and `Retry-After` on Express and on
 * Fastify, routes left uncounted stay reachable, the sender is the verified subject or the address,
 * a failed store follows `failMode`, and the two counters say what happened.
 * Mocks: store methods that fail or hang, and a logger spy; real Nest applications over supertest.
 */
import {
  Controller,
  Get,
  HttpStatus,
  Injectable,
  Logger,
  Module,
  SetMetadata
} from '@nestjs/common'
import type { INestApplication, ModuleMetadata, Provider, Type } from '@nestjs/common'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { RateLimitState } from '../capabilities/rate-limit.state'
import { BymaxCoreModule } from '../core.module'
import type { BymaxCoreModuleOptions } from '../core.options'
import { BYMAX_METRICS_REGISTRY, BYMAX_RATE_LIMIT_STATE } from '../core.tokens'
import type { MetricsRegistry } from '../metrics/metrics.registry'
import { RateLimit, SkipRateLimit } from './rate-limit.decorators'
import { addressTracker, rateLimitKey } from './rate-limit.key'
import { InMemoryRateLimitStore } from './rate-limit.memory-store'
import { BymaxRateLimitModule } from './rate-limit.module'
import {
  BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA,
  BYMAX_RATE_LIMIT_IDENTITY,
  BYMAX_RATE_LIMIT_STORE
} from './rate-limit.tokens'
import type { BymaxRateLimitModuleOptions } from './rate-limit.types'

const OPTIONS: BymaxRateLimitModuleOptions = {
  enabled: true,
  buckets: [
    { name: 'main', limit: 2, windowSeconds: 60, isDefault: true },
    { name: 'tight', limit: 1, windowSeconds: 30, blockSeconds: 90 },
    { name: 'each', limit: 1, windowSeconds: 60, scope: 'client-route' }
  ]
}

const STORE: Provider = { provide: BYMAX_RATE_LIMIT_STORE, useClass: InMemoryRateLimitStore }

/** Reads the user a test claims to be; `boom` stands for a verification that fails. */
@Injectable()
class HeaderIdentity {
  // Wider than the port allows: a host written in JavaScript can answer `null`.
  async identify(
    given: unknown
  ): Promise<{ tenantId: string; subjectId: string } | null | undefined> {
    const { headers } = given as { headers: Record<string, string | undefined> }
    const user = headers['x-user']
    if (user === 'boom') throw new Error('secret token abc')
    if (user === 'nobody') return null
    if (user === 'junk') return { tenantId: 't', subjectId: '' }
    return user === undefined ? undefined : { tenantId: 't', subjectId: user }
  }
}

const IDENTITY: Provider = { provide: BYMAX_RATE_LIMIT_IDENTITY, useClass: HeaderIdentity }

@Controller('plain')
class PlainController {
  @Get('a')
  a(): string {
    return 'a'
  }

  @Get('b')
  b(): string {
    return 'b'
  }

  @Get('tight')
  @RateLimit('tight')
  tight(): string {
    return 'tight'
  }

  @Get('skipped')
  @SkipRateLimit()
  skipped(): string {
    return 'skipped'
  }

  @Get('external')
  @SetMetadata(BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA, true)
  external(): string {
    return 'external'
  }

  @Get('unmarked')
  @SetMetadata(BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA, false)
  unmarked(): string {
    return 'unmarked'
  }
}

@Controller('each')
@RateLimit('each')
class EachController {
  @Get('a/:id')
  a(): string {
    return 'a'
  }

  @Get('b')
  b(): string {
    return 'b'
  }

  @Get('shared')
  @RateLimit('main')
  shared(): string {
    return 'shared'
  }
}

@Controller('free')
@SkipRateLimit()
class FreeController {
  @Get()
  get(): string {
    return 'free'
  }
}

const CONTROLLERS = [PlainController, EachController, FreeController]

@Controller('bare')
class BareController {
  @Get()
  get(): string {
    return 'bare'
  }
}

const apps: INestApplication[] = []

interface Setup {
  readonly options?: BymaxRateLimitModuleOptions
  readonly providers?: Provider[]
  readonly controllers?: Type[]
  readonly core?: BymaxCoreModuleOptions | false
  readonly imports?: NonNullable<ModuleMetadata['imports']>
  readonly adapter?: 'express' | 'fastify'
  readonly configure?: (app: INestApplication) => void
}

/** A started application with the limiter and, unless refused, the core module. */
async function boot(setup: Setup = {}): Promise<INestApplication> {
  const core = setup.core ?? {}
  const testing = await Test.createTestingModule({
    imports: [
      ...(core === false ? [] : [BymaxCoreModule.forRoot(core)]),
      BymaxRateLimitModule.forRoot(setup.options ?? OPTIONS),
      ...(setup.imports ?? [])
    ],
    controllers: setup.controllers ?? CONTROLLERS,
    providers: setup.providers ?? [STORE]
  }).compile()
  const app =
    setup.adapter === 'fastify'
      ? testing.createNestApplication(new FastifyAdapter(), { logger: false })
      : testing.createNestApplication({ logger: false })
  setup.configure?.(app)
  await app.init()
  if (setup.adapter === 'fastify') await app.getHttpAdapter().getInstance().ready()
  apps.push(app)
  return app
}

/** The status of one GET. */
async function status(
  app: INestApplication,
  path: string,
  headers: Record<string, string> = {}
): Promise<number> {
  return (await request(app.getHttpServer()).get(path).set(headers)).status
}

let warn: jest.SpyInstance

beforeEach(() => {
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
  jest.restoreAllMocks()
})

describe.each(['express', 'fastify'] as const)('the limit on %s', (adapter) => {
  it('allows the limit, then refuses with the envelope code and Retry-After', async () => {
    const app = await boot({ adapter })
    const server = app.getHttpServer()

    const first = await request(server).get('/plain/a')
    expect(first.status).toBe(200)
    expect(first.headers['retry-after']).toBeUndefined()
    expect(await status(app, '/plain/b')).toBe(200)

    const refused = await request(server).get('/plain/a')
    expect(refused.status).toBe(HttpStatus.TOO_MANY_REQUESTS)
    expect(refused.body).toMatchObject({
      code: 'BYMAX_TOO_MANY_REQUESTS',
      message: 'Too many requests'
    })
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(55)
    expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(60)
    expect(JSON.stringify(refused.body)).not.toMatch(/main|limit":|[0-9a-f]{64}/)
  })

  it('counts refusals by bucket, route and kind of key', async () => {
    const app = await boot({
      adapter,
      core: { metrics: { enabled: true, collectDefaultMetrics: false } },
      providers: [STORE, IDENTITY]
    })
    for (const headers of [{}, { 'x-user': 'ann' }]) {
      await status(app, '/each/a/1', headers)
      await status(app, '/each/a/2', headers)
    }

    const registry = app.get<MetricsRegistry>(BYMAX_METRICS_REGISTRY, { strict: false })
    const text = await registry.metrics()

    for (const kind of ['address', 'subject']) {
      expect(text).toMatch(
        new RegExp(
          `bymax_core_rate_limit_refusals_total\\{bucket="each",route="/each/a/:id",key_kind="${kind}"\\} 1`
        )
      )
    }
  })
})

describe('what is counted', () => {
  it('counts a client bucket under one key for every route, and a client-route one per handler', async () => {
    const keys: string[] = []
    class Recording extends InMemoryRateLimitStore {
      override hit(...args: Parameters<InMemoryRateLimitStore['hit']>) {
        keys.push(args[0])
        return super.hit(...args)
      }
    }
    const app = await boot({
      providers: [{ provide: BYMAX_RATE_LIMIT_STORE, useClass: Recording }]
    })

    await status(app, '/plain/a')
    await status(app, '/each/b')

    const sender = addressTracker('127.0.0.1')
    expect(keys).toStrictEqual([
      rateLimitKey('main', '*', sender),
      rateLimitKey('each', 'EachController.b', sender)
    ])
  })

  it('refuses the second request of a handler bucket with its block delay and leaves another bucket alone', async () => {
    const app = await boot()

    expect(await status(app, '/plain/tight')).toBe(200)
    const refused = await request(app.getHttpServer()).get('/plain/tight')

    expect(refused.status).toBe(429)
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(85)
    expect(await status(app, '/plain/a')).toBe(200)
  })

  it('counts each handler apart in a client-route bucket, and the handler name over the class', async () => {
    const app = await boot()

    expect(await status(app, '/each/a/1')).toBe(200)
    expect(await status(app, '/each/b')).toBe(200)
    expect(await status(app, '/each/a/2')).toBe(429)
    expect(await status(app, '/each/shared')).toBe(200)
    expect(await status(app, '/plain/a')).toBe(200)
    expect(await status(app, '/plain/a')).toBe(429)
  })

  it('leaves skipped and externally limited routes alone, and counts a marker that is not true', async () => {
    const app = await boot()

    for (const path of ['/plain/skipped', '/plain/external', '/free']) {
      for (let at = 0; at < 4; at += 1) expect(await status(app, path)).toBe(200)
    }
    expect(await status(app, '/plain/unmarked')).toBe(200)
    expect(await status(app, '/plain/unmarked')).toBe(200)
    expect(await status(app, '/plain/unmarked')).toBe(429)
  })

  it('leaves an excluded prefix alone, on whole segments', async () => {
    const app = await boot({ options: { ...OPTIONS, excludePaths: ['/each/'] } })

    for (let at = 0; at < 4; at += 1) expect(await status(app, `/each/b?at=${at}`)).toBe(200)
    expect(await status(app, '/plain/tight')).toBe(200)
    expect(await status(app, '/plain/tight')).toBe(429)
  })

  it('never counts the health and metrics routes of this package', async () => {
    const app = await boot({
      options: { ...OPTIONS, buckets: OPTIONS.buckets!.map((bucket) => ({ ...bucket, limit: 1 })) },
      core: { health: { enabled: true }, metrics: { enabled: true, collectDefaultMetrics: false } }
    })

    for (let at = 0; at < 3; at += 1) {
      expect(await status(app, '/health/live')).toBe(200)
      expect(await status(app, '/metrics')).toBe(200)
    }
  })

  it('counts nothing and needs no store while disabled', async () => {
    const app = await boot({ options: { enabled: false }, providers: [] })

    for (let at = 0; at < 4; at += 1) expect(await status(app, '/plain/tight')).toBe(200)
    expect(app.get<RateLimitState>(BYMAX_RATE_LIMIT_STATE, { strict: false }).isEnabled()).toBe(
      false
    )
  })

  it('reports itself to the core module while enabled, and runs without the core module', async () => {
    const counted = await boot()
    expect(counted.get<RateLimitState>(BYMAX_RATE_LIMIT_STATE, { strict: false }).isEnabled()).toBe(
      true
    )

    const alone = await boot({ core: false })
    expect(await status(alone, '/plain/tight')).toBe(200)
    expect(await status(alone, '/plain/tight')).toBe(429)
  })

  it('takes its options from an async factory', async () => {
    const testing = await Test.createTestingModule({
      imports: [
        BymaxRateLimitModule.forRootAsync({
          inject: ['LIMIT'],
          imports: [LimitModule],
          useFactory: (limit: number) => ({
            enabled: true,
            buckets: [{ name: 'main', limit, windowSeconds: 60, isDefault: true }]
          })
        })
      ],
      controllers: [BareController],
      providers: [STORE]
    }).compile()
    const app = testing.createNestApplication({ logger: false })
    await app.init()
    apps.push(app)

    expect(await status(app, '/bare')).toBe(200)
    expect(await status(app, '/bare')).toBe(429)
  })

  it('registers a factory with no dependencies', async () => {
    const testing = await Test.createTestingModule({
      imports: [BymaxRateLimitModule.forRootAsync({ useFactory: () => ({ enabled: false }) })]
    }).compile()

    await expect(testing.init()).resolves.toBeDefined()
    await testing.close()
  })
})

@Module({ providers: [{ provide: 'LIMIT', useValue: 1 }], exports: ['LIMIT'] })
class LimitModule {}

describe('who is counted', () => {
  it('counts a verified subject apart from others and from its address', async () => {
    const app = await boot({ providers: [STORE, IDENTITY] })

    expect(await status(app, '/plain/tight', { 'x-user': 'ann' })).toBe(200)
    expect(await status(app, '/plain/tight', { 'x-user': 'bob' })).toBe(200)
    expect(await status(app, '/plain/tight')).toBe(200)
    expect(await status(app, '/plain/tight', { 'x-user': 'ann' })).toBe(429)
    expect(await status(app, '/plain/tight', { 'x-user': 'nobody' })).toBe(429)
    expect(warn).not.toHaveBeenCalled()
  })

  it('says that an identity answered something it cannot count by', async () => {
    const app = await boot({ providers: [STORE, IDENTITY] })

    await status(app, '/plain/tight', { 'x-user': 'junk' })

    expect(warn.mock.calls).toStrictEqual([
      [
        {
          event: 'CORE_RATE_LIMIT_IDENTITY_FAILED',
          message: 'The rate limit identity failed; the request is counted by address'
        }
      ]
    ])
    expect(warn.mock.contexts[0]).toMatchObject({ context: 'BymaxRateLimit' })
  })

  it('counts by address when the identity fails, warning once and saying nothing of the failure', async () => {
    const app = await boot({ providers: [STORE, IDENTITY] })

    expect(await status(app, '/plain/tight', { 'x-user': 'boom' })).toBe(200)
    expect(await status(app, '/plain/tight', { 'x-user': 'junk' })).toBe(429)
    expect(await status(app, '/plain/tight')).toBe(429)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warn.mock.calls)).toContain('CORE_RATE_LIMIT_IDENTITY_FAILED')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('abc')
  })

  it('ignores X-Forwarded-For unless the address comes from a trusted proxy', async () => {
    const trust = (app: INestApplication): void => {
      app.getHttpAdapter().getInstance().set('trust proxy', true)
    }
    const peer = await boot({ configure: trust })
    expect(await status(peer, '/plain/tight', { 'x-forwarded-for': '203.0.113.1' })).toBe(200)
    expect(await status(peer, '/plain/tight', { 'x-forwarded-for': '203.0.113.2' })).toBe(429)

    const proxied = await boot({
      configure: trust,
      options: { ...OPTIONS, clientIpSource: 'trusted-proxy' }
    })
    expect(await status(proxied, '/plain/tight', { 'x-forwarded-for': '203.0.113.1' })).toBe(200)
    expect(await status(proxied, '/plain/tight', { 'x-forwarded-for': '203.0.113.2' })).toBe(200)
    expect(await status(proxied, '/plain/tight', { 'x-forwarded-for': '203.0.113.1' })).toBe(429)
  })
})

describe('a store that fails', () => {
  const failures: readonly (readonly [string, () => Promise<never>])[] = [
    ['rejects', () => Promise.reject(new Error('down'))],
    ['never answers', () => new Promise<never>(() => undefined)],
    ['answers something else', () => Promise.resolve({ hits: 'x' } as never)]
  ]

  /** A provider whose `hit` does `hit`. */
  function broken(hit: () => Promise<never>): Provider {
    return {
      provide: BYMAX_RATE_LIMIT_STORE,
      useValue: { kind: 'external', hit, clear: async () => false }
    }
  }

  it.each(failures)('lets the request through when it %s', async (_how, hit) => {
    const app = await boot({
      options: { ...OPTIONS, storeTimeoutMs: 20 },
      providers: [broken(hit)],
      core: { metrics: { enabled: true, collectDefaultMetrics: false } }
    })

    expect(await status(app, '/plain/tight')).toBe(200)
    expect(await status(app, '/plain/tight')).toBe(200)

    const registry = app.get<MetricsRegistry>(BYMAX_METRICS_REGISTRY, { strict: false })
    expect(await registry.metrics()).toContain(
      'bymax_core_rate_limit_store_errors_total{fail_mode="open"} 2'
    )
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('answers 503 when failMode is closed, and warns again after half a minute', async () => {
    const clock = jest.spyOn(performance, 'now').mockReturnValue(1_000)
    const app = await boot({
      options: { ...OPTIONS, failMode: 'closed' },
      providers: [broken(() => Promise.reject(new Error('down')))]
    })

    const refused = await request(app.getHttpServer()).get('/plain/a')
    expect(refused.status).toBe(503)
    expect(refused.body).toMatchObject({
      code: 'BYMAX_RATE_LIMIT_STORE_UNAVAILABLE',
      message: 'Rate limit store is unavailable'
    })
    clock.mockReturnValue(30_999)
    await status(app, '/plain/a')
    expect(warn).toHaveBeenCalledTimes(1)
    clock.mockReturnValue(31_000)
    await status(app, '/plain/a')
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls[1]).toStrictEqual([
      {
        event: 'CORE_RATE_LIMIT_STORE_FAILED',
        message: 'The rate limit store failed',
        failMode: 'closed'
      }
    ])
  })
})
