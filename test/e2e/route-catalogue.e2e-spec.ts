/**
 * End-to-end suite: the route catalogue of a production application.
 *
 * Layer: e2e.
 * Goal: prove that in a production runtime the catalogue is prepared from a real scan, with the
 * global prefix, URI versions, a library's security fragment and the consumer's override, while no
 * documentation route answers and no credential name is reported.
 * Mocks: none; a real Express Nest application driven with supertest, reached only through the
 * published specifiers.
 */
import { Controller, Get, Injectable, Logger, Module, Post, VersioningType } from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { BymaxCoreModule } from '@bymax-one/nest-core'
import {
  BymaxCoreAdminModule,
  prepareBymaxRouteCatalogue,
  RouteCatalogueService
} from '@bymax-one/nest-core/admin'
import type { RouteEntry } from '@bymax-one/nest-core/admin'
import {
  BymaxOpenApiContributor,
  BYMAX_OPENAPI_CONTRACT_VERSION
} from '@bymax-one/nest-core/openapi'
import type { IOpenApiContributor, OpenApiFragment } from '@bymax-one/nest-core/openapi'

@Controller({ path: 'auth', version: '1' })
class AuthController {
  @Post('login')
  login(): string {
    return 'ok'
  }

  @Post('refresh')
  refresh(): string {
    return 'ok'
  }

  @Get('me')
  me(): string {
    return 'ok'
  }

  @Get('export')
  export(): string {
    return 'ok'
  }
}

@BymaxOpenApiContributor()
@Injectable()
class AuthOpenApi implements IOpenApiContributor {
  contributeOpenApi(): OpenApiFragment {
    return {
      contractVersion: BYMAX_OPENAPI_CONTRACT_VERSION,
      components: {
        securitySchemes: {
          authCookie: { type: 'apiKey', in: 'cookie', name: 'my_access_cookie' },
          refreshCookie: { type: 'apiKey', in: 'cookie', name: 'my_refresh_cookie' }
        }
      },
      operations: {
        'AuthController.login': { security: [], summary: 'Sign in' },
        'AuthController.refresh': { security: [{ refreshCookie: [] }] }
      }
    }
  }
}

@Module({ controllers: [AuthController], providers: [AuthOpenApi] })
class LibraryModule {}

describe('route catalogue, production runtime', () => {
  const originalNodeEnv = process.env['NODE_ENV']
  let app: INestApplication

  beforeAll(async () => {
    process.env['NODE_ENV'] = 'production'
    const moduleRef = await Test.createTestingModule({
      imports: [
        BymaxCoreModule.forRoot({
          // Only what a production deployment states: nothing here makes the core scan providers.
          health: { enabled: false },
          openapi: {
            enabled: true,
            security: [{ authCookie: [] }],
            securitySchemes: { apiKey: { type: 'apiKey', in: 'header', name: 'x-my-key-header' } },
            operationSecurity: { 'GET /api/v1/auth/export': [{ apiKey: [] }] }
          }
        }),
        BymaxCoreAdminModule.forRoot({
          runtime: { service: { name: 'a', version: '1' } },
          routeCatalogue: { enabled: true }
        }),
        LibraryModule
      ]
    }).compile()
    app = moduleRef.createNestApplication()
    Logger.overrideLogger(false)
    app.setGlobalPrefix('api')
    app.enableVersioning({ type: VersioningType.URI })
    await prepareBymaxRouteCatalogue(app)
    await app.init()
  })

  afterAll(async () => {
    await app.close()
    process.env['NODE_ENV'] = originalNodeEnv
  })

  const route = (path: string): RouteEntry | undefined =>
    app
      .get(RouteCatalogueService)
      .listRoutes()
      .routes.find((entry) => entry.path === path)

  it('lists the routes with their prefix, version, contributed security and override', () => {
    expect(route('/api/v1/auth/login')).toMatchObject({
      method: 'POST',
      summary: 'Sign in',
      auth: { kind: 'public' }
    })
    expect(route('/api/v1/auth/refresh')?.auth).toEqual({
      kind: 'required',
      schemes: [{ name: 'refreshCookie', type: 'apiKey', in: 'cookie' }]
    })
    expect(route('/api/v1/auth/me')?.auth).toEqual({
      kind: 'required',
      schemes: [{ name: 'authCookie', type: 'apiKey', in: 'cookie' }]
    })
    expect(route('/api/v1/auth/export')?.auth).toEqual({
      kind: 'required',
      schemes: [{ name: 'apiKey', type: 'apiKey', in: 'header' }]
    })
  })

  it('reports no credential name and no route of a disabled feature', () => {
    const catalogue = app.get(RouteCatalogueService).listRoutes()
    const serialized = JSON.stringify(catalogue)

    expect(serialized).not.toContain('my_access_cookie')
    expect(serialized).not.toContain('my_refresh_cookie')
    expect(serialized).not.toContain('x-my-key-header')
    expect(catalogue.routes.filter((entry) => entry.path.includes('health'))).toEqual([])
    expect(catalogue.routes.filter((entry) => entry.path.includes('metrics'))).toEqual([])
  })

  it.each(['/docs', '/docs-json', '/api/docs', '/api/docs-json'])(
    'answers 404 at %s',
    async (path) => {
      await request(app.getHttpServer()).get(path).expect(404)
    }
  )

  it('serves the routes it lists', async () => {
    await request(app.getHttpServer()).get('/api/v1/auth/me').expect(200)
  })
})
