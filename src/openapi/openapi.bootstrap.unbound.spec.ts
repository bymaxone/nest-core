/**
 * Unit tests for `applyBymaxOpenApi` on applications that do not bind everything it reads.
 *
 * Layer: unit.
 * Goal: prove a missing binding is answered, by the guidance or by a document mounted without what
 * it would have added, and never by the end of the process.
 * Mocks: none — the real `@nestjs/swagger` runs against a real Nest application. `NODE_ENV` is set
 * per test and restored.
 */
import { Module } from '@nestjs/common'
import type { INestApplication, ModuleMetadata, Type } from '@nestjs/common'
import { DiscoveryModule, NestFactory } from '@nestjs/core'
import { Test } from '@nestjs/testing'

import { normalizeCoreOptions } from '../core.options'
import type { ResolvedCoreOptions } from '../core.options'
import { BYMAX_CORE_OPTIONS } from '../core.tokens'
import { ExampleController } from './__tests__/bootstrap.harness'
import { applyBymaxOpenApi } from './openapi.bootstrap'

/** The resolved options bound by hand, as an application without the core module binds them. */
const OPTIONS_BY_HAND = {
  provide: BYMAX_CORE_OPTIONS,
  useValue: normalizeCoreOptions({ openapi: { enabled: true } })
}

/** A root module holding `metadata`. */
function rootModule(metadata: ModuleMetadata): Type<unknown> {
  class RootModule {}
  Module(metadata)(RootModule)
  return RootModule
}

describe('applyBymaxOpenApi with a binding missing', () => {
  const originalNodeEnv = process.env['NODE_ENV']
  let app: INestApplication | undefined

  beforeEach(() => {
    process.env['NODE_ENV'] = 'development'
  })

  afterEach(async () => {
    await app?.close()
    app = undefined
    process.env['NODE_ENV'] = originalNodeEnv
  })

  // The options alone are enough to serve the document; recording the mount is extra.
  it('mounts the document where the options were bound without the core module', async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [ExampleController],
      providers: [OPTIONS_BY_HAND]
    }).compile()
    app = moduleRef.createNestApplication({ logger: false })

    await expect(applyBymaxOpenApi(app)).resolves.toMatchObject({ mounted: true })
  })

  // A `NestFactory` application ends the process on a lookup of an unbound token; a testing
  // application throws instead, so only this shape shows it.
  it.each([
    ['no served state', [DiscoveryModule]],
    ['no served state and no discovery', []]
  ])('mounts the document on a NestFactory application holding %s', async (_name, imports) => {
    app = await NestFactory.create(
      rootModule({ imports, controllers: [ExampleController], providers: [OPTIONS_BY_HAND] }),
      { logger: false }
    )

    await expect(applyBymaxOpenApi(app)).resolves.toEqual({
      mounted: true,
      path: 'docs',
      discarded: []
    })
  })

  // Two modules may bind the options; the one read is the one `app.get` answers with.
  it('reads the last binding where the options are bound twice', async () => {
    const bound = (path: string): Type<unknown> =>
      rootModule({
        providers: [
          {
            provide: BYMAX_CORE_OPTIONS,
            useValue: normalizeCoreOptions({ openapi: { enabled: true, path } })
          }
        ]
      })
    app = await NestFactory.create(rootModule({ imports: [bound('first'), bound('last')] }), {
      logger: false
    })

    const answered = app.get<ResolvedCoreOptions>(BYMAX_CORE_OPTIONS).openapi.path

    await expect(applyBymaxOpenApi(app)).resolves.toMatchObject({ path: answered })
  })

  // Without the options there is nothing to read, and the caller is told what to register.
  it('rejects with the guidance on a NestFactory application holding no options', async () => {
    app = await NestFactory.create(rootModule({}), { logger: false })

    await expect(applyBymaxOpenApi(app)).rejects.toThrow(
      '[BymaxCoreModule] applyBymaxOpenApi could not resolve BYMAX_CORE_OPTIONS'
    )
  })
})
