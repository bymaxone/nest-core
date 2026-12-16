/**
 * Unit tests for the detailed readiness read.
 *
 * Layer: unit.
 * Goal: `degraded` starts one millisecond above a check's own threshold or the general one; a
 * threshold the host gave must be below the indicator timeout; a down check reports its cause; an
 * aborted wait and a refused run reject; the configuration lists every bound.
 * Mocks: the real aggregator on a hand-moved clock, with hand-built indicators; Nest's `Logger.warn`
 * is spied.
 */
import { HttpException, Logger } from '@nestjs/common'

import { HandClock, TimedIndicator } from '../__tests__/health-clock.harness'
import { replaceConstructor, restorePromise } from '../__tests__/promise-forgery.harness'
import { normalizeCoreOptions } from '../core.options'
import type { BymaxCoreModuleOptions } from '../core.options'
import type { IHealthIndicator } from '../health/health.interfaces'
import { HealthService } from '../health/health.service'
import { BYMAX_READINESS_UNAVAILABLE } from './admin.errors'
import { resolveCoreAdminOptions } from './admin.options'
import type { CoreAdminHealthOptions } from './admin.options'
import { HealthAdminService } from './health-admin.service'

const NOW = '2026-03-04T05:06:07.000Z'

/** The admin service over a real aggregator. */
function adminOf(
  indicators: IHealthIndicator[],
  given: CoreAdminHealthOptions = {},
  core: NonNullable<BymaxCoreModuleOptions['health']> = {},
  clock = new HandClock()
): { admin: HealthAdminService; health: HealthService } {
  const options = normalizeCoreOptions({ health: { readinessCacheMs: 0, ...core } })
  const health = new HealthService(
    indicators,
    options,
    undefined,
    undefined,
    undefined,
    undefined,
    clock
  )
  const resolved = resolveCoreAdminOptions({
    runtime: { service: { name: 'billing', version: '1' } },
    health: given
  })
  return { admin: new HealthAdminService(resolved, options, health), health }
}

/** Every way a readiness observation is read. */
const ENTRY_POINTS = [
  'readReadiness',
  'readReadiness under a signal',
  'readObservations',
  'refreshObservations'
] as const

/** What `entry` answered: the status and body of its refusal, or what it resolved to. */
async function answerOf(
  entry: (typeof ENTRY_POINTS)[number],
  { admin, health }: { admin: HealthAdminService; health: HealthService }
): Promise<unknown> {
  if (entry === 'readObservations') return health.readObservations()
  if (entry === 'refreshObservations') return health.refreshObservations()
  const { signal } = new AbortController()
  try {
    return await admin.readReadiness(entry === 'readReadiness' ? {} : { signal })
  } catch (error) {
    return [(error as HttpException).getStatus?.(), (error as HttpException).getResponse?.()]
  }
}

describe('HealthAdminService', () => {
  let clock: HandClock
  let db: TimedIndicator
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    jest.useFakeTimers({ now: new Date(NOW), doNotFake: ['performance'] })
    clock = new HandClock()
    db = new TimedIndicator('db', clock)
  })

  afterEach(() => {
    restorePromise()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it.each([
    [250, 'up', 250],
    [251, 'degraded', 251],
    [250.4, 'up', 250],
    [250.6, 'degraded', 251]
  ])('reads a check that took %s ms as %s', async (takes, status, latencyMs) => {
    db.takes = takes
    const { admin } = adminOf([db], {}, {}, clock)

    const detail = await admin.readReadiness()

    expect(detail).toStrictEqual({
      status: status === 'up' ? 'ok' : 'degraded',
      checkedAt: NOW,
      isDraining: false,
      checks: [{ name: 'db', status, latencyMs, checkedAt: NOW, degradedAboveMs: 250 }]
    })
  })

  it('holds a check to its own threshold, and the others to the general one', async () => {
    const cache = new TimedIndicator('cache', clock)
    db.takes = 101
    cache.takes = 0
    const { admin } = adminOf(
      [db, cache],
      { degradedAboveMs: 500, degradedAboveMsByCheck: { db: 100 } },
      {},
      clock
    )

    const { checks } = await admin.readReadiness()

    expect(checks.map((check) => [check.name, check.status])).toStrictEqual([
      ['db', 'degraded'],
      ['cache', 'up']
    ])
    expect(
      checks.map((check) => 'degradedAboveMs' in check && check.degradedAboveMs)
    ).toStrictEqual([100, 500])
  })

  it.each([
    [100, 'up'],
    [101, 'degraded']
  ])(
    'reads a check that took %s ms against its own threshold of 100 as %s',
    async (takes, status) => {
      db.takes = takes
      const { admin } = adminOf(
        [db],
        { degradedAboveMs: 500, degradedAboveMsByCheck: { db: 100 } },
        {},
        clock
      )

      const { checks } = await admin.readReadiness()

      expect(checks).toStrictEqual([
        { name: 'db', status, latencyMs: takes, checkedAt: NOW, degradedAboveMs: 100 }
      ])
    }
  )

  it('reads error when one check is down, whatever another one took', async () => {
    const slow = new TimedIndicator('slow', clock)
    slow.takes = 900
    db.answer = () => ({ status: 'down', details: { pool: 0 } })
    const { admin } = adminOf([slow, db], {}, {}, clock)

    const detail = await admin.readReadiness()

    expect(detail.status).toBe('error')
    expect(detail.checks[1]).toStrictEqual({
      name: 'db',
      status: 'down',
      latencyMs: 0,
      checkedAt: NOW,
      cause: 'reported-down',
      detail: { pool: 0 }
    })
    expect(Object.isFrozen(detail)).toBe(true)
    expect(Object.isFrozen(detail.checks)).toBe(true)
    expect(Object.isFrozen(detail.checks[1])).toBe(true)
  })

  it('reports the message of a rejection and the bound of a timeout', async () => {
    db.answer = () => {
      throw new Error('refused')
    }
    const hung: IHealthIndicator = { name: 'hung', check: () => new Promise(() => {}) }
    const { admin } = adminOf([db, hung], {}, { indicatorTimeoutMs: 300 }, clock)

    const read = admin.readReadiness()
    await jest.advanceTimersByTimeAsync(300)
    const { checks, checkedAt } = await read

    expect(checks[0]).toMatchObject({ cause: 'rejected', reason: 'refused' })
    expect(checks[0]).not.toHaveProperty('timeoutMs')
    expect(checks[1]).toMatchObject({ cause: 'timed-out', timeoutMs: 300, latencyMs: 300 })
    expect(checks[1]).not.toHaveProperty('reason')
    expect(checkedAt).toBe(new Date(Date.parse(NOW) + 300).toISOString())
  })

  it('dates an answer with no check at the instant of the read', async () => {
    const { admin } = adminOf([])

    expect(await admin.readReadiness()).toStrictEqual({
      status: 'ok',
      checkedAt: NOW,
      isDraining: false,
      checks: []
    })
  })

  it('dates an answer at its newest check, wherever that check is declared', async () => {
    const after = (name: string, milliseconds: number): IHealthIndicator => ({
      name,
      check: () => new Promise((resolve) => setTimeout(resolve, milliseconds, { status: 'up' }))
    })
    const { admin, health } = adminOf([after('slow', 30), after('quick', 10), after('mid', 20)])
    const run = health.checkReadiness()
    await jest.advanceTimersByTimeAsync(30)
    await run
    await jest.advanceTimersByTimeAsync(1_000)

    expect((await admin.readReadiness()).checkedAt).toBe(
      new Date(Date.parse(NOW) + 30).toISOString()
    )
  })

  it('says when the process is draining', async () => {
    const { admin, health } = adminOf([db])
    health.beforeApplicationShutdown()

    expect((await admin.readReadiness()).isDraining).toBe(true)
  })

  it('stops waiting when the signal aborts, and leaves the run to finish', async () => {
    let finish = (): void => {}
    const held: IHealthIndicator = {
      name: 'db',
      check: () => new Promise((resolve) => (finish = () => resolve({ status: 'up' })))
    }
    const { admin, health } = adminOf([held])
    const controller = new AbortController()
    const removed = jest.spyOn(controller.signal, 'removeEventListener')

    const read = admin.readReadiness({ signal: controller.signal })
    controller.abort(new Error('gone'))

    await expect(read).rejects.toThrow('gone')
    finish()
    await jest.advanceTimersByTimeAsync(0)
    expect(removed).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(await health.readObservations()).toHaveLength(1)
  })

  it('answers under a signal that never aborts', async () => {
    const { admin } = adminOf([db], {}, {}, clock)

    const detail = await admin.readReadiness({ signal: new AbortController().signal })

    expect(detail.status).toBe('ok')
  })

  it('runs nothing for a signal already aborted', async () => {
    const { admin } = adminOf([db], {}, {}, clock)

    await expect(
      admin.readReadiness({ signal: AbortSignal.abort(new Error('late')) })
    ).rejects.toThrow('late')
    expect(db.calls).toBe(0)
  })

  it('refuses with the readiness code when the guard refused the run', async () => {
    const { admin } = adminOf([db], {}, {}, clock)
    replaceConstructor()
    const read = admin.readReadiness()
    restorePromise()

    const refusal = await read.catch((error: unknown) => error)

    expect(refusal).toBeInstanceOf(HttpException)
    expect((refusal as HttpException).getStatus()).toBe(503)
    expect((refusal as HttpException).getResponse()).toStrictEqual({
      code: BYMAX_READINESS_UNAVAILABLE,
      message: 'Readiness cannot be read: a built-in of the runtime was replaced'
    })
    expect(BYMAX_READINESS_UNAVAILABLE).toBe('BYMAX_READINESS_UNAVAILABLE')
  })

  it.each(
    (['before the first read', 'over kept observations', 'during the run'] as const).flatMap(
      (when) => ENTRY_POINTS.map((entry) => [entry, when] as const)
    )
  )('refuses %s when a built-in is replaced %s', async (entry, when) => {
    const built = adminOf(
      [
        {
          name: 'db',
          check: () => {
            if (when === 'during the run') replaceConstructor()
            return Promise.resolve({ status: 'up' })
          }
        }
      ],
      {},
      {},
      clock
    )
    if (when === 'over kept observations') await built.health.readObservations()
    if (when !== 'during the run') replaceConstructor()

    const answer = answerOf(entry, built)
    // An abortable wait starts its work a microtask later, so the built-in stays replaced past it.
    for (let tick = 0; tick < 3; tick += 1) await undefined
    restorePromise()

    expect(await answer).toStrictEqual(
      entry === 'readObservations' || entry === 'refreshObservations'
        ? undefined
        : [
            503,
            {
              code: BYMAX_READINESS_UNAVAILABLE,
              message: 'Readiness cannot be read: a built-in of the runtime was replaced'
            }
          ]
    )
  })

  it('gives an abort reason back even when it looks like a guard refusal', async () => {
    const { admin } = adminOf([db], {}, {}, clock)
    const reason = Object.assign(new Error('gone'), { count: 1 })

    await expect(admin.readReadiness({ signal: AbortSignal.abort(reason) })).rejects.toBe(reason)
  })

  it('passes on a failed read that is not a guard refusal', async () => {
    const { admin, health } = adminOf([db], {}, {}, clock)
    const failure = new Error('misdeclared')
    jest.spyOn(health, 'readObservations').mockRejectedValue(failure)

    await expect(admin.readReadiness()).rejects.toBe(failure)
  })

  it.each([
    [{ degradedAboveMs: 200 }, 'health.degradedAboveMs'],
    [{ degradedAboveMs: 201 }, 'health.degradedAboveMs'],
    [{ degradedAboveMsByCheck: { db: 200 } }, 'health.degradedAboveMsByCheck entry']
  ])('refuses %j beside a timeout of 200', (given, named) => {
    expect(() => adminOf([db], given, { indicatorTimeoutMs: 200 })).toThrow(
      `[BymaxCoreAdminModule] ${named} must be below health.indicatorTimeoutMs`
    )
  })

  it('takes a threshold one below the timeout', () => {
    expect(() =>
      adminOf(
        [db],
        { degradedAboveMs: 199, degradedAboveMsByCheck: { db: 199 } },
        { indicatorTimeoutMs: 200 }
      )
    ).not.toThrow()
  })

  it('boots under a timeout the default is not below, and reads nothing as degraded', async () => {
    db.takes = 199
    const { admin } = adminOf([db], {}, { indicatorTimeoutMs: 200 }, clock)

    expect((await admin.readReadiness()).status).toBe('ok')
  })

  it('warns once, at bootstrap, about thresholds that name no check', () => {
    const { admin } = adminOf([db], {
      degradedAboveMsByCheck: { db: 10, ghost: 10, gone: 10 }
    })

    admin.onApplicationBootstrap()

    expect(warn.mock.calls.map(([entry]) => entry)).toStrictEqual([
      expect.objectContaining({
        event: 'CORE_ADMIN_UNKNOWN_CHECK',
        message: 'health.degradedAboveMsByCheck names checks that are not registered; ignored',
        checks: ['ghost', 'gone']
      })
    ])
  })

  it('warns about nothing when every threshold names a check', () => {
    adminOf([db], { degradedAboveMsByCheck: { db: 10 } }).admin.onApplicationBootstrap()

    expect(warn).not.toHaveBeenCalled()
  })

  it('describes every bound', () => {
    const { admin } = adminOf(
      [db],
      { degradedAboveMs: 90, degradedAboveMsByCheck: { db: 80 } },
      { indicatorTimeoutMs: 100, readinessCacheMs: 5 }
    )

    const config = admin.describeConfig()

    expect(config).toStrictEqual({
      isHealthEnabled: true,
      indicatorTimeoutMs: 100,
      readinessCacheMs: 5,
      degradedAboveMs: 90,
      degradedAboveMsByCheck: { db: 80 },
      auditTimeoutMs: 2000,
      checkNames: ['db'],
      isStatusMetricRegistered: false,
      isDurationMetricRegistered: false
    })
    expect(Object.isFrozen(config)).toBe(true)
    expect(Object.isFrozen(config.checkNames)).toBe(true)
  })

  it('says both metrics are registered when the aggregator records', () => {
    const options = normalizeCoreOptions()
    const health = new HealthService([], options, undefined, undefined, undefined, {
      record: () => {},
      observeDuration: () => {}
    })
    const resolved = resolveCoreAdminOptions({
      runtime: { service: { name: 'billing', version: '1' } }
    })

    expect(new HealthAdminService(resolved, options, health).describeConfig()).toMatchObject({
      degradedAboveMs: 250,
      isStatusMetricRegistered: true,
      isDurationMetricRegistered: true
    })
  })

  it.each([
    ['with no aggregator', false],
    ['with an aggregator the options disable', true]
  ])('answers an empty ok %s', async (_name, withAggregator) => {
    const options = normalizeCoreOptions({ health: { enabled: false, indicatorTimeoutMs: 10 } })
    const reader = withAggregator ? new HealthService([db], options) : undefined
    const resolved = resolveCoreAdminOptions({
      runtime: { service: { name: 'billing', version: '1' } },
      health: { degradedAboveMs: 500, degradedAboveMsByCheck: { ghost: 500 } }
    })

    const admin = new HealthAdminService(resolved, options, reader)
    admin.onApplicationBootstrap()

    expect(await admin.readReadiness()).toStrictEqual({
      status: 'ok',
      checkedAt: NOW,
      isDraining: false,
      checks: []
    })
    expect(admin.describeConfig()).toMatchObject({
      isHealthEnabled: false,
      checkNames: [],
      isStatusMetricRegistered: false,
      isDurationMetricRegistered: false
    })
    expect(warn).not.toHaveBeenCalled()
    expect(db.calls).toBe(0)
  })
})
