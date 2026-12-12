/**
 * Unit tests for the record of the mounted document.
 *
 * Layer: unit.
 * Goal: prove the helper still mounts the document in an application that binds the
 * options and no served state.
 * Mocks: none — the real `@nestjs/swagger` runs against a real Nest application.
 * `NODE_ENV` is set per test and restored.
 */
import { Module } from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { DiscoveryModule, NestFactory } from '@nestjs/core'
import { Test } from '@nestjs/testing'

import { normalizeCoreOptions } from '../core.options'
import { BYMAX_CORE_OPTIONS } from '../core.tokens'
import { ExampleController } from './__tests__/bootstrap.harness'
import { applyBymaxOpenApi } from './openapi.bootstrap'

describe('OpenApiServedState', () => {
  const originalNodeEnv = process.env['NODE_ENV']
  let app: INestApplication | undefined

  afterEach(async () => {
    await app?.close()
    app = undefined
    process.env['NODE_ENV'] = originalNodeEnv
  })

  // The options alone are enough to serve the document; recording the mount is extra.
  it('mounts the document where the options were bound without the core module', async () => {
    process.env['NODE_ENV'] = 'development'
    const provider = {
      provide: BYMAX_CORE_OPTIONS,
      useValue: normalizeCoreOptions({ openapi: { enabled: true } })
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [ExampleController],
      providers: [provider]
    }).compile()
    app = moduleRef.createNestApplication({ logger: false })

    await expect(applyBymaxOpenApi(app)).resolves.toMatchObject({ mounted: true })
  })

  // A `NestFactory` application ends the process on a lookup of an unbound token; a testing
  // application throws instead, so only this shape shows it.
  it('mounts the document on a NestFactory application holding no served state', async () => {
    process.env['NODE_ENV'] = 'development'
    class HandBoundModule {}
    Module({
      imports: [DiscoveryModule],
      controllers: [ExampleController],
      providers: [
        {
          provide: BYMAX_CORE_OPTIONS,
          useValue: normalizeCoreOptions({ openapi: { enabled: true } })
        }
      ]
    })(HandBoundModule)
    app = await NestFactory.create(HandBoundModule, { logger: false })

    await expect(applyBymaxOpenApi(app)).resolves.toMatchObject({ mounted: true })
  })
})
