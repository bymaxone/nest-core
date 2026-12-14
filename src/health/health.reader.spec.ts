/**
 * Unit tests for what the readiness aggregator remembers of each check and hands to a reader.
 *
 * Layer: unit.
 * Goal: every outcome carries its latency, instant and cause; `details` are read for a reader only
 * once one asks, and never change a status; a read runs the checks only when none has been observed;
 * the duration of each executed check reaches the recorder, and each transition.
 * Mocks: a hand-moved clock, hand-built indicators, a recording sink and recorder; Nest's `Logger`
 * is silenced.
 */
import { Logger } from '@nestjs/common'

import { HandClock, TimedIndicator } from '../__tests__/health-clock.harness'
import { replaceConstructor, restorePromise } from '../__tests__/promise-forgery.harness'
import { normalizeCoreOptions } from '../core.options'
import type { BymaxCoreModuleOptions } from '../core.options'
import type { IHealthIndicator } from './health.interfaces'
import { BYMAX_HEALTH_READER } from './health.reader'
import { HealthService } from './health.service'
import type { IHealthStatusRecorder } from './health.status-recorder'
import type { HealthTransition } from './health.transition'

const NOW = '2026-03-04T05:06:07.000Z'

/** What a recorder was told. */
class Recorder implements IHealthStatusRecorder {
  readonly durations: [string, number][] = []
  record(): void {}
  observeDuration(name: string, seconds: number): void {
    this.durations.push([name, seconds])
  }
}

/** A service over the indicators, on the hand clock. */
function serviceOf(
  clock: HandClock,
  indicators: IHealthIndicator[],
  health: NonNullable<BymaxCoreModuleOptions['health']> = {},
  recorder?: Recorder
): { service: HealthService; transitions: HealthTransition[] } {
  const transitions: HealthTransition[] = []
  const service = new HealthService(
    indicators,
    normalizeCoreOptions({ health: { readinessCacheMs: 0, ...health } }),
    undefined,
    undefined,
    { record: (transition) => void transitions.push(transition) },
    recorder,
    clock
  )
  return { service, transitions }
}

/** Joined at run time, so no line holds a literal credentialed URL. */
const AT = '@'

describe('HealthService as a reader', () => {
  let clock: HandClock
  let indicator: TimedIndicator

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    jest.useFakeTimers({ now: new Date(NOW), doNotFake: ['performance'] })
    clock = new HandClock()
    indicator = new TimedIndicator('db', clock)
  })

  afterEach(() => {
    restorePromise()
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('is registered under the package token', () => {
    expect(BYMAX_HEALTH_READER).toBe(Symbol.for('@bymax-one/nest-core:health-reader'))
  })

  it('observes an up check with its whole-millisecond latency and instant', async () => {
    indicator.takes = 12.4
    const { service } = serviceOf(clock, [indicator])

    expect(await service.readObservations()).toEqual([
      { name: 'db', isUp: true, latencyMs: 12, checkedAt: NOW }
    ])
  })

  it('observes a reported-down check with its cause', async () => {
    indicator.takes = 7
    indicator.answer = () => ({ status: 'down' })
    const { service, transitions } = serviceOf(clock, [indicator])

    expect(await service.readObservations()).toEqual([
      { name: 'db', isUp: false, latencyMs: 7, checkedAt: NOW, cause: 'reported-down' }
    ])
    expect(transitions).toEqual([
      { name: 'db', isUp: false, cause: { kind: 'reported-down' }, durationMs: 7 }
    ])
  })

  it('observes a rejection with its cause and message, cut to 300 characters', async () => {
    indicator.takes = 3
    indicator.answer = () => {
      throw new Error('x'.repeat(400))
    }
    const { service } = serviceOf(clock, [indicator])

    expect(await service.readObservations()).toEqual([
      {
        name: 'db',
        isUp: false,
        latencyMs: 3,
        checkedAt: NOW,
        cause: 'rejected',
        reason: `${'x'.repeat(297)}...`
      }
    ])
  })

  it('redacts a credentialed URL in the reason of a rejection', async () => {
    indicator.answer = () => {
      throw new Error(`cannot reach redis://user:${'s'.repeat(400)}@host`)
    }
    const { service } = serviceOf(clock, [indicator])

    const [observation] = (await service.readObservations()) ?? []

    expect(observation?.reason).toBe('[redacted]')
  })

  it('observes a timed-out check at the bound', async () => {
    const hung: IHealthIndicator = { name: 'db', check: () => new Promise(() => {}) }
    const { service, transitions } = serviceOf(clock, [hung], { indicatorTimeoutMs: 200 })

    const read = service.readObservations()
    await jest.advanceTimersByTimeAsync(200)

    expect(await read).toEqual([
      {
        name: 'db',
        isUp: false,
        latencyMs: 200,
        checkedAt: new Date(Date.parse(NOW) + 200).toISOString(),
        cause: 'timed-out',
        timeoutMs: 200
      }
    ])
    expect(transitions.map((transition) => transition.durationMs)).toStrictEqual([200])
  })

  it('times a recovery', async () => {
    indicator.answer = () => ({ status: 'down' })
    const { service, transitions } = serviceOf(clock, [indicator])
    await service.checkReadiness()
    indicator.answer = () => ({ status: 'up' })
    indicator.takes = 9

    await service.checkReadiness()

    expect(transitions[1]).toEqual({ name: 'db', isUp: true, durationMs: 9 })
  })

  it('reads no details for a reader until one asks for them', async () => {
    let reads = 0
    indicator.answer = () => ({
      status: 'up',
      get details() {
        reads += 1
        return { pool: 3 }
      }
    })
    const { service } = serviceOf(clock, [indicator])

    await service.checkReadiness()
    expect(reads).toBe(0)
    service.keepDetails()
    await service.checkReadiness()

    expect(reads).toBe(1)
    expect((await service.readObservations())?.[0]?.detail).toStrictEqual({ pool: 3 })
  })

  it('keeps an up check up when its details cannot be read', async () => {
    indicator.answer = () => ({
      status: 'up',
      get details(): never {
        throw new Error('unreadable')
      }
    })
    const { service } = serviceOf(clock, [indicator])
    service.keepDetails()

    expect(await service.checkReadiness()).toStrictEqual(
      expect.objectContaining({ status: 'ok', checks: [{ name: 'db', status: 'up' }] })
    )
    expect(await service.readObservations()).toEqual([
      { name: 'db', isUp: true, latencyMs: 0, checkedAt: NOW }
    ])
  })

  it('keeps the filtered details when diagnostics are served, reading them once', async () => {
    let reads = 0
    indicator.answer = () => ({
      status: 'up',
      get details() {
        reads += 1
        return { url: `redis://u:p${AT}h`, nested: {} }
      }
    })
    const { service } = serviceOf(clock, [indicator], { exposeIndicatorErrors: true })
    service.keepDetails()

    const response = await service.checkReadiness()

    expect(response.checks[0]?.details).toStrictEqual({ url: `redis://u:p${AT}h`, nested: {} })
    expect((await service.readObservations())?.[0]?.detail).toStrictEqual({ url: '[redacted]' })
    expect(reads).toBe(1)
  })

  it('runs no check when one has been observed, and the checks once when none has', async () => {
    const { service } = serviceOf(clock, [indicator])

    await service.readObservations()
    await service.readObservations()

    expect(indicator.calls).toBe(1)
  })

  it('shows the last observation, not the first', async () => {
    const { service } = serviceOf(clock, [indicator])
    await service.checkReadiness()
    indicator.takes = 40

    await service.checkReadiness()

    expect((await service.readObservations())?.[0]?.latencyMs).toBe(40)
  })

  it('runs nothing while draining', async () => {
    const { service } = serviceOf(clock, [indicator])
    service.beforeApplicationShutdown()

    expect(await service.readObservations()).toEqual([])
    expect(service.isDraining()).toBe(true)
    expect(indicator.calls).toBe(0)
  })

  it('answers an empty list when there is no check', async () => {
    const { service } = serviceOf(clock, [])

    expect(await service.readObservations()).toEqual([])
    expect(service.isDraining()).toBe(false)
  })

  it('answers nothing when the runtime-integrity guard refuses the run', async () => {
    const { service } = serviceOf(clock, [indicator])
    replaceConstructor()
    const read = service.readObservations()
    restorePromise()

    expect(await read).toBeUndefined()
  })

  it('answers nothing when the run it started was refused', async () => {
    const forging: IHealthIndicator = {
      name: 'db',
      check: () => {
        replaceConstructor()
        return new Promise(() => {})
      }
    }
    const { service } = serviceOf(clock, [forging], { indicatorTimeoutMs: 5 })

    const read = service.readObservations()
    restorePromise()
    await jest.advanceTimersByTimeAsync(5)

    expect(await read).toBeUndefined()
  })

  it('names each check once, in declared order', () => {
    const { service } = serviceOf(clock, [
      new TimedIndicator('b', clock),
      new TimedIndicator('a', clock),
      new TimedIndicator('b', clock)
    ])

    expect(service.checkNames()).toStrictEqual(['b', 'a'])
  })

  it.each([
    ['the first when both are up', ['up', 'up'], 1],
    ['the first when both are down', ['down', 'down'], 1],
    ['the down one declared second', ['up', 'down'], 2],
    ['the down one declared first', ['down', 'up'], 1]
  ] as const)('shows, of two checks under one name, %s', async (_rule, answers, shown) => {
    const twins = answers.map((status, at) => {
      const twin = new TimedIndicator('db', clock)
      twin.answer = () => ({ status, details: { twin: at + 1 } })
      return twin
    })
    const { service } = serviceOf(clock, twins)
    service.keepDetails()

    const seen = await service.readObservations()

    expect(seen?.map((check) => check.detail)).toStrictEqual([{ twin: shown }])
  })

  it('keeps the newer observation when a probe started earlier ends last', async () => {
    let newer: Promise<unknown> | undefined
    let probed = false
    let calls = 0
    const db: IHealthIndicator = {
      // Probing from the first name read is what starts a second run beside the first.
      get name() {
        if (!probed) {
          probed = true
          newer = service.checkReadiness()
        }
        return 'db'
      },
      check: () => {
        calls += 1
        if (calls === 1) return Promise.resolve({ status: 'up' as const })
        return new Promise((resolve) => setTimeout(resolve, 10, { status: 'down' }))
      }
    }
    const { service } = serviceOf(clock, [db])

    const older = service.checkReadiness()
    await jest.advanceTimersByTimeAsync(10)
    await Promise.all([older, newer])

    expect(calls).toBe(2)
    expect((await service.readObservations())?.map((seen) => seen.isUp)).toStrictEqual([true])
  })

  it('keeps the newer answer cached when a run started earlier ends last', async () => {
    let newer: Promise<unknown> | undefined
    let probed = false
    let calls = 0
    const db: IHealthIndicator = {
      get name() {
        if (!probed) {
          probed = true
          newer = service.checkReadiness()
        }
        return 'db'
      },
      check: () => {
        calls += 1
        if (calls === 1) return Promise.resolve({ status: 'up' as const })
        return new Promise((resolve) => setTimeout(resolve, 10, { status: 'down' }))
      }
    }
    const { service } = serviceOf(clock, [db], { readinessCacheMs: 60_000 })

    const older = service.checkReadiness()
    await jest.advanceTimersByTimeAsync(10)

    expect((await older).status).toBe('error')
    await newer
    expect((await service.checkReadiness()).status).toBe('ok')
    expect(calls).toBe(2)
  })

  it('answers nothing over kept observations while a built-in is replaced', async () => {
    const { service } = serviceOf(clock, [indicator])
    await service.checkReadiness()
    replaceConstructor()

    const read = service.readObservations()
    restorePromise()

    expect(await read).toBeUndefined()
  })

  it('records the duration of each executed check in seconds, once', async () => {
    const recorder = new Recorder()
    const other = new TimedIndicator('cache', clock)
    const { service } = serviceOf(clock, [indicator, other], { readinessCacheMs: 60_000 }, recorder)
    other.takes = 250

    await service.checkReadiness()
    await service.checkReadiness()

    expect(recorder.durations.map(([name]) => name)).toStrictEqual(['db', 'cache'])
    expect(recorder.durations[1]?.[1]).toBe(0.25)
    expect(service.isMetered()).toBe(true)
  })

  it('is not metered without a recorder', () => {
    expect(serviceOf(clock, []).service.isMetered()).toBe(false)
  })
})
