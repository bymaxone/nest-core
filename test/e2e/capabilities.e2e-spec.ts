/**
 * End-to-end suite: capability contribution and the runtime description.
 *
 * Layer: e2e.
 * Goal: prove that importing a module with a marked provider puts its public entries in the document
 * an application serves from its own route, that the route answers 304 to a matching validator, that
 * the administration module describes the same contributions, and that a broken contribution stops
 * the boot by name.
 * Mocks: none; real Nest applications driven with supertest, reached only through the published
 * specifiers.
 */
import {
  Controller,
  Get,
  Global,
  Inject,
  Injectable,
  Module,
  Req,
  Res,
  Scope
} from '@nestjs/common'
import type { INestApplication, ModuleMetadata } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { BymaxCoreModule } from '@bymax-one/nest-core'
import { applyBymaxOpenApi } from '@bymax-one/nest-core/openapi'
import { BymaxCoreAdminModule, RuntimeDescriptionService } from '@bymax-one/nest-core/admin'
import {
  BYMAX_CAPABILITY_CONTRACT_VERSION,
  BymaxCapabilityContributor,
  CapabilitiesService
} from '@bymax-one/nest-core/capabilities'
import type {
  CapabilityContribution,
  ICapabilityContributor
} from '@bymax-one/nest-core/capabilities'

const NAMES = Object.freeze(['realtime', 'realtime.history'] as const)

/** A contributor shipped by a library the application merely imports. */
@BymaxCapabilityContributor(NAMES)
@Injectable()
class RealtimeCapabilities implements ICapabilityContributor {
  contributeCapabilities(): CapabilityContribution {
    return {
      contractVersion: BYMAX_CAPABILITY_CONTRACT_VERSION,
      package: '@scope/realtime',
      version: '4.5.6',
      capabilities: [
        { name: 'realtime', isEnabled: true, isPublic: true },
        { name: 'realtime.history', isEnabled: true }
      ]
    }
  }
}

/** The library module a consuming application imports. */
@Module({ providers: [RealtimeCapabilities] })
class RealtimeModule {}

/** The public route of an application, as the README shows it. */
@Controller('capabilities')
class CapabilitiesController {
  constructor(@Inject(CapabilitiesService) private readonly capabilities: CapabilitiesService) {}

  @Get()
  read(
    @Req() incoming: { headers: Record<string, string | undefined> },
    @Res()
    response: {
      set(headers: unknown): void
      status(code: number): { end(): void }
      json(body: unknown): void
    }
  ): void {
    const headers = this.capabilities.getPublicCacheHeaders()
    response.set(headers)
    if (incoming.headers['if-none-match'] === headers.etag) {
      response.status(304).end()
      return
    }
    response.json(this.capabilities.getPublicDocument())
  }
}

const RUNTIME = { service: { name: 'shop', version: '1.2.3' } }

/** Boot an application from `metadata`. */
async function boot(metadata: ModuleMetadata): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule(metadata).compile()
  const app = moduleRef.createNestApplication({ logger: false })
  await app.init()
  return app
}

const ENABLED = { capabilities: { enabled: true, maxAgeSeconds: 60 } }

describe('capabilities', () => {
  let app: INestApplication | undefined

  afterEach(async () => {
    await app?.close()
    app = undefined
  })

  it.each([
    ['forRoot', () => BymaxCoreModule.forRoot(ENABLED)],
    ['forRootAsync', () => BymaxCoreModule.forRootAsync({ useFactory: () => ENABLED })]
  ])('serves the public document and answers 304, registered with %s', async (_title, core) => {
    app = await boot({
      imports: [core(), RealtimeModule],
      controllers: [CapabilitiesController]
    })

    const first = await request(app.getHttpServer()).get('/capabilities').expect(200)

    expect(first.body).toStrictEqual({
      contractVersion: 1,
      capabilities: { 'core.openapi': false, realtime: true }
    })
    expect(first.headers['cache-control']).toBe('public, max-age=60')
    const etag = first.headers['etag'] as string
    await request(app.getHttpServer()).get('/capabilities').set('If-None-Match', etag).expect(304)
    await request(app.getHttpServer())
      .get('/capabilities')
      .set('If-None-Match', '"other"')
      .expect(200)
  })

  it('serves an empty document and runs no contributor while disabled', async () => {
    const spy = jest.spyOn(RealtimeCapabilities.prototype, 'contributeCapabilities')
    app = await boot({
      imports: [BymaxCoreModule.forRoot(), RealtimeModule],
      controllers: [CapabilitiesController]
    })

    const response = await request(app.getHttpServer()).get('/capabilities').expect(200)

    expect(response.body).toStrictEqual({ contractVersion: 1, capabilities: {} })
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it.each([
    ['forRoot', () => BymaxCoreAdminModule.forRoot({ runtime: RUNTIME })],
    [
      'forRootAsync',
      () => BymaxCoreAdminModule.forRootAsync({ useFactory: () => ({ runtime: RUNTIME }) })
    ]
  ])('describes the deployment, registered with %s', async (_title, admin) => {
    app = await boot({
      imports: [BymaxCoreModule.forRoot(ENABLED), admin(), RealtimeModule]
    })

    const description = app.get(RuntimeDescriptionService).describeRuntime()

    expect(description.service).toStrictEqual(RUNTIME.service)
    expect(description.libraries).toStrictEqual([
      {
        package: '@scope/realtime',
        version: '4.5.6',
        capabilities: [
          { name: 'realtime', isEnabled: true, isPublic: true },
          { name: 'realtime.history', isEnabled: true, isPublic: false }
        ]
      }
    ])
  })

  it('injects the services where a global registration asked for it', async () => {
    @Injectable()
    class Reader {
      constructor(@Inject(RuntimeDescriptionService) readonly runtime: RuntimeDescriptionService) {}
    }
    @Module({ providers: [Reader], exports: [Reader] })
    class FeatureModule {}
    @Global()
    @Module({
      imports: [
        BymaxCoreAdminModule.forRootAsync({
          isGlobal: true,
          useFactory: () => ({ runtime: RUNTIME })
        })
      ]
    })
    class Wiring {}

    app = await boot({ imports: [BymaxCoreModule.forRoot(), Wiring, FeatureModule] })

    expect(app.get(Reader).runtime.describeRuntime().service.name).toBe('shop')
  })

  it('stops the boot when an option of the administration module is malformed', async () => {
    await expect(
      boot({
        imports: [
          BymaxCoreModule.forRoot(),
          BymaxCoreAdminModule.forRootAsync({
            useFactory: () => ({ runtime: { service: { name: '', version: '1' } } })
          })
        ]
      })
    ).rejects.toThrow('[BymaxCoreAdminModule] ')
  })

  it('stops the boot by name when a contributor is not a singleton', async () => {
    @BymaxCapabilityContributor(['app.scoped'])
    @Injectable({ scope: Scope.TRANSIENT })
    class ScopedCapabilities {}

    await expect(
      boot({ imports: [BymaxCoreModule.forRoot(ENABLED)], providers: [ScopedCapabilities] })
    ).rejects.toMatchObject({ provider: 'ScopedCapabilities' })
  })

  it('stops the boot when two contributors claim one name', async () => {
    @BymaxCapabilityContributor(NAMES)
    @Injectable()
    class CopiedCapabilities extends RealtimeCapabilities {}

    await expect(
      boot({
        imports: [BymaxCoreModule.forRoot(ENABLED), RealtimeModule],
        providers: [CopiedCapabilities]
      })
    ).rejects.toMatchObject({
      claimed: 'realtime',
      contributors: ['CopiedCapabilities', 'RealtimeCapabilities']
    })
  })

  describe('core.openapi', () => {
    const DOCUMENTED = { ...ENABLED, openapi: { enabled: true }, environment: 'test' }
    const previous = process.env['NODE_ENV']

    afterEach(() => {
      process.env['NODE_ENV'] = previous
    })

    /** What the public document and the description say about the OpenAPI document. */
    function reported(running: INestApplication): unknown {
      const description = running.get(RuntimeDescriptionService).describeRuntime()
      return [
        running.get(CapabilitiesService).getPublicDocument().capabilities['core.openapi'],
        description.features.isOpenApiServed,
        description.core.capabilities.find(({ name }) => name === 'core.openapi')?.isEnabled
      ]
    }

    /** An application with the document enabled, initialized but not asked to mount it. */
    async function documented(register: 'forRoot' | 'forRootAsync'): Promise<INestApplication> {
      const core =
        register === 'forRoot'
          ? BymaxCoreModule.forRoot(DOCUMENTED)
          : BymaxCoreModule.forRootAsync({ useFactory: () => DOCUMENTED })
      const moduleRef = await Test.createTestingModule({
        imports: [core, BymaxCoreAdminModule.forRoot({ runtime: RUNTIME })]
      }).compile()
      return moduleRef.createNestApplication({ logger: false })
    }

    it.each(['forRoot', 'forRootAsync'] as const)(
      'is off while the document was not mounted and on once it was, with %s',
      async (register) => {
        app = await documented(register)
        const capabilities = app.get(CapabilitiesService)
        const before = capabilities.getPublicCacheHeaders().etag

        expect(reported(app)).toEqual([false, false, false])

        await applyBymaxOpenApi(app)
        await app.init()

        expect(reported(app)).toEqual([true, true, true])
        expect(capabilities.getPublicCacheHeaders().etag).not.toBe(before)
      }
    )

    it('stays off in production, whatever applyBymaxOpenApi is asked', async () => {
      process.env['NODE_ENV'] = 'production'
      app = await documented('forRoot')

      await applyBymaxOpenApi(app)
      await app.init()

      expect(reported(app)).toEqual([false, false, false])
    })
  })
})
