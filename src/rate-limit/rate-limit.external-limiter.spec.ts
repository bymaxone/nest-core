/**
 * Integration tests for the per-application external limiter port.
 *
 * Layer: integration.
 * Goal: which routes another library limits is decided per application, so two applications built
 * from the same controller classes in one process cannot change each other's counting, in the
 * guard, in the boot check and in the administrator's report; a port that fails counts the route.
 * Mocks: a logger spy; real Nest applications over supertest.
 */
import { Controller, Get, Logger, SetMetadata } from '@nestjs/common'
import type { INestApplication, Provider, Type } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { RateLimit } from './rate-limit.decorators'
import { InMemoryRateLimitStore } from './rate-limit.memory-store'
import { BymaxRateLimitModule } from './rate-limit.module'
import type { RateLimitDescription } from './rate-limit.report.types'
import {
  BYMAX_RATE_LIMIT_EXTERNAL_LIMITER,
  BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA,
  BYMAX_RATE_LIMIT_REPORT,
  BYMAX_RATE_LIMIT_STORE
} from './rate-limit.tokens'

const STORE: Provider = { provide: BYMAX_RATE_LIMIT_STORE, useClass: InMemoryRateLimitStore }

/** Says the route `limited` is counted by another limiter, and nothing else. */
class Elsewhere {
  limitsElsewhere(_controller: Function, handler: Function): boolean {
    return handler.name === 'limited'
  }
}

/** Never answers `true`, as an application that does not use the other library would. */
class Nowhere {
  limitsElsewhere(): boolean {
    return false
  }
}

@Controller('shared')
@RateLimit('tight')
class SharedController {
  @Get('limited')
  limited(): string {
    return 'limited'
  }

  @Get('counted')
  counted(): string {
    return 'counted'
  }

  @Get('marked')
  @SetMetadata(BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA, true)
  marked(): string {
    return 'marked'
  }
}

const apps: INestApplication[] = []

/** An application over the shared controller, with the port given or none. */
async function boot(port?: Function | unknown): Promise<INestApplication> {
  const providers: Provider[] = [STORE]
  if (typeof port === 'function') {
    providers.push({ provide: BYMAX_RATE_LIMIT_EXTERNAL_LIMITER, useClass: port as never })
  } else if (port !== undefined) {
    providers.push({ provide: BYMAX_RATE_LIMIT_EXTERNAL_LIMITER, useValue: port })
  }
  const testing = await Test.createTestingModule({
    imports: [
      BymaxRateLimitModule.forRoot({
        enabled: true,
        buckets: [{ name: 'tight', limit: 1, windowSeconds: 60, isDefault: true }]
      })
    ],
    controllers: [SharedController],
    providers
  }).compile()
  const app = testing.createNestApplication({ logger: false })
  await app.init()
  apps.push(app)
  return app
}

/** The status of two GETs in a row. */
async function twice(app: INestApplication, path: string): Promise<number[]> {
  const first = (await request(app.getHttpServer()).get(path)).status
  const second = (await request(app.getHttpServer()).get(path)).status
  return [first, second]
}

/** The handlers the administrator's report lists for the bucket. */
function listed(app: INestApplication): readonly string[] {
  const report = app.get<{ describe(): RateLimitDescription }>(BYMAX_RATE_LIMIT_REPORT, {
    strict: false
  })
  return report.describe().buckets.find(({ name }) => name === 'tight')?.handlers ?? []
}

let warn: jest.SpyInstance

beforeEach(() => {
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
})

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
  jest.restoreAllMocks()
})

describe('an external limiter bound in one application', () => {
  it('leaves its route uncounted there and counted in the other application', async () => {
    const limited = await boot(Elsewhere)
    const other = await boot(Nowhere)

    expect(await twice(limited, '/shared/limited')).toStrictEqual([200, 200])
    expect(await twice(other, '/shared/limited')).toStrictEqual([200, 429])
  })

  it('leaves the order of the two applications out of it', async () => {
    const other = await boot(Nowhere)
    const limited = await boot(Elsewhere)

    expect(await twice(other, '/shared/limited')).toStrictEqual([200, 429])
    expect(await twice(limited, '/shared/limited')).toStrictEqual([200, 200])
  })

  it('counts the other routes, and an application with no port counts as before', async () => {
    const limited = await boot(Elsewhere)
    const bare = await boot()

    expect(await twice(limited, '/shared/counted')).toStrictEqual([200, 429])
    expect(await twice(bare, '/shared/limited')).toStrictEqual([200, 429])
  })

  it('lists, in the administrator report, only the handlers its own application counts', async () => {
    const limited = await boot(Elsewhere)
    const other = await boot(Nowhere)

    expect(listed(limited)).toStrictEqual(['SharedController.counted'])
    expect(listed(other)).toStrictEqual(['SharedController.counted', 'SharedController.limited'])
  })

  it('does not unmark a route the metadata marked, whatever the port says', async () => {
    const other = await boot(Nowhere)

    expect(await twice(other, '/shared/marked')).toStrictEqual([200, 200])
  })
})

describe('an external limiter that cannot answer', () => {
  it.each([
    [
      'throws',
      {
        limitsElsewhere: (): boolean => {
          throw new Error('x')
        }
      }
    ],
    ['answers a thenable', { limitsElsewhere: () => ({ then: () => undefined }) }],
    ['answers a truthy string', { limitsElsewhere: () => 'yes' }],
    ['answers undefined', { limitsElsewhere: () => undefined }]
  ])('counts the route when it %s', async (_what, port) => {
    const app = await boot(port)

    expect(await twice(app, '/shared/limited')).toStrictEqual([200, 429])
  })

  it('counts the route and warns once, naming nothing the port threw', async () => {
    const port = {
      limitsElsewhere: (): boolean => {
        throw new Error('secret token abc')
      }
    }
    const app = await boot(port)

    expect(await twice(app, '/shared/limited')).toStrictEqual([200, 429])
    expect(warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warn.mock.calls)).toContain('CORE_RATE_LIMIT_EXTERNAL_LIMITER_FAILED')
    expect(JSON.stringify(warn.mock.calls)).toContain(
      'The rate limit external limiter failed; the route is counted'
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain('abc')
  })

  it('counts the route and warns once when the port answers with a rejected promise', async () => {
    const port = { limitsElsewhere: () => Promise.reject(new Error('secret token abc')) }
    const app = await boot(port)

    expect(await twice(app, '/shared/limited')).toStrictEqual([200, 429])
    await new Promise((resolve) => setImmediate(resolve))
    expect(warn).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(warn.mock.calls)).toContain('CORE_RATE_LIMIT_EXTERNAL_LIMITER_FAILED')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('abc')
  })

  it('refuses at boot a binding that has no limitsElsewhere', async () => {
    await expect(boot({})).rejects.toMatchObject({
      message: expect.stringContaining('not an IRateLimitExternalLimiter'),
      token: 'Symbol(@bymax-one/nest-core:rate-limit-external-limiter)'
    })
  })
})

describe('the boot check of routes that would share one count', () => {
  /** A controller class named `Twin` with one handler `get`, in the bucket `each`. */
  function twin(path: string): Type {
    @Controller(path)
    class Twin {
      @RateLimit('each')
      @Get()
      get(): string {
        return 'twin'
      }
    }
    return Twin
  }

  /** Boot and close an application with both twins and the port given or none. */
  async function bootTwins(first: Type, second: Type, port?: unknown): Promise<void> {
    const testing = await Test.createTestingModule({
      imports: [
        BymaxRateLimitModule.forRoot({
          enabled: true,
          buckets: [
            { name: 'each', limit: 1, windowSeconds: 60, scope: 'client-route', isDefault: true }
          ]
        })
      ],
      controllers: [first, second],
      providers: [
        STORE,
        ...(port === undefined
          ? []
          : [{ provide: BYMAX_RATE_LIMIT_EXTERNAL_LIMITER, useValue: port }])
      ]
    }).compile()
    await testing.init()
    await testing.close()
  }

  it('accepts them where the port says one is counted elsewhere, and refuses them in an application that has no port', async () => {
    const [first, second] = [twin('one'), twin('two')]
    const port = { limitsElsewhere: (controller: Function): boolean => controller === first }

    await expect(bootTwins(first, second, port)).resolves.toBeUndefined()
    await expect(bootTwins(first, second)).rejects.toThrow('would share one count')
  })
})
