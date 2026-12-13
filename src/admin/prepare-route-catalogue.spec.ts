/**
 * Unit tests for the bootstrap helper of the route catalogue.
 *
 * Layer: unit.
 * Goal: prove when a catalogue is held, what each refusal and skip says, and that a failed build
 * leaves no catalogue and reports the capability off.
 * Mocks: `jest.doMock('@nestjs/swagger')` for an absent or failing peer.
 */
import { Controller, Get, Injectable, ModuleMetadata } from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { BymaxCoreModule } from '../core.module'
import type { BymaxCoreModuleOptions } from '../core.options'
import { BymaxOpenApiContributor } from '../openapi/openapi.contract'
import { BymaxCoreAdminModule } from './admin.module'
import type { CoreAdminRouteCatalogueOptions } from './admin.options'
import { prepareBymaxRouteCatalogue } from './prepare-route-catalogue'
import { RouteCatalogueService } from './route-catalogue.service'
import { RuntimeDescriptionService } from './runtime-description.service'

@Controller('items')
class ItemsController {
  @Get()
  list(): string {
    return 'ok'
  }
}

const adminModule = (routeCatalogue: CoreAdminRouteCatalogueOptions = { enabled: true }) =>
  BymaxCoreAdminModule.forRoot({
    runtime: { service: { name: 'a', version: '1' } },
    routeCatalogue
  })

let app: INestApplication | undefined

async function boot(
  imports: NonNullable<ModuleMetadata['imports']>,
  providers: NonNullable<ModuleMetadata['providers']> = []
): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports,
    providers,
    controllers: [ItemsController]
  }).compile()
  app = moduleRef.createNestApplication()
  return app
}

const core = (options: BymaxCoreModuleOptions = {}) => BymaxCoreModule.forRoot(options)

const catalogueCapability = (booted: INestApplication): boolean | undefined =>
  booted
    .get(RuntimeDescriptionService)
    .describeRuntime()
    .core.capabilities.find(({ name }) => name === 'core.routeCatalogue')?.isEnabled

afterEach(async () => {
  await app?.close()
  app = undefined
  jest.dontMock('@nestjs/swagger')
})

describe('prepareBymaxRouteCatalogue', () => {
  it('holds the routes and reports the capability on', async () => {
    const booted = await boot([core(), adminModule()])

    expect(catalogueCapability(booted)).toBe(false)
    await expect(prepareBymaxRouteCatalogue(booted)).resolves.toStrictEqual({
      prepared: true,
      routeCount: expect.any(Number) as number
    })
    const service = booted.get(RouteCatalogueService)
    expect(service.listRoutes().routes.map(({ path }) => path)).toContain('/items')
    expect(service.describeConfig().isPrepared).toBe(true)
    expect(catalogueCapability(booted)).toBe(true)
  })

  it('counts what it holds, not what the document has', async () => {
    const booted = await boot([core(), adminModule({ enabled: true, maxRoutes: 1 })])

    await expect(prepareBymaxRouteCatalogue(booted)).resolves.toStrictEqual({
      prepared: true,
      routeCount: 1
    })
    expect(booted.get(RouteCatalogueService).listRoutes().isComplete).toBe(false)
  })

  it('skips without throwing while disabled', async () => {
    const booted = await boot([core(), adminModule({})])

    await expect(prepareBymaxRouteCatalogue(booted)).resolves.toStrictEqual({
      prepared: false,
      reason: 'disabled'
    })
    expect(booted.get(RouteCatalogueService).listRoutes().routes).toEqual([])
    expect(catalogueCapability(booted)).toBe(false)
  })

  it('names the administration module when it is not registered', async () => {
    const booted = await boot([core()])

    await expect(prepareBymaxRouteCatalogue(booted)).rejects.toThrow(
      /^\[BymaxCoreAdminModule\] prepareBymaxRouteCatalogue found no BymaxCoreAdminModule/
    )
  })

  it('throws what the build throws and holds no catalogue', async () => {
    @BymaxOpenApiContributor()
    @Injectable()
    class Broken {
      broken = false

      contributeOpenApi() {
        if (this.broken) throw new Error('contributor failed')
        return { contractVersion: 1 as const }
      }
    }
    const booted = await boot([core(), adminModule()], [Broken])
    await prepareBymaxRouteCatalogue(booted)
    booted.get(Broken).broken = true

    await expect(prepareBymaxRouteCatalogue(booted)).rejects.toThrow(/contributor failed/)
    expect(booted.get(RouteCatalogueService).describeConfig().isPrepared).toBe(false)
    expect(booted.get(RouteCatalogueService).listRoutes().routes).toEqual([])
    expect(catalogueCapability(booted)).toBe(false)
  })

  it.each([
    [
      'a stale operationSecurity key',
      { operationSecurity: { 'GET /gone': [] } },
      /operationSecurity addresses 1 operation/
    ],
    [
      'a requirement naming no scheme',
      { security: [{ ghost: [] }] },
      /names 1 scheme\(s\) that the document does not define/
    ]
  ])('refuses %s as the mount does', async (_name, openapi, message) => {
    const booted = await boot([core({ openapi }), adminModule()])

    await expect(prepareBymaxRouteCatalogue(booted)).rejects.toThrow(message)
  })

  it('answers peer-missing without throwing', async () => {
    const booted = await boot([core(), adminModule()])
    jest.doMock('@nestjs/swagger', () => {
      throw Object.assign(new Error('Cannot find module'), { code: 'ERR_MODULE_NOT_FOUND' })
    })

    await expect(prepareBymaxRouteCatalogue(booted)).resolves.toStrictEqual({
      prepared: false,
      reason: 'peer-missing'
    })
    expect(booted.get(RouteCatalogueService).describeConfig().isPrepared).toBe(false)
  })

  it('passes on a failure from inside the peer', async () => {
    const booted = await boot([core(), adminModule()])
    jest.doMock('@nestjs/swagger', () => {
      throw new Error('boom inside the peer')
    })

    await expect(prepareBymaxRouteCatalogue(booted)).rejects.toThrow(/boom inside the peer/)
  })
})
