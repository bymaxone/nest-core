/**
 * Integration tests for the metrics administration module: both registration forms, the global
 * flag, the boot failure on a bad option, and the error a controller of the host raises reaching
 * the client through core's envelope filter with its dotted code unchanged.
 * @layer integration
 */
import { Controller, Get, Inject, Module } from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { BymaxCoreModule } from '../core.module'
import { MetricsAdminModule } from './metrics-admin.module'
import { MetricsAdminConfigError } from './metrics-admin.error'
import { BYMAX_METRICS_ADMIN_OPTIONS } from './metrics-admin.tokens'
import { MetricsCatalogueService } from './metrics-catalogue.service'
import { MetricsSeriesService } from './metrics-series.service'
import { fakeFetch } from './__tests__/fake-store'

const T0 = 1_700_000_000_000

@Controller('probe')
class ProbeController {
  constructor(@Inject(MetricsSeriesService) private readonly series: MetricsSeriesService) {}

  @Get('series')
  read(): Promise<unknown> {
    return this.series.querySeries({
      metric: 'process_cpu_seconds_total',
      from: T0,
      to: T0 + 60_000,
      stepSeconds: 15
    })
  }

  @Get('bad')
  bad(): Promise<unknown> {
    return this.series.querySeries({ metric: 'nope', from: T0, to: T0 + 60_000, stepSeconds: 15 })
  }

  @Get('wide')
  wide(): Promise<unknown> {
    return this.series.querySeries({
      metric: 'process_cpu_seconds_total',
      from: T0,
      to: T0 + 10 * 86_400_000,
      stepSeconds: 900
    })
  }
}

async function boot(
  admin: ReturnType<typeof MetricsAdminModule.forRoot>,
  answer: Parameters<typeof fakeFetch>[0]
): Promise<{ app: INestApplication; seen: ReturnType<typeof fakeFetch>['seen'] }> {
  void answer
  @Module({
    imports: [BymaxCoreModule.forRoot({ metrics: { enabled: true } }), admin],
    controllers: [ProbeController]
  })
  class Host {}
  const compiled = await Test.createTestingModule({ imports: [Host] }).compile()
  const app = compiled.createNestApplication({ logger: false })
  await app.init()
  return { app, seen: [] }
}

describe('MetricsAdminModule through core envelope filter', () => {
  let app: INestApplication | undefined
  afterEach(async () => {
    await app?.close()
    app = undefined
  })

  const withStore = async (
    status: number,
    body = ''
  ): Promise<{ seen: ReturnType<typeof fakeFetch>['seen'] }> => {
    const { fetch: fake, seen } = fakeFetch(() => new Response(body, { status }))
    const booted = await boot(
      MetricsAdminModule.forRoot({ storeUrl: 'http://prom.internal:9090', fetch: fake }),
      () => new Response()
    )
    app = booted.app
    return { seen }
  }

  it.each([
    [400, 503],
    [422, 503],
    [500, 503]
  ])(
    'answers a store %i with 503 core.store_unavailable and nothing of the store',
    async (status) => {
      await withStore(status, 'secret-body')
      const response = await request(app?.getHttpServer()).get('/probe/series')
      expect(response.status).toBe(503)
      expect(JSON.stringify(response.body)).toContain('core.store_unavailable')
      expect(response.text).not.toContain('secret-body')
      expect(response.text).not.toContain('prom.internal')
    }
  )

  it('passes a dotted invalid_query code through unchanged', async () => {
    const { seen } = await withStore(200, '{}')
    const response = await request(app?.getHttpServer()).get('/probe/bad')
    expect(response.status).toBe(400)
    expect(JSON.stringify(response.body)).toContain('core.invalid_query')
    expect(seen).toHaveLength(0)
  })

  it('passes limit_exceeded through unchanged, again without a request to the store', async () => {
    const { seen } = await withStore(200, '{}')
    const response = await request(app?.getHttpServer()).get('/probe/wide')
    expect(response.status).toBe(400)
    expect(JSON.stringify(response.body)).toContain('core.limit_exceeded')
    expect(seen).toHaveLength(0)
  })

  it('passes not_configured through unchanged when no store URL is set', async () => {
    const booted = await boot(MetricsAdminModule.forRoot(), () => new Response())
    app = booted.app
    const response = await request(app.getHttpServer()).get('/probe/series')
    expect(response.status).toBe(503)
    expect(JSON.stringify(response.body)).toContain('core.not_configured')
  })

  it('serves the series of a real registry over a fake store', async () => {
    const body = JSON.stringify({
      status: 'success',
      data: { resultType: 'matrix', result: [{ metric: {}, values: [[1_700_000_000, '0.5']] }] }
    })
    await withStore(200, body)
    const response = await request(app?.getHttpServer()).get('/probe/series')
    expect(response.status).toBe(200)
    expect(response.body).toMatchObject({ unit: 'cores', isComplete: true })
  })
})

describe('MetricsAdminModule registration', () => {
  it('forRoot is not global by default, and exports the options token and both services', () => {
    const dynamic = MetricsAdminModule.forRoot({})
    expect(dynamic.global).toBe(false)
    expect(dynamic.exports).toEqual([
      BYMAX_METRICS_ADMIN_OPTIONS,
      MetricsCatalogueService,
      MetricsSeriesService
    ])
    expect(MetricsAdminModule.forRoot({ isGlobal: true }).global).toBe(true)
  })

  it('forRoot refuses a malformed option while the module is built', () => {
    expect(() => MetricsAdminModule.forRoot({ storeUrl: 'ftp://x' })).toThrow(
      MetricsAdminConfigError
    )
  })

  it('forRootAsync builds the options from the factory, and validates them', async () => {
    @Module({
      imports: [
        BymaxCoreModule.forRoot({ metrics: { enabled: true } }),
        MetricsAdminModule.forRootAsync({
          useFactory: () => ({ storeUrl: 'http://prom.test:9090/' })
        })
      ]
    })
    class Host {}
    const compiled = await Test.createTestingModule({ imports: [Host] }).compile()
    const options = compiled.get<{ storeUrl: string }>(BYMAX_METRICS_ADMIN_OPTIONS, {
      strict: false
    })
    expect(options.storeUrl).toBe('http://prom.test:9090')

    @Module({
      imports: [
        BymaxCoreModule.forRoot({ metrics: { enabled: true } }),
        MetricsAdminModule.forRootAsync({ useFactory: () => ({ timeoutMs: -1 }) })
      ]
    })
    class Bad {}
    await expect(Test.createTestingModule({ imports: [Bad] }).compile()).rejects.toBeInstanceOf(
      MetricsAdminConfigError
    )
  })

  it('forRootAsync hands a provider of an imported module to the options factory', async () => {
    const STORE_URL = 'METRICS_ADMIN_TEST_STORE_URL'
    @Module({
      providers: [{ provide: STORE_URL, useValue: 'http://injected.test:9090' }],
      exports: [STORE_URL]
    })
    class UrlModule {}
    @Module({
      imports: [
        BymaxCoreModule.forRoot({ metrics: { enabled: true } }),
        MetricsAdminModule.forRootAsync({
          imports: [UrlModule],
          inject: [STORE_URL],
          useFactory: (storeUrl: string) => ({ storeUrl })
        })
      ]
    })
    class Host {}
    const compiled = await Test.createTestingModule({ imports: [Host] }).compile()
    const options = compiled.get<{ storeUrl: string }>(BYMAX_METRICS_ADMIN_OPTIONS, {
      strict: false
    })
    expect(options.storeUrl).toBe('http://injected.test:9090')
  })

  it('forRootAsync is global only when isGlobal is set', () => {
    const global = MetricsAdminModule.forRootAsync({ useFactory: () => ({}), isGlobal: true })
    expect(global.global).toBe(true)
    expect(MetricsAdminModule.forRootAsync({ useFactory: () => ({}) }).global).toBe(false)
  })

  it('forRootAsync exports the options token and both services to a module that imports it', async () => {
    expect(MetricsAdminModule.forRootAsync({ useFactory: () => ({}) }).exports).toEqual([
      BYMAX_METRICS_ADMIN_OPTIONS,
      MetricsCatalogueService,
      MetricsSeriesService
    ])
    @Module({
      imports: [
        BymaxCoreModule.forRoot({ metrics: { enabled: true } }),
        MetricsAdminModule.forRootAsync({ useFactory: () => ({}) })
      ],
      controllers: [ProbeController]
    })
    class Host {}
    const compiled = await Test.createTestingModule({ imports: [Host] }).compile()
    expect(compiled.get(ProbeController)).toBeInstanceOf(ProbeController)
  })
})
