/**
 * Integration tests for what `BymaxRateLimitModule` refuses at boot.
 *
 * Layer: integration.
 * Goal: an enabled limiter with no usable store, a port it cannot use, a route naming an unknown
 * bucket and two routes that would share one count all stop the boot, naming what to change.
 * Mocks: none; real Nest containers.
 */
import { Controller, Get, Injectable, Module, Scope } from '@nestjs/common'
import type { ModuleMetadata, Provider, Type } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { RateLimit, SkipRateLimit } from './rate-limit.decorators'
import { InMemoryRateLimitStore } from './rate-limit.memory-store'
import { BymaxRateLimitModule } from './rate-limit.module'
import { BYMAX_RATE_LIMIT_IDENTITY, BYMAX_RATE_LIMIT_STORE } from './rate-limit.tokens'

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
