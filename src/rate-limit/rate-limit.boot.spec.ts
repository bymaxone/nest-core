/**
 * Integration tests for what `BymaxRateLimitModule` refuses at boot.
 *
 * Layer: integration.
 * Goal: an enabled limiter with no usable store, a port it cannot use, a route naming an unknown
 * bucket and two routes that would share one count all stop the boot, naming what to change.
 * Mocks: none; real Nest containers.
 */
import { Controller, Get, Inject, Injectable, Module, Scope } from '@nestjs/common'
import type { ModuleMetadata, Provider, Type } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { RateLimit, SkipRateLimit } from './rate-limit.decorators'
import { InMemoryRateLimitStore } from './rate-limit.memory-store'
import { BymaxRateLimitModule } from './rate-limit.module'
import {
  BYMAX_RATE_LIMIT_IDENTITY,
  BYMAX_RATE_LIMIT_OPTIONS,
  BYMAX_RATE_LIMIT_STORE
} from './rate-limit.tokens'

const STORE: Provider = { provide: BYMAX_RATE_LIMIT_STORE, useClass: InMemoryRateLimitStore }

/** Boot and close; rejects with what stopped the boot. */
async function boot(metadata: ModuleMetadata): Promise<void> {
  const testing = await Test.createTestingModule({
    ...metadata,
    imports: [
      BymaxRateLimitModule.forRoot({
        enabled: true,
        buckets: [
          { name: 'main', limit: 2, windowSeconds: 60, isDefault: true },
          { name: 'each', limit: 2, windowSeconds: 60, scope: 'client-route' }
        ]
      }),
      ...(metadata.imports ?? [])
    ]
  }).compile()
  await testing.init()
  await testing.close()
}

/** A controller class named `Twin` with one handler `get`, in the bucket given. */
function twin(path: string, bucket: string, extra: MethodDecorator[] = []): Type {
  @Controller(path)
  class Twin {
    get(): string {
      return 'twin'
    }
  }
  const descriptor = Object.getOwnPropertyDescriptor(Twin.prototype, 'get')!
  for (const decorate of [Get(), RateLimit(bucket), ...extra]) {
    decorate(Twin.prototype, 'get', descriptor)
  }
  return Twin
}

/** What stopped the boot. */
async function failure(metadata: ModuleMetadata): Promise<Error> {
  return boot(metadata).then(
    () => new Error('the application booted'),
    (error: Error) => error
  )
}

/** A method decorator that wraps the handler, as a tracing or caching one does. */
const Wrapped: MethodDecorator = (_target, _key, descriptor) => {
  const inner: unknown = descriptor.value
  if (typeof inner !== 'function') throw new TypeError('@Wrapped decorates a method')
  const wrapped = function wrapped(this: unknown): unknown {
    return Reflect.apply(inner, this, [])
  }
  Reflect.getMetadataKeys(inner).forEach((key) => {
    Reflect.defineMetadata(key, Reflect.getMetadata(key, inner), wrapped)
  })
  Object.assign(descriptor, { value: wrapped })
}

/** A module holding one controller, so its name can be told apart in a refusal. */
function moduleOf(name: string, controller: Type): Type {
  @Module({ controllers: [controller] })
  class Holder {}
  Object.defineProperty(Holder, 'name', { value: name })
  return Holder
}

describe('the ports', () => {
  it('requires a store, naming the token and both ways to bind it', async () => {
    await expect(boot({})).rejects.toThrow(
      /\[BymaxRateLimitModule\].*BYMAX_RATE_LIMIT_STORE.*useExisting.*useClass/
    )
  })

  it.each([
    ['undefined', undefined],
    ['a string', 'redis'],
    ['an object with no clear', { kind: 'memory', hit: (): number => 0 }],
    ['a store of an unknown kind', { kind: 'other', hit: (): number => 0, clear: (): number => 0 }]
  ])('refuses a store that is %s', async (_what, value) => {
    await expect(
      boot({ providers: [{ provide: BYMAX_RATE_LIMIT_STORE, useValue: value }] })
    ).rejects.toThrow(/\[BymaxRateLimitModule\].*BYMAX_RATE_LIMIT_STORE/)
  })

  it('refuses an identity that cannot identify', async () => {
    await expect(
      boot({ providers: [STORE, { provide: BYMAX_RATE_LIMIT_IDENTITY, useValue: {} }] })
    ).rejects.toThrow('not an IRateLimitIdentity')
  })

  it('refuses a port that is not a singleton', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class Scoped extends InMemoryRateLimitStore {}
    await expect(
      boot({ providers: [{ provide: BYMAX_RATE_LIMIT_STORE, useClass: Scoped }] })
    ).rejects.toThrow('not a singleton')
  })

  it('refuses a port two providers bind', async () => {
    @Module({ providers: [{ provide: BYMAX_RATE_LIMIT_STORE, useClass: InMemoryRateLimitStore }] })
    class Other {}

    await expect(boot({ imports: [Other], providers: [STORE] })).rejects.toThrow(
      'more than one provider'
    )
  })

  const STORE_TOKEN = 'Symbol(@bymax-one/nest-core:rate-limit-store)'
  const IDENTITY_TOKEN = 'Symbol(@bymax-one/nest-core:rate-limit-identity)'

  it.each<[string, Provider[], string, string]>([
    [
      'no store',
      [],
      '[BymaxRateLimitModule] enabled is true and nothing binds BYMAX_RATE_LIMIT_STORE. Bind a ' +
        'shared store with useExisting, or InMemoryRateLimitStore with useClass for one instance.',
      STORE_TOKEN
    ],
    [
      'a store it cannot use',
      [{ provide: BYMAX_RATE_LIMIT_STORE, useValue: {} }],
      '[BymaxRateLimitModule] what BYMAX_RATE_LIMIT_STORE binds is not an IRateLimitStore: it ' +
        "needs hit, clear and a kind of 'memory' or 'external'",
      STORE_TOKEN
    ],
    [
      'an identity it cannot use',
      [STORE, { provide: BYMAX_RATE_LIMIT_IDENTITY, useValue: {} }],
      '[BymaxRateLimitModule] what BYMAX_RATE_LIMIT_IDENTITY binds is not an IRateLimitIdentity: ' +
        'it needs identify',
      IDENTITY_TOKEN
    ]
  ])(
    'says what is wrong with %s and under which token',
    async (_what, providers, message, token) => {
      await expect(failure({ providers })).resolves.toMatchObject({ message, token })
    }
  )

  it('says why a port that is not a singleton cannot be read, keeping the cause', async () => {
    @Injectable({ scope: Scope.REQUEST })
    class Scoped extends InMemoryRateLimitStore {}

    const error = await failure({
      providers: [{ provide: BYMAX_RATE_LIMIT_STORE, useClass: Scoped }]
    })

    expect(error).toMatchObject({
      message:
        '[BymaxRateLimitModule] a port is bound to a provider that is not a singleton. Make it ' +
        'one, with no request-scoped dependency.',
      token: STORE_TOKEN
    })
    expect(error.cause).toBeInstanceOf(Error)
  })

  it('names the token of a port two providers bind', async () => {
    @Module({ providers: [{ provide: BYMAX_RATE_LIMIT_STORE, useClass: InMemoryRateLimitStore }] })
    class Other {}

    await expect(failure({ imports: [Other], providers: [STORE] })).resolves.toMatchObject({
      message: '[BymaxRateLimitModule] a port is bound to more than one provider',
      token: STORE_TOKEN
    })
  })

  it('exports the resolved options to the module that imports it', async () => {
    @Injectable()
    class Reader {
      constructor(@Inject(BYMAX_RATE_LIMIT_OPTIONS) readonly options: unknown) {}
    }

    await expect(boot({ providers: [STORE, Reader] })).resolves.toBeUndefined()
  })

  it('takes one instance bound under the token in two modules', async () => {
    const store = new InMemoryRateLimitStore()
    const provider = { provide: BYMAX_RATE_LIMIT_STORE, useValue: store }
    @Module({ providers: [provider] })
    class Other {}

    await expect(boot({ imports: [Other], providers: [provider] })).resolves.toBeUndefined()
  })
})

describe('the routes', () => {
  it('refuses a bucket that is not configured, naming the handler and the buckets', async () => {
    await expect(boot({ controllers: [twin('a', 'none')], providers: [STORE] })).rejects.toThrow(
      '@RateLimit on Twin.get names a bucket that is not configured. Configured: main, each.'
    )
  })

  it('refuses an unknown bucket on a skipped route too', async () => {
    await expect(
      boot({ controllers: [twin('a', 'none', [SkipRateLimit()])], providers: [STORE] })
    ).rejects.toThrow('not configured')
  })

  it('refuses two client-route handlers that would share one count, naming both modules', async () => {
    await expect(
      boot({
        imports: [
          moduleOf('BillingModule', twin('a', 'each')),
          moduleOf('AuthModule', twin('b', 'each'))
        ],
        providers: [STORE]
      })
    ).rejects.toThrow(
      'Twin.get in BillingModule and Twin.get in AuthModule would share one count in a ' +
        'client-route bucket. Rename one or use another key.'
    )
  })

  it('keeps the handler and the configured buckets on the error', async () => {
    await expect(
      failure({ controllers: [twin('a', 'none')], providers: [STORE] })
    ).resolves.toMatchObject({ handlerKey: 'Twin.get', configured: ['main', 'each'] })
  })

  it('keeps the bucket, the handlers and the modules of a shared count on the error', async () => {
    await expect(
      failure({
        imports: [
          moduleOf('BillingModule', twin('a', 'each')),
          moduleOf('AuthModule', twin('b', 'each'))
        ],
        providers: [STORE]
      })
    ).resolves.toMatchObject({
      bucket: 'each',
      handlerKeys: ['Twin.get', 'Twin.get'],
      modules: ['BillingModule', 'AuthModule']
    })
  })

  it('refuses one handler two controller classes of one name inherit', async () => {
    class Base {
      get(): string {
        return 'base'
      }
    }
    const descriptor = Object.getOwnPropertyDescriptor(Base.prototype, 'get')!
    Get()(Base.prototype, 'get', descriptor)
    const child = (path: string): Type => {
      @Controller(path)
      @RateLimit('each')
      class Twin extends Base {}
      return Twin
    }

    await expect(
      boot({
        imports: [moduleOf('One', child('a')), moduleOf('Two', child('b'))],
        providers: [STORE]
      })
    ).rejects.toThrow('would share one count')
  })

  it('refuses two handlers of one controller that a decorator gave one name', async () => {
    @Controller('w')
    @RateLimit('each')
    class Twice {
      @Get('a')
      @Wrapped
      a(): string {
        return 'a'
      }

      @Get('b')
      @Wrapped
      b(): string {
        return 'b'
      }
    }

    await expect(boot({ controllers: [Twice], providers: [STORE] })).rejects.toThrow(
      'would share one count'
    )
  })

  it('reads only route handlers, so helpers of one name do not collide', async () => {
    const withHelper = (path: string, route: string): Type => {
      @Controller(path)
      @RateLimit('each')
      class Twin {
        helper(): string {
          return path
        }
      }
      const descriptor = { value: (): string => route, writable: true, configurable: true }
      Object.defineProperty(descriptor.value, 'name', { value: route })
      Object.defineProperty(Twin.prototype, route, descriptor)
      Get()(Twin.prototype, route, descriptor)
      return Twin
    }

    await expect(
      boot({
        imports: [moduleOf('One', withHelper('a', 'one')), moduleOf('Two', withHelper('b', 'two'))],
        providers: [STORE]
      })
    ).resolves.toBeUndefined()
  })

  it('accepts same names in a shared bucket, when one is skipped, and one class listed twice', async () => {
    const listed = twin('c', 'each')

    await expect(
      boot({
        imports: [
          moduleOf('One', twin('a', 'main')),
          moduleOf('Two', twin('b', 'main')),
          moduleOf('Three', listed),
          moduleOf('Four', listed),
          moduleOf('Five', twin('d', 'each', [SkipRateLimit()]))
        ],
        providers: [STORE]
      })
    ).resolves.toBeUndefined()
  })
})
