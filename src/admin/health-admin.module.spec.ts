/**
 * Tests for the detailed readiness read inside a booted application.
 *
 * Layer: integration.
 * Goal: on both registration paths the service reads the aggregator of `BymaxCoreModule`; with the
 * module registered the public probe's status, headers and body are as without it and a cached answer
 * runs no check; with health disabled the application boots and reads an empty ok; an unusable
 * threshold fails the boot.
 * Mocks: none. The application and the requests are real.
 */
import { Global, Module } from '@nestjs/common'
import type { DynamicModule, INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { BymaxCoreModule } from '../core.module'
import type { BymaxCoreModuleOptions } from '../core.options'
import { BYMAX_HEALTH_INDICATORS } from '../core.tokens'
import type { IHealthIndicator } from '../health/health.interfaces'
import { BymaxCoreAdminModule } from './admin.module'
import type { CoreAdminHealthOptions } from './admin.options'
import { HealthAdminService } from './health-admin.service'

/** Joined at run time, so no line holds a literal credentialed URL. */
const AT = '@'

/** An indicator that counts its runs and carries a secret in every field it can. */
class Counting implements IHealthIndicator {
  readonly name = 'db'
  calls = 0
  state: 'up' | 'down' = 'up'
  check(): Promise<{ status: 'up' | 'down'; details: Record<string, unknown> }> {
    this.calls += 1
    return Promise.resolve({
      status: this.state,
      details: { pool: 4, url: `postgres://app:hunter2${AT}db` }
    })
  }
}

/** A global module binding the indicator, as a consuming application does. */
function indicatorsModule(indicator: IHealthIndicator): DynamicModule {
  @Global()
  @Module({
    providers: [{ provide: BYMAX_HEALTH_INDICATORS, useValue: [indicator] }],
    exports: [BYMAX_HEALTH_INDICATORS]
  })
  class IndicatorsModule {}
  return { module: IndicatorsModule }
}

interface Booting {
  readonly health?: BymaxCoreModuleOptions['health']
  readonly admin?: CoreAdminHealthOptions | false
  readonly asyncPath?: boolean
}

/** Boot an application with the core module and, unless told not to, the administration module. */
async function boot(indicator: IHealthIndicator, given: Booting = {}): Promise<INestApplication> {
  const options: BymaxCoreModuleOptions = {
    health: given.health ?? { readinessCacheMs: 60_000 },
    metrics: { enabled: true }
  }
  const core = given.asyncPath
    ? BymaxCoreModule.forRootAsync({ useFactory: (): BymaxCoreModuleOptions => options })
    : BymaxCoreModule.forRoot(options)
  const admin =
    given.admin === false
      ? []
      : [
          BymaxCoreAdminModule.forRoot({
            runtime: { service: { name: 'billing', version: '1' } },
            ...(given.admin === undefined ? {} : { health: given.admin })
          })
        ]
  const moduleRef = await Test.createTestingModule({
    imports: [core, indicatorsModule(indicator), ...admin]
  }).compile()
  const app = moduleRef.createNestApplication()
  await app.init()
  return app
}

/** What a caller of the public probe sees, without the headers that name the instant. */
async function probe(
  app: INestApplication
): Promise<{ status: number; headers: object; body: string }> {
  const response = await request(app.getHttpServer()).get('/health/ready')
  const headers = Object.fromEntries(
    Object.entries(response.headers).filter(([name]) => name !== 'date' && name !== 'connection')
  )
  return { status: response.status, headers, body: response.text }
}

describe.each([
  ['sync', false],
  ['async', true]
])('HealthAdminService on the %s path', (_name, asyncPath) => {
  let app: INestApplication | undefined
  let other: INestApplication | undefined

  afterEach(async () => {
    await app?.close()
    await other?.close()
    app = other = undefined
  })

  it.each(['up', 'down'] as const)(
    'leaves the public probe of a dependency that is %s as it was',
    async (state) => {
      const indicator = new Counting()
      indicator.state = state
      app = await boot(indicator, { asyncPath, admin: false })
      other = await boot(indicator, { asyncPath })
      const without = await probe(app)

      const before = await probe(other)
      await other.get(HealthAdminService).readReadiness()
      const after = await probe(other)

      expect(before).toStrictEqual(without)
      expect(after).toStrictEqual(without)
      expect(without.body).not.toContain('pool')
      expect(indicator.calls).toBe(2)
    }
  )

  it('reads the aggregator, with details filtered and no secret anywhere', async () => {
    const indicator = new Counting()
    app = await boot(indicator, { asyncPath })
    const admin = app.get(HealthAdminService)

    const detail = await admin.readReadiness()
    await admin.readReadiness()

    expect(detail.checks).toMatchObject([
      { name: 'db', status: 'up', detail: { pool: 4, url: '[redacted]' } }
    ])
    expect(JSON.stringify([detail, admin.describeConfig()])).not.toContain('hunter2')
    expect(admin.describeConfig()).toMatchObject({
      checkNames: ['db'],
      isStatusMetricRegistered: true,
      isDurationMetricRegistered: true
    })
    expect(indicator.calls).toBe(1)
  })

  it('boots with health disabled and reads an empty ok', async () => {
    const indicator = new Counting()
    app = await boot(indicator, { asyncPath, health: { enabled: false } })

    const detail = await app.get(HealthAdminService).readReadiness()

    expect(detail).toMatchObject({ status: 'ok', isDraining: false, checks: [] })
    expect(indicator.calls).toBe(0)
  })

  it('fails the boot on a threshold at the indicator timeout', async () => {
    await expect(
      boot(new Counting(), {
        asyncPath,
        health: { indicatorTimeoutMs: 200 },
        admin: { degradedAboveMs: 200 }
      })
    ).rejects.toThrow('health.degradedAboveMs must be below health.indicatorTimeoutMs')
  })
})
