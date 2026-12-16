/**
 * Integration tests for `RateLimitAdminService.unblockClient`: lifting one refused client.
 *
 * Layer: integration.
 * Goal: a held client is cleared in the store and forgotten, only after `requested` was recorded;
 * a refusal, an unknown id, a failing store and a second concurrent call each answer as documented;
 * the store key reaches no event, log or read; and no tenant decision is taken.
 * Mocks: an identity that reads a header, a recording audit sink and a store whose `clear` is
 * spied; real Nest applications over supertest.
 */
import { Controller, Get, Global, Injectable, Logger, Module } from '@nestjs/common'
import type { DynamicModule, HttpException, INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { BymaxCoreModule } from '../core.module'
import { InMemoryRateLimitStore } from '../rate-limit/rate-limit.memory-store'
import { BymaxRateLimitModule } from '../rate-limit/rate-limit.module'
import { RateLimit } from '../rate-limit/rate-limit.decorators'
import { BYMAX_RATE_LIMIT_IDENTITY, BYMAX_RATE_LIMIT_STORE } from '../rate-limit/rate-limit.tokens'
import type { BymaxRateLimitModuleOptions } from '../rate-limit/rate-limit.types'
import type { AdminAuditEvent, AdminActor, IAdminAuditSink } from './admin-audit'
import { BYMAX_ADMIN_AUDIT_SINK } from './admin.tokens'
import { BymaxCoreAdminModule } from './admin.module'
import { RateLimitAdminService } from './rate-limit-admin.service'

const OPTIONS: BymaxRateLimitModuleOptions = {
  enabled: true,
  storeTimeoutMs: 40,
  buckets: [{ name: 'main', limit: 1, windowSeconds: 60, blockSeconds: 90, isDefault: true }]
}

const ACTOR: AdminActor = { id: 'admin-1', plane: 'platform' }
const UNKNOWN = 'ab'.repeat(32)

@Injectable()
class HeaderIdentity {
  async identify(given: unknown): Promise<{ tenantId: string; subjectId: string } | undefined> {
    const { headers } = given as { headers: Record<string, string | undefined> }
    const user = headers['x-user']
    return user === undefined ? undefined : { tenantId: headers['x-tenant'] ?? '', subjectId: user }
  }
}

@Controller('plain')
class PlainController {
  @Get('a')
  @RateLimit('main')
  a(): string {
    return 'a'
  }
}

interface Rig {
  readonly app: INestApplication
  readonly store: InMemoryRateLimitStore
  readonly events: AdminAuditEvent[]
  readonly service: RateLimitAdminService
  readonly keys: string[]
}

const apps: INestApplication[] = []

/** A global module binding the sink, as an application does. */
function sinkModule(sink: IAdminAuditSink): DynamicModule {
  @Global()
  @Module({
    providers: [{ provide: BYMAX_ADMIN_AUDIT_SINK, useValue: sink }],
    exports: [BYMAX_ADMIN_AUDIT_SINK]
  })
  class SinkModule {}
  return { module: SinkModule }
}

/** A started application; `sink` records into `events` unless it is `false` or given. */
async function boot(
  setup: { limiter?: BymaxRateLimitModuleOptions | false; sink?: IAdminAuditSink | false } = {}
): Promise<Rig> {
  const store = new InMemoryRateLimitStore()
  const events: AdminAuditEvent[] = []
  const keys: string[] = []
  const hit = store.hit.bind(store)
  jest.spyOn(store, 'hit').mockImplementation((key, ...rest) => {
    keys.push(key)
    return hit(key, ...rest)
  })
  const sink = setup.sink ?? {
    record: (event: AdminAuditEvent): void => {
      events.push(event)
    }
  }
  const limiter = setup.limiter ?? OPTIONS
  const testing = await Test.createTestingModule({
    imports: [
      BymaxCoreModule.forRoot({}),
      BymaxCoreAdminModule.forRoot({ runtime: { service: { name: 'app', version: '1.0.0' } } }),
      ...(sink === false ? [] : [sinkModule(sink)]),
      ...(limiter === false ? [] : [BymaxRateLimitModule.forRoot(limiter)])
    ],
    controllers: [PlainController],
    providers: [
      { provide: BYMAX_RATE_LIMIT_STORE, useValue: store },
      { provide: BYMAX_RATE_LIMIT_IDENTITY, useClass: HeaderIdentity }
    ]
  }).compile()
  const app = testing.createNestApplication({ logger: false })
  await app.init()
  apps.push(app)
  return { app, store, events, keys, service: app.get(RateLimitAdminService) }
}

/** Refuse `user` once and return the entry id the most-refused read shows for it. */
async function refused(
  rig: Rig,
  user = 'u1',
  headers: Record<string, string> = {}
): Promise<string> {
  for (let index = 0; index < 2; index += 1) {
    await request(rig.app.getHttpServer())
      .get('/plain/a')
      .set({ 'x-user': user, ...headers })
  }
  const [first] = rig.service.listTopRefused({}).items
  return (first as { entryId: string }).entryId
}

/** The refusal an awaited call ends in, as status, code and message. */
async function refusalOf(call: Promise<unknown>): Promise<unknown> {
  try {
    await call
  } catch (error) {
    const { code, message } = (error as HttpException).getResponse() as {
      code: string
      message: string
    }
    return { status: (error as HttpException).getStatus(), code, message }
  }
  return 'accepted'
}

/** The outcomes recorded, in order. */
function outcomes(rig: Rig): string[] {
  return rig.events.map(({ outcome }) => outcome)
}

let warn: jest.SpyInstance

beforeEach(() => {
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
  jest.restoreAllMocks()
})

describe('a held client', () => {
  it('is cleared in the store by its key, then forgotten, with both events recorded', async () => {
    const rig = await boot()
    const clear = jest.spyOn(rig.store, 'clear')
    const entryId = await refused(rig)

    await expect(rig.service.unblockClient({ entryId, actor: ACTOR })).resolves.toStrictEqual({
      isCleared: true
    })

    expect(clear).toHaveBeenCalledTimes(1)
    expect(clear).toHaveBeenCalledWith(rig.keys[0])
    expect(rig.service.listTopRefused({}).items).toStrictEqual([])
    expect(outcomes(rig)).toStrictEqual(['requested', 'succeeded'])
    expect(rig.events[0]?.action).toBe('core.rate_limit.unblock')
    expect(rig.events[0]?.target).toMatchObject({ entryId, bucket: 'main', keyKind: 'subject' })
  })

  it('lets the client through again, where it was refused before', async () => {
    const rig = await boot()
    const entryId = await refused(rig)
    const call = (): Promise<{ status: number }> =>
      request(rig.app.getHttpServer()).get('/plain/a').set({ 'x-user': 'u1' })
    expect((await call()).status).toBe(429)

    await rig.service.unblockClient({ entryId, actor: ACTOR })

    expect((await call()).status).toBe(200)
  })

  it('answers isCleared false, and is still removed, when the store held nothing', async () => {
    const rig = await boot()
    const entryId = await refused(rig)
    await rig.store.clear(rig.keys[0] as string)

    await expect(rig.service.unblockClient({ entryId, actor: ACTOR })).resolves.toStrictEqual({
      isCleared: false
    })

    expect(rig.service.listTopRefused({}).items).toStrictEqual([])
  })

  it('answers two concurrent calls with one cleared and one already gone, never a throw', async () => {
    const rig = await boot()
    const entryId = await refused(rig)

    const results = await Promise.all([
      rig.service.unblockClient({ entryId, actor: ACTOR }),
      rig.service.unblockClient({ entryId, actor: ACTOR })
    ])

    expect(results.map(({ isCleared }) => isCleared).sort()).toStrictEqual([false, true])
    expect(rig.service.listTopRefused({}).items).toStrictEqual([])
  })

  it('answers the call whose request is written after another cleared the entry with isCleared false', async () => {
    let writes = 0
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const sink: IAdminAuditSink = {
      record: async (): Promise<void> => {
        writes += 1
        if (writes === 2) await held
      }
    }
    const rig = await boot({ sink })
    const entryId = await refused(rig)
    writes = 0

    const first = rig.service.unblockClient({ entryId, actor: ACTOR })
    const second = rig.service.unblockClient({ entryId, actor: ACTOR })
    await expect(first).resolves.toStrictEqual({ isCleared: true })
    release()

    await expect(second).resolves.toStrictEqual({ isCleared: false })
  })
})

describe('a client refused again while its unblock waits for `requested`', () => {
  it('answers isCleared true for the entry it finds when the store clears it', async () => {
    let armed = false
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const sink: IAdminAuditSink = {
      record: async (): Promise<void> => {
        if (armed) await held
      }
    }
    const rig = await boot({ sink })
    const entryId = await refused(rig)
    await rig.service.unblockClient({ entryId, actor: ACTOR })
    armed = true

    const call = rig.service.unblockClient({ entryId, actor: ACTOR })
    expect(await refused(rig)).toBe(entryId)
    release()

    await expect(call).resolves.toStrictEqual({ isCleared: true })
  })
})

describe('a client refused again while the store clear is pending', () => {
  it('stays in the record with the refusal that arrived after the clear', async () => {
    const rig = await boot()
    const entryId = await refused(rig)
    const clearStore = rig.store.clear.bind(rig.store)
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    jest.spyOn(rig.store, 'clear').mockImplementationOnce(async (key) => {
      const isCleared = await clearStore(key)
      await gate
      return isCleared
    })

    const call = rig.service.unblockClient({ entryId, actor: ACTOR })
    await refused(rig)
    release()

    await expect(call).resolves.toStrictEqual({ isCleared: true })
    expect(rig.service.listTopRefused({}).items).toStrictEqual([
      expect.objectContaining({ entryId, refusals: 2 })
    ])
    await expect(rig.service.unblockClient({ entryId, actor: ACTOR })).resolves.toStrictEqual({
      isCleared: true
    })
  })
})

describe('a client the record evicts while its unblock waits for `requested`', () => {
  it('is cleared in the store, and the call answers isCleared true', async () => {
    let armed = false
    let release: () => void = () => undefined
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const sink: IAdminAuditSink = {
      record: async (): Promise<void> => {
        if (armed) await held
      }
    }
    const rig = await boot({ sink, limiter: { ...OPTIONS, topRefused: { capacity: 10 } } })
    const entryId = await refused(rig)
    armed = true

    const call = rig.service.unblockClient({ entryId, actor: ACTOR })
    for (let other = 0; other < 10; other += 1) await refused(rig, `other-${other}`)
    expect(
      rig.service.listTopRefused({ limit: 50 }).items.map((item) => item.entryId)
    ).not.toContain(entryId)
    release()

    await expect(call).resolves.toStrictEqual({ isCleared: true })
    const status = (await request(rig.app.getHttpServer()).get('/plain/a').set({ 'x-user': 'u1' }))
      .status
    expect(status).toBe(200)
  })
})

/** A sink that holds `requested` once armed, and the means to arm and release it. */
function gatedSink(): { sink: IAdminAuditSink; arm: () => void; release: () => void } {
  let armed = false
  let release: () => void = () => undefined
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const sink: IAdminAuditSink = {
    record: async (): Promise<void> => {
      if (armed) await gate
    }
  }
  return {
    sink,
    arm: () => {
      armed = true
    },
    release
  }
}

/** The entry ids the record lists, with their refusals. */
function listed(rig: Rig): Record<string, number> {
  const { items } = rig.service.listTopRefused({ limit: 50 })
  return Object.fromEntries(items.map((item) => [item.entryId, item.refusals]))
}

/** Refuse other clients until the record has evicted `entryId`. */
async function evict(rig: Rig, entryId: string): Promise<void> {
  for (let other = 0; other < 10; other += 1) await refused(rig, `other-${other}`)
  expect(listed(rig)).not.toHaveProperty(entryId)
}

/** Refuse `user` once more, whatever the record holds of it. */
async function refuseAgain(rig: Rig, user = 'u1'): Promise<void> {
  for (let index = 0; index < 2; index += 1) {
    await request(rig.app.getHttpServer()).get('/plain/a').set({ 'x-user': user })
  }
}

describe('every interleaving of an unblock with record, evict, clear and `requested`', () => {
  const CAPPED = { ...OPTIONS, topRefused: { capacity: 10 } }

  it('evicted then recorded again while `requested` waits: cleared, and the new entry forgotten', async () => {
    const { sink, arm, release } = gatedSink()
    const rig = await boot({ sink, limiter: CAPPED })
    const entryId = await refused(rig)
    arm()

    const call = rig.service.unblockClient({ entryId, actor: ACTOR })
    await evict(rig, entryId)
    await refuseAgain(rig)
    release()

    await expect(call).resolves.toStrictEqual({ isCleared: true })
    expect(listed(rig)).not.toHaveProperty(entryId)
    const status = (await request(rig.app.getHttpServer()).get('/plain/a').set({ 'x-user': 'u1' }))
      .status
    expect(status).toBe(200)
  })

  it('refused again while `requested` waits: the refusal is cleared with the entry', async () => {
    const { sink, arm, release } = gatedSink()
    const rig = await boot({ sink })
    const entryId = await refused(rig)
    arm()

    const call = rig.service.unblockClient({ entryId, actor: ACTOR })
    await refuseAgain(rig)
    release()

    await expect(call).resolves.toStrictEqual({ isCleared: true })
    expect(listed(rig)).toStrictEqual({})
    const status = (await request(rig.app.getHttpServer()).get('/plain/a').set({ 'x-user': 'u1' }))
      .status
    expect(status).toBe(200)
  })

  it('evicted and recorded again while the store clear is pending: the new entry stays listed', async () => {
    // The clear is held while HTTP requests run, so the store deadline must outlast that wait:
    // the 40 ms one would turn the held clear into a 503 whenever the host is slow.
    const rig = await boot({ limiter: { ...CAPPED, storeTimeoutMs: 10_000 } })
    const entryId = await refused(rig)
    const clearStore = rig.store.clear.bind(rig.store)
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    jest.spyOn(rig.store, 'clear').mockImplementationOnce(async (key) => {
      const isCleared = await clearStore(key)
      await gate
      return isCleared
    })

    const call = rig.service.unblockClient({ entryId, actor: ACTOR })
    await evict(rig, entryId)
    await refuseAgain(rig)
    release()

    await expect(call).resolves.toStrictEqual({ isCleared: true })
    expect(listed(rig)).toHaveProperty(entryId)
  })

  it('cleared twice in sequence: the second finds nothing held and is 404', async () => {
    const rig = await boot()
    const entryId = await refused(rig)

    await rig.service.unblockClient({ entryId, actor: ACTOR })

    await expect(
      refusalOf(rig.service.unblockClient({ entryId, actor: ACTOR }))
    ).resolves.toMatchObject({ status: 404, code: 'BYMAX_RATE_LIMIT_ENTRY_NOT_FOUND' })
  })

  it('evicted before the call: 404, and the store is not asked', async () => {
    const rig = await boot({ limiter: CAPPED })
    const entryId = await refused(rig)
    await evict(rig, entryId)
    const clear = jest.spyOn(rig.store, 'clear')

    await expect(
      refusalOf(rig.service.unblockClient({ entryId, actor: ACTOR }))
    ).resolves.toMatchObject({ status: 404 })
    expect(clear).not.toHaveBeenCalled()
  })
})

describe('a request that is refused before the store is asked', () => {
  it('is 409 when the limiter is not wired, with no event', async () => {
    const rig = await boot({ limiter: false })

    await expect(
      refusalOf(rig.service.unblockClient({ entryId: UNKNOWN, actor: ACTOR }))
    ).resolves.toStrictEqual({
      status: 409,
      code: 'BYMAX_RATE_LIMIT_NOT_CONFIGURED',
      message: 'The rate limiter is not configured'
    })
    expect(rig.events).toStrictEqual([])
  })

  it.each<[string, unknown]>([
    ['upper case', 'AB'.repeat(32)],
    ['too short', 'ab'.repeat(31)],
    ['preceded by another character', `x${'ab'.repeat(32)}`],
    ['followed by another character', `${'ab'.repeat(32)}x`],
    ['not text', 7],
    ['absent', undefined]
  ])('is 400 for an entry id that is %s, with no event', async (_what, entryId) => {
    const rig = await boot()

    await expect(
      refusalOf(rig.service.unblockClient({ entryId, actor: ACTOR } as never))
    ).resolves.toStrictEqual({
      status: 400,
      code: 'BYMAX_ADMIN_INVALID_QUERY',
      message: 'entryId must be 64 lowercase hexadecimal characters'
    })
    expect(rig.events).toStrictEqual([])
  })

  it('is 400 for params with no entry id of their own, with no event', async () => {
    const rig = await boot()
    const inherited = Object.create({ entryId: UNKNOWN }) as { actor: AdminActor }
    inherited.actor = ACTOR

    await expect(refusalOf(rig.service.unblockClient(inherited as never))).resolves.toStrictEqual({
      status: 400,
      code: 'BYMAX_ADMIN_INVALID_QUERY',
      message: 'entryId must be 64 lowercase hexadecimal characters'
    })
    expect(rig.events).toStrictEqual([])
  })

  it('is 400 when the params are not an object, with no event', async () => {
    const rig = await boot()

    await expect(refusalOf(rig.service.unblockClient(null as never))).resolves.toStrictEqual({
      status: 400,
      code: 'BYMAX_ADMIN_INVALID_QUERY',
      message: 'params must be an object'
    })
    expect(rig.events).toStrictEqual([])
  })

  it('does not call the store when no audit sink is bound', async () => {
    const rig = await boot({ sink: false })
    const clear = jest.spyOn(rig.store, 'clear')
    const entryId = await refused(rig)

    await expect(
      refusalOf(rig.service.unblockClient({ entryId, actor: ACTOR }))
    ).resolves.toStrictEqual({
      status: 503,
      code: 'BYMAX_ADMIN_AUDIT_UNAVAILABLE',
      message: 'No audit sink is bound: the action was not run'
    })
    expect(clear).not.toHaveBeenCalled()
    expect(rig.service.listTopRefused({}).items).toHaveLength(1)
  })

  it('does not call the store when the sink refuses `requested`', async () => {
    const rig = await boot({
      sink: {
        record: (): never => {
          throw new Error('sink down')
        }
      }
    })
    const clear = jest.spyOn(rig.store, 'clear')
    const entryId = await refused(rig)

    await expect(
      refusalOf(rig.service.unblockClient({ entryId, actor: ACTOR }))
    ).resolves.toStrictEqual({
      status: 503,
      code: 'BYMAX_ADMIN_AUDIT_FAILED',
      message: 'The action could not be audited: it was not run'
    })
    expect(clear).not.toHaveBeenCalled()
  })
})

describe('an entry this process does not hold', () => {
  it('is 404 after `requested`, with `failed` recorded, for an unknown id', async () => {
    const rig = await boot()

    await expect(
      refusalOf(rig.service.unblockClient({ entryId: UNKNOWN, actor: ACTOR }))
    ).resolves.toStrictEqual({
      status: 404,
      code: 'BYMAX_RATE_LIMIT_ENTRY_NOT_FOUND',
      message: 'No refused client has that entry id'
    })
    expect(outcomes(rig)).toStrictEqual(['requested', 'failed'])
    expect(rig.events[0]?.target).toStrictEqual({ entryId: UNKNOWN })
  })

  it('is 404 after `requested` when the limiter is wired but disabled', async () => {
    const rig = await boot({ limiter: { ...OPTIONS, enabled: false } })
    const clear = jest.spyOn(rig.store, 'clear')

    await expect(
      refusalOf(rig.service.unblockClient({ entryId: UNKNOWN, actor: ACTOR }))
    ).resolves.toStrictEqual({
      status: 404,
      code: 'BYMAX_RATE_LIMIT_ENTRY_NOT_FOUND',
      message: 'No refused client has that entry id'
    })
    expect(outcomes(rig)).toStrictEqual(['requested', 'failed'])
    expect(clear).not.toHaveBeenCalled()
  })
})

describe('a store that fails', () => {
  it.each<[string, () => Promise<boolean>]>([
    ['rejects', () => Promise.reject(new Error('store down'))],
    ['answers what is not a boolean', () => Promise.resolve('yes' as never)],
    ['does not answer in time', () => new Promise<boolean>(() => undefined)]
  ])('is 503 and `failed`, and the client stays to retry, when it %s', async (_what, reply) => {
    const rig = await boot()
    const clear = jest.spyOn(rig.store, 'clear').mockImplementationOnce(reply)
    const entryId = await refused(rig)

    await expect(
      refusalOf(rig.service.unblockClient({ entryId, actor: ACTOR }))
    ).resolves.toStrictEqual({
      status: 503,
      code: 'BYMAX_RATE_LIMIT_STORE_UNAVAILABLE',
      message: 'Rate limit store is unavailable'
    })

    expect(outcomes(rig)).toStrictEqual(['requested', 'failed'])
    expect(rig.service.listTopRefused({}).items).toHaveLength(1)
    await expect(rig.service.unblockClient({ entryId, actor: ACTOR })).resolves.toStrictEqual({
      isCleared: true
    })
    expect(clear).toHaveBeenCalledTimes(2)
  })

  it.each(['open', 'closed'] as const)('is 503 whatever failMode is: %s', async (failMode) => {
    const rig = await boot({ limiter: { ...OPTIONS, failMode } })
    jest.spyOn(rig.store, 'clear').mockRejectedValueOnce(new Error('store down'))
    const entryId = await refused(rig)

    await expect(
      refusalOf(rig.service.unblockClient({ entryId, actor: ACTOR }))
    ).resolves.toStrictEqual({
      status: 503,
      code: 'BYMAX_RATE_LIMIT_STORE_UNAVAILABLE',
      message: 'Rate limit store is unavailable'
    })
  })
})

describe('the store key', () => {
  it('reaches no event, no log line, no read and no serialisation', async () => {
    const rig = await boot()
    const entryId = await refused(rig)
    const key = rig.keys[0] as string
    await rig.service.unblockClient({ entryId, actor: ACTOR })
    const seen = JSON.stringify([
      rig.events,
      warn.mock.calls,
      rig.service.listTopRefused({}),
      rig.service.describe()
    ])

    expect(key.length).toBeGreaterThan(8)
    expect(seen).not.toContain(key)
    expect(entryId).not.toBe(key)
  })
})

describe('the tenant', () => {
  it('is not compared: an actor with a tenant is admitted as one without', async () => {
    const rig = await boot()
    const first = await refused(rig, 'u1', { 'x-tenant': 'tenant-a' })
    const second = await refused(rig, 'u2', { 'x-tenant': 'tenant-b' })
    const ids = [first, second]
    const actors: AdminActor[] = [
      { id: 'admin-2', plane: 'tenant', tenantId: 'tenant-zzz' },
      { id: 'admin-3', plane: 'platform' }
    ]

    const results = await Promise.all(
      ids.map((entryId, index) =>
        rig.service.unblockClient({ entryId, actor: actors[index] as AdminActor })
      )
    )

    expect(results).toStrictEqual([{ isCleared: true }, { isCleared: true }])
  })
})
