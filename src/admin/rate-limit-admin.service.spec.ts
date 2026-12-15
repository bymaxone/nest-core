/**
 * Integration tests for `RateLimitAdminService`: what an administrator reads of a running limiter.
 *
 * Layer: integration.
 * Goal: the description matches what is configured in the enabled, disabled and not-wired states,
 * the most-refused read shows who was refused, masked, filtered and bounded, and a malformed query
 * is refused.
 * Mocks: an identity that reads a header; real Nest applications over supertest.
 */
import { Controller, Get, HttpException, Injectable, Logger } from '@nestjs/common'
import type { INestApplication, ModuleMetadata, Provider, Type } from '@nestjs/common'
import { FastifyAdapter } from '@nestjs/platform-fastify'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { BymaxCoreModule } from '../core.module'
import type { BymaxCoreModuleOptions } from '../core.options'
import { RateLimit, SkipRateLimit } from '../rate-limit/rate-limit.decorators'
import { InMemoryRateLimitStore } from '../rate-limit/rate-limit.memory-store'
import { BymaxRateLimitModule } from '../rate-limit/rate-limit.module'
import { RefusalSketch } from '../rate-limit/rate-limit.sketch'
import type { RateLimitTopRefusedQuery } from '../rate-limit/rate-limit.report.types'
import { BYMAX_RATE_LIMIT_IDENTITY, BYMAX_RATE_LIMIT_STORE } from '../rate-limit/rate-limit.tokens'
import type { BymaxRateLimitModuleOptions } from '../rate-limit/rate-limit.types'
import { BymaxCoreAdminModule } from './admin.module'
import { RateLimitAdminService } from './rate-limit-admin.service'

const OPTIONS: BymaxRateLimitModuleOptions = {
  enabled: true,
  buckets: [
    { name: 'main', limit: 1, windowSeconds: 60, isDefault: true },
    { name: 'tight', limit: 1, windowSeconds: 30, blockSeconds: 90, scope: 'client-route' }
  ],
  excludePaths: ['/docs/']
}

/** Reads the tenant and the user a test claims to be. */
@Injectable()
class HeaderIdentity {
  async identify(given: unknown): Promise<{ tenantId: string; subjectId: string } | undefined> {
    const { headers } = given as { headers: Record<string, string | undefined> }
    const user = headers['x-user']
    return user === undefined ? undefined : { tenantId: headers['x-tenant'] ?? '', subjectId: user }
  }
}

const STORE: Provider = { provide: BYMAX_RATE_LIMIT_STORE, useClass: InMemoryRateLimitStore }
const IDENTITY: Provider = { provide: BYMAX_RATE_LIMIT_IDENTITY, useClass: HeaderIdentity }

@Controller('plain')
class PlainController {
  @Get('a/:id')
  a(): string {
    return 'a'
  }

  @Get('z')
  @RateLimit('tight')
  z(): string {
    return 'z'
  }

  @Get('b')
  @RateLimit('tight')
  b(): string {
    return 'b'
  }

  @Get('skipped')
  @RateLimit('tight')
  @SkipRateLimit()
  skipped(): string {
    return 'skipped'
  }
}

@Controller('grouped')
@RateLimit('main')
class GroupedController {
  @Get()
  get(): string {
    return 'grouped'
  }
}

const apps: INestApplication[] = []

interface Setup {
  readonly limiter?: BymaxRateLimitModuleOptions | false
  readonly providers?: Provider[]
  readonly controllers?: Type[]
  readonly core?: BymaxCoreModuleOptions
  readonly adapter?: 'express' | 'fastify'
  readonly imports?: NonNullable<ModuleMetadata['imports']>
}

/** A started application with the administration module and, unless refused, the limiter. */
async function boot(setup: Setup = {}): Promise<INestApplication> {
  const limiter = setup.limiter ?? OPTIONS
  const testing = await Test.createTestingModule({
    imports: [
      BymaxCoreModule.forRoot(setup.core ?? {}),
      BymaxCoreAdminModule.forRoot({ runtime: { service: { name: 'app', version: '1.0.0' } } }),
      ...(limiter === false ? [] : [BymaxRateLimitModule.forRoot(limiter)]),
      ...(setup.imports ?? [])
    ],
    controllers: setup.controllers ?? [PlainController, GroupedController],
    providers: setup.providers ?? [STORE, IDENTITY]
  }).compile()
  const app =
    setup.adapter === 'fastify'
      ? testing.createNestApplication(new FastifyAdapter(), { logger: false })
      : testing.createNestApplication({ logger: false })
  await app.init()
  if (setup.adapter === 'fastify') await app.getHttpAdapter().getInstance().ready()
  apps.push(app)
  return app
}

/** The service of a booted application. */
function admin(app: INestApplication): RateLimitAdminService {
  return app.get(RateLimitAdminService)
}

/** GET `path` `times` times. */
async function hit(
  app: INestApplication,
  path: string,
  times: number,
  headers: Record<string, string> = {}
): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await request(app.getHttpServer()).get(path).set(headers)
  }
}

/** The envelope of the refusal a call throws. */
function refusalOf(call: () => unknown): unknown {
  try {
    call()
  } catch (error) {
    return { status: (error as HttpException).getStatus(), ...bodyOf(error) }
  }
  return 'accepted'
}

/** The body of an HTTP exception. */
function bodyOf(error: unknown): object {
  return (error as HttpException).getResponse() as object
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
  jest.restoreAllMocks()
})

describe('describe()', () => {
  it('reports every bucket with the handlers that name it', async () => {
    const description = admin(await boot({ core: { metrics: { enabled: true } } })).describe()
    expect(description).toStrictEqual({
      isConfigured: true,
      isEnabled: true,
      failMode: 'open',
      clientIpSource: 'peer',
      storeKind: 'memory',
      storeTimeoutMs: 250,
      isIdentityBound: true,
      buckets: [
        {
          name: 'main',
          limit: 1,
          windowSeconds: 60,
          blockSeconds: 0,
          scope: 'client',
          isDefault: true,
          key: 'subject-or-address',
          handlers: ['GroupedController.get']
        },
        {
          name: 'tight',
          limit: 1,
          windowSeconds: 30,
          blockSeconds: 90,
          scope: 'client-route',
          isDefault: false,
          key: 'subject-or-address',
          handlers: ['PlainController.b', 'PlainController.z']
        }
      ],
      excludedPaths: ['/docs'],
      topRefused: {
        capacity: 500,
        windowSeconds: 3600,
        maxTopRefused: 50,
        isProcessWide: true
      },
      isRefusalMetricRegistered: true
    })
    expect(JSON.parse(JSON.stringify(description))).toStrictEqual(description)
    expect(Object.isFrozen(description.buckets[0])).toBe(true)
  })

  it('lists no handler for a bucket no route names', async () => {
    const description = admin(await boot({ controllers: [] })).describe()
    expect(description.buckets.map(({ handlers }) => handlers)).toStrictEqual([[], []])
  })

  it('says a client is counted by address when nothing binds the identity', async () => {
    const description = admin(await boot({ providers: [STORE] })).describe()
    expect(description.isIdentityBound).toBe(false)
    expect(description.buckets.map(({ key }) => key)).toStrictEqual(['address', 'address'])
  })

  it('reports the metric as absent with metrics off, and several instances as partial', async () => {
    const app = await boot({
      limiter: { ...OPTIONS, instanceCount: 2, topRefused: { capacity: 10, windowSeconds: 60 } }
    })
    expect(admin(app).describe().isRefusalMetricRegistered).toBe(false)
    expect(admin(app).describe().topRefused).toStrictEqual({
      capacity: 10,
      windowSeconds: 60,
      maxTopRefused: 50,
      isProcessWide: false
    })
    expect(admin(app).listTopRefused()).toStrictEqual({
      items: [],
      windowSeconds: 60,
      isComplete: false
    })
  })

  it('sweeps the record once per configured window, counted in milliseconds', async () => {
    const interval = jest.spyOn(global, 'setInterval')
    await boot({ limiter: { ...OPTIONS, topRefused: { capacity: 10, windowSeconds: 90 } } })
    expect(interval).toHaveBeenCalledWith(expect.any(Function), 90_000)
    interval.mockRestore()
  })

  it('lists the buckets of a disabled limiter, which counts and records nothing', async () => {
    const app = await boot({ limiter: { ...OPTIONS, enabled: false }, providers: [] })
    await hit(app, '/plain/z', 3)
    const description = admin(app).describe()
    expect(description).toMatchObject({
      isConfigured: true,
      isEnabled: false,
      storeKind: 'none',
      isIdentityBound: false,
      isRefusalMetricRegistered: false
    })
    expect(description.buckets.map(({ name, handlers }) => [name, handlers])).toStrictEqual([
      ['main', ['GroupedController.get']],
      ['tight', ['PlainController.b', 'PlainController.z']]
    ])
    expect(admin(app).listTopRefused()).toStrictEqual({
      items: [],
      windowSeconds: 3600,
      isComplete: true
    })
  })

  it('answers empty values and an empty read without the limiter', async () => {
    const service = admin(await boot({ limiter: false, providers: [], controllers: [] }))
    expect(service.describe()).toStrictEqual({
      isConfigured: false,
      isEnabled: false,
      failMode: 'open',
      clientIpSource: 'peer',
      storeKind: 'none',
      storeTimeoutMs: 0,
      isIdentityBound: false,
      buckets: [],
      excludedPaths: [],
      topRefused: { capacity: 0, windowSeconds: 0, maxTopRefused: 50, isProcessWide: true },
      isRefusalMetricRegistered: false
    })
    expect(service.listTopRefused({ limit: 50, tenantId: 't1' })).toStrictEqual({
      items: [],
      windowSeconds: 0,
      isComplete: true
    })
  })
})

describe.each(['express', 'fastify'] as const)('listTopRefused() on %s', (adapter) => {
  it('shows who was refused, masked, with the route template', async () => {
    const app = await boot({ adapter })
    await hit(app, '/plain/a/1', 3)
    await hit(app, '/plain/a/2', 3, { 'x-user': 'sentinel-subject-id', 'x-tenant': 't1' })
    const read = admin(app).listTopRefused()
    expect(read.items).toStrictEqual([
      {
        entryId: expect.stringMatching(/^[0-9a-f]{64}$/),
        bucket: 'main',
        keyKind: 'subject',
        client: expect.stringMatching(/^[0-9a-f]{12}$/),
        tenantId: 't1',
        refusals: 2,
        lastRefusedAt: expect.any(String),
        lastRoute: '/plain/a/:id'
      },
      {
        entryId: expect.stringMatching(/^[0-9a-f]{64}$/),
        bucket: 'main',
        keyKind: 'address',
        client: expect.stringMatching(/^(127\.0\.0\.x|0:0:0:x::\/64)$/),
        refusals: 2,
        lastRefusedAt: expect.any(String),
        lastRoute: '/plain/a/:id'
      }
    ])
    expect(JSON.stringify(read)).not.toContain('sentinel-subject-id')
    expect(JSON.stringify(read)).not.toContain('127.0.0.1')
  })

  it('reports a handle that is none of the keys the store received', async () => {
    const seen = new Set<string>()
    const counted = jest.spyOn(InMemoryRateLimitStore.prototype, 'hit')
    const app = await boot({ adapter })
    await hit(app, '/plain/a/1', 3)
    counted.mock.calls.forEach(([key]) => seen.add(key))
    const { items } = admin(app).listTopRefused()
    expect(seen.size).toBeGreaterThan(0)
    expect(items).toHaveLength(1)
    expect(seen.has(items[0]?.entryId ?? '')).toBe(false)
  })

  it('narrows by tenant, bucket and limit', async () => {
    const app = await boot({ adapter })
    await hit(app, '/plain/a/1', 2)
    await hit(app, '/plain/z', 2, { 'x-user': 'u1', 'x-tenant': 't1' })
    await hit(app, '/plain/a/1', 2, { 'x-user': 'u2', 'x-tenant': 't2' })
    const buckets = (query: RateLimitTopRefusedQuery): unknown[] =>
      admin(app)
        .listTopRefused(query)
        .items.map(({ bucket, tenantId }) => [bucket, tenantId])
    expect(buckets({ tenantId: 't1' })).toStrictEqual([['tight', 't1']])
    expect(buckets({ bucket: 'main' })).toStrictEqual([
      ['main', 't2'],
      ['main', undefined]
    ])
    expect(buckets({ limit: 1 })).toStrictEqual([['main', 't2']])
  })
})

describe('closing the application', () => {
  it('stops the timer of the record of refusals', async () => {
    const stop = jest.spyOn(RefusalSketch.prototype, 'stop')
    const app = await boot()
    expect(stop).not.toHaveBeenCalled()
    await app.close()
    apps.splice(apps.indexOf(app), 1)
    expect(stop).toHaveBeenCalledTimes(1)
  })
})

describe('a malformed query', () => {
  const LIMIT = 'limit must be an integer from 1 to 50'
  const TENANT = 'tenantId must be 1 to 200 characters'
  const BUCKET = 'bucket must be the name of a configured bucket'
  const PARAMS = 'params must be an object'

  it.each<[unknown, string, string]>([
    [{ limit: 0 }, 'limit', LIMIT],
    [{ limit: 51 }, 'limit', LIMIT],
    [{ limit: 1.5 }, 'limit', LIMIT],
    [{ limit: '5' }, 'limit', LIMIT],
    [{ bucket: 'absent' }, 'bucket', BUCKET],
    [{ tenantId: '' }, 'tenantId', TENANT],
    [{ tenantId: 'x'.repeat(201) }, 'tenantId', TENANT],
    [{ tenantId: ['t1'] }, 'tenantId', TENANT],
    [null, 'params', PARAMS],
    ['limit=1', 'params', PARAMS]
  ])('refuses %j naming %s and saying why', async (query, parameter, message) => {
    const service = admin(await boot())
    expect(
      refusalOf(() => service.listTopRefused(query as RateLimitTopRefusedQuery))
    ).toMatchObject({
      status: 400,
      code: 'BYMAX_ADMIN_INVALID_QUERY',
      message,
      details: { parameter }
    })
  })

  it('reads only what the caller set on the object itself', async () => {
    const service = admin(await boot())
    const inherited = Object.create({ limit: 0, tenantId: '' }) as RateLimitTopRefusedQuery
    expect(refusalOf(() => service.listTopRefused(inherited))).toBe('accepted')
  })

  it('accepts the bounds', async () => {
    const service = admin(await boot())
    expect(refusalOf(() => service.listTopRefused({ limit: 50, tenantId: 'x'.repeat(200) }))).toBe(
      'accepted'
    )
  })

  it('refuses a bucket where there is no limiter to have one', async () => {
    const service = admin(await boot({ limiter: false, providers: [], controllers: [] }))
    expect(refusalOf(() => service.listTopRefused({ bucket: 'main' }))).toMatchObject({
      status: 400
    })
  })
})
