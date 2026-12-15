/**
 * Tests for the audited refresh of readiness.
 *
 * Layer: unit and integration.
 * Goal: a refresh runs the checks whatever the cache holds and feeds it; concurrent callers share one
 * run and are each recorded; no sink or no `requested` record means no check runs.
 * Mocks: the real aggregator with hand-built indicators and a recording sink; the integration cases
 * boot a real application.
 */
import { Global, HttpException, Logger, Module } from '@nestjs/common'
import type { DynamicModule, INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'

import { HandClock, TimedIndicator } from '../__tests__/health-clock.harness'
import { replaceConstructor, restorePromise } from '../__tests__/promise-forgery.harness'
import { BymaxCoreModule } from '../core.module'
import { normalizeCoreOptions } from '../core.options'
import type { BymaxCoreModuleOptions } from '../core.options'
import { BYMAX_HEALTH_INDICATORS } from '../core.tokens'
import type { IHealthIndicator } from '../health/health.interfaces'
import { HealthService } from '../health/health.service'
import type { AdminAuditEvent, IAdminAuditSink } from './admin-audit'
import {
  BYMAX_ADMIN_AUDIT_FAILED,
  BYMAX_ADMIN_AUDIT_UNAVAILABLE,
  BYMAX_READINESS_UNAVAILABLE
} from './admin.errors'
import { BymaxCoreAdminModule } from './admin.module'
import { resolveCoreAdminOptions } from './admin.options'
import { BYMAX_ADMIN_AUDIT_SINK } from './admin.tokens'
import { HealthAdminService } from './health-admin.service'

const ACTOR = { id: 'admin-1' }

const RUNTIME = { service: { name: 'billing', version: '1' } }

/** A sink that records what it is handed. */
class Sink implements IAdminAuditSink {
  readonly events: AdminAuditEvent[] = []

  record(event: AdminAuditEvent): void {
    this.events.push(event)
  }

  outcomes(): string[] {
    return this.events.map((event) => event.outcome)
  }
}

/** The admin service over a real aggregator. */
function adminOf(
  indicators: IHealthIndicator[],
  sink: IAdminAuditSink | undefined,
  core: NonNullable<BymaxCoreModuleOptions['health']> = {},
  auditTimeoutMs?: number
): { admin: HealthAdminService; health: HealthService } {
  const options = normalizeCoreOptions({ health: { readinessCacheMs: 60_000, ...core } })
  const health = new HealthService(indicators, options)
  const resolved = resolveCoreAdminOptions({
    runtime: RUNTIME,
    ...(auditTimeoutMs === undefined ? {} : { auditTimeoutMs })
  })
  return { admin: new HealthAdminService(resolved, options, health, sink), health }
}

/** The status and code of what `work` rejected with. */
async function refusalOf(work: Promise<unknown>): Promise<unknown> {
  const error = await work.then(
    () => 'resolved',
    (cause: unknown) => cause
  )
  if (!(error instanceof HttpException)) return error
  return [error.getStatus(), (error.getResponse() as { code: string }).code]
}

describe('HealthAdminService.refreshReadiness', () => {
  let db: TimedIndicator
  let sink: Sink

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    db = new TimedIndicator('db', new HandClock())
    sink = new Sink()
  })

  afterEach(() => {
    jest.useRealTimers()
    restorePromise()
    jest.restoreAllMocks()
  })

  it('runs the checks past a cached answer and leaves the new one for the probe', async () => {
    const { admin, health } = adminOf([db], sink)
    await health.checkReadiness()
    db.answer = () => ({ status: 'down' })

    const detail = await admin.refreshReadiness({ actor: ACTOR })

    expect(db.calls).toBe(2)
    expect(detail.status).toBe('error')
    expect((await health.checkReadiness()).status).toBe('error')
    expect(db.calls).toBe(2)
    expect(sink.events.map((event) => [event.action, event.target, event.outcome])).toStrictEqual([
      ['core.readiness.refresh', {}, 'requested'],
      ['core.readiness.refresh', {}, 'succeeded']
    ])
  })

  it('shares one run between callers and a probe, and records each caller', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let calls = 0
    const slow: IHealthIndicator = {
      name: 'db',
      check: async () => {
        calls += 1
        await gate
        return { status: 'up' }
      }
    }
    const { admin, health } = adminOf([slow], sink)
    const probe = health.checkReadiness()
    const one = admin.refreshReadiness({ actor: { id: 'one' } })
    const two = admin.refreshReadiness({ actor: { id: 'two' } })
    await new Promise((resolve) => setImmediate(resolve))
    release()

    await Promise.all([probe, one, two])

    expect(calls).toBe(1)
    expect(sink.events.map((event) => `${event.actor.id}:${event.outcome}`).sort()).toStrictEqual([
      'one:requested',
      'one:succeeded',
      'two:requested',
      'two:succeeded'
    ])
  })

  it('refuses while the process drains, runs nothing and records failed', async () => {
    const { admin, health } = adminOf([db], sink)
    await health.readObservations()
    health.beforeApplicationShutdown()

    const error = await admin.refreshReadiness({ actor: ACTOR }).catch((cause: unknown) => cause)

    expect((error as HttpException).getStatus()).toBe(503)
    expect((error as HttpException).getResponse()).toStrictEqual({
      code: BYMAX_READINESS_UNAVAILABLE,
      message: 'Readiness was not refreshed: the process is draining'
    })
    expect(db.calls).toBe(1)
    expect(sink.outcomes()).toStrictEqual(['requested', 'failed'])
  })

  it('refuses a run the drain began in, and records failed', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let calls = 0
    const slow: IHealthIndicator = {
      name: 'db',
      check: async () => {
        calls += 1
        await gate
        return { status: 'up' }
      }
    }
    const { admin, health } = adminOf([slow], sink)

    const answer = refusalOf(admin.refreshReadiness({ actor: ACTOR }))
    await new Promise((resolve) => setImmediate(resolve))
    health.beforeApplicationShutdown()
    release()

    expect(await answer).toStrictEqual([503, BYMAX_READINESS_UNAVAILABLE])
    expect(calls).toBe(1)
    expect(sink.outcomes()).toStrictEqual(['requested', 'failed'])
  })

  it('vouches for no observation of a draining aggregator under a replaced built-in', async () => {
    const { health } = adminOf([db], sink)
    await health.readObservations()
    health.beforeApplicationShutdown()
    replaceConstructor()
    const refreshed = health.refreshObservations()
    restorePromise()

    await expect(refreshed).resolves.toBeUndefined()
  })

  it('is audited and answers an empty ok with health disabled', async () => {
    const options = normalizeCoreOptions({ health: { enabled: false } })
    const resolved = resolveCoreAdminOptions({ runtime: RUNTIME })
    const admin = new HealthAdminService(resolved, options, undefined, sink)

    const detail = await admin.refreshReadiness({ actor: ACTOR })

    expect([detail.status, detail.checks]).toStrictEqual(['ok', []])
    expect(sink.outcomes()).toStrictEqual(['requested', 'succeeded'])
  })

  it('refuses without a sink and runs no check', async () => {
    const { admin } = adminOf([db], undefined)

    expect(await refusalOf(admin.refreshReadiness({ actor: ACTOR }))).toStrictEqual([
      503,
      BYMAX_ADMIN_AUDIT_UNAVAILABLE
    ])
    expect(db.calls).toBe(0)
  })

  it('refuses when requested cannot be written and runs no check', async () => {
    const { admin } = adminOf([db], {
      record: () => Promise.reject(new Error('down'))
    })

    expect(await refusalOf(admin.refreshReadiness({ actor: ACTOR }))).toStrictEqual([
      503,
      BYMAX_ADMIN_AUDIT_FAILED
    ])
    expect(db.calls).toBe(0)
  })

  it('records failed when the run is refused by the runtime guard', async () => {
    const forging: IHealthIndicator = {
      name: 'db',
      check: () => {
        replaceConstructor()
        return Promise.resolve({ status: 'up' })
      }
    }
    const { admin } = adminOf([forging], {
      // The runtime is put back before each write, so both records are had.
      record: (event) => {
        restorePromise()
        sink.record(event)
      }
    })

    const answer = await refusalOf(admin.refreshReadiness({ actor: ACTOR }))

    expect(answer).toStrictEqual([503, BYMAX_READINESS_UNAVAILABLE])
    expect(sink.outcomes()).toStrictEqual(['requested', 'failed'])
  })

  it('gives up on a sink at the configured audit time limit', async () => {
    jest.useFakeTimers()
    const mute: IAdminAuditSink = { record: () => new Promise<void>(() => undefined) }
    const { admin } = adminOf([db], mute, {}, 500)
    let answer: unknown

    void refusalOf(admin.refreshReadiness({ actor: ACTOR })).then((value) => (answer = value))
    await jest.advanceTimersByTimeAsync(499)
    expect(answer).toBeUndefined()
    await jest.advanceTimersByTimeAsync(1)

    expect(answer).toStrictEqual([503, BYMAX_ADMIN_AUDIT_FAILED])
    expect(db.calls).toBe(0)
  })

  it('reports the default audit time limit', () => {
    const { admin } = adminOf([db], sink)

    expect(admin.describeConfig().auditTimeoutMs).toBe(2000)
  })
})

describe('auditTimeoutMs', () => {
  it.each([1, 500, 60_000])('takes %s', (auditTimeoutMs) => {
    expect(resolveCoreAdminOptions({ runtime: RUNTIME, auditTimeoutMs }).auditTimeoutMs).toBe(
      auditTimeoutMs
    )
  })

  it.each([0, -1, 1.5, 60_001, '2000', null])('fails the boot on %s', (value) => {
    expect(() =>
      resolveCoreAdminOptions({ runtime: RUNTIME, auditTimeoutMs: value as number })
    ).toThrow(/^\[BymaxCoreAdminModule\] .*auditTimeoutMs/)
  })
})

/** A global module binding the indicator and, when given one, the sink, as an application does. */
function hostModule(indicator: IHealthIndicator, sink: IAdminAuditSink | undefined): DynamicModule {
  const bound = sink === undefined ? [] : [{ provide: BYMAX_ADMIN_AUDIT_SINK, useValue: sink }]

  @Global()
  @Module({
    providers: [{ provide: BYMAX_HEALTH_INDICATORS, useValue: [indicator] }, ...bound],
    exports: [BYMAX_HEALTH_INDICATORS, ...bound.map((entry) => entry.provide)]
  })
  class HostModule {}
  return { module: HostModule }
}

/** Boot an application with both modules. */
async function boot(
  indicator: IHealthIndicator,
  sink: IAdminAuditSink | undefined,
  asyncPath: boolean
): Promise<INestApplication> {
  const admin = { runtime: RUNTIME }
  const moduleRef = await Test.createTestingModule({
    imports: [
      BymaxCoreModule.forRoot({ health: { readinessCacheMs: 60_000 } }),
      hostModule(indicator, sink),
      asyncPath
        ? BymaxCoreAdminModule.forRootAsync({ useFactory: () => admin })
        : BymaxCoreAdminModule.forRoot(admin)
    ]
  }).compile()
  const app = moduleRef.createNestApplication()
  await app.init()
  return app
}

describe.each([false, true])('the refresh in a booted application (async: %s)', (asyncPath) => {
  it('records through the bound sink and refreshes what the public probe serves', async () => {
    const db = new TimedIndicator('db', new HandClock())
    const sink = new Sink()
    const app = await boot(db, sink, asyncPath)
    await request(app.getHttpServer()).get('/health/ready').expect(200)
    db.answer = () => ({ status: 'down' })
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)

    await app.get(HealthAdminService).refreshReadiness({ actor: ACTOR })

    await request(app.getHttpServer()).get('/health/ready').expect(503)
    expect(sink.outcomes()).toStrictEqual(['requested', 'succeeded'])
    await app.close()
    jest.restoreAllMocks()
  })

  it('refuses every refresh with no sink bound', async () => {
    const db = new TimedIndicator('db', new HandClock())
    const app = await boot(db, undefined, asyncPath)

    const work = app.get(HealthAdminService).refreshReadiness({ actor: ACTOR })

    expect(await refusalOf(work)).toStrictEqual([503, BYMAX_ADMIN_AUDIT_UNAVAILABLE])
    expect(db.calls).toBe(0)
    await app.close()
  })
})
