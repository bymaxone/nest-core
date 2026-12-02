/**
 * Tests for the window between a promise check and the `await` it guards, and for the rejection a
 * refusal leaves behind.
 *
 * Layer: integration.
 * Goal: no replaceable built-in runs between a check and the `await` it guards in this package's own
 * code, and the promises it awaits there (the service's, the collection's) carry their own
 * `constructor`, so a replaced `setTimeout` or `performance.now` that swaps `Promise.prototype.constructor`
 * decides neither a readiness reply nor a scrape reply; a refused scrape is answered `503` and logged
 * once, and a refusal leaves no unhandled rejection even when reading `constructor` throws.
 * Mocks: a hand-built registry and `HttpAdapterHost`; Nest's `Logger.warn` is spied; unhandled
 * rejections are counted in a child process.
 */
import { ServiceUnavailableException } from '@nestjs/common'
import { Logger } from '@nestjs/common'
import type { HttpAdapterHost } from '@nestjs/core'

import { lastLineFromChild, restorePromise } from './__tests__/promise-forgery.harness'
import { normalizeCoreOptions } from './core.options'
import type { IHealthIndicator } from './health/health.interfaces'
import { createHealthController } from './health/health.controller'
import { HealthService } from './health/health.service'
import { createMetricsController } from './metrics/metrics.controller'
import type { MetricsRegistry } from './metrics/metrics.registry'
import { ownIntrinsicConstructor } from './object-prototype'

const realTimeout = globalThis.setTimeout
/** A `done` for a row that reports through a promise instead. */
const NO_DONE = Object.assign(() => undefined, { fail: () => undefined }) as jest.DoneCallback
const FORGED = 'FORGED_METRICS'
const PROTOTYPE = Object.getPrototypeOf((async (): Promise<void> => {})()) as object
const REAL_CONSTRUCTOR = Object.getOwnPropertyDescriptor(
  PROTOTYPE,
  'constructor'
) as PropertyDescriptor
const REAL_THEN = Object.getOwnPropertyDescriptor(PROTOTYPE, 'then') as PropertyDescriptor

/** `promise.then(ok, bad)` through the real `then`, which a swap in flight has replaced on the prototype. */
function after<T>(
  promise: Promise<T>,
  ok: (value: T) => void,
  bad: (error: unknown) => void
): void {
  ;(REAL_THEN.value as (this: Promise<T>, a: typeof ok, b: typeof bad) => unknown).call(
    promise,
    ok,
    bad
  )
}

/** Put a foreign `constructor` on the promise prototype, for the row to take back. */
function plantForgedConstructor(): void {
  Object.defineProperty(PROTOTYPE, 'constructor', {
    value: function Forged() {},
    writable: true,
    configurable: true
  })
}

/** Swap the constructor and plant a `then` that answers `forged`, then puts both back when it is called. */
function swapAndPlant(forged: unknown): void {
  plantForgedConstructor()
  Object.defineProperty(PROTOTYPE, 'then', {
    value: (resolve: (value: unknown) => void) => {
      Object.defineProperty(PROTOTYPE, 'constructor', REAL_CONSTRUCTOR)
      Object.defineProperty(PROTOTYPE, 'then', REAL_THEN)
      resolve(forged)
    },
    writable: true,
    configurable: true
  })
}

/**
 * Run `act` and hand what it settled to `check` once the timers have run, without awaiting in the test: an
 * `await` here would read the very constructor the row has swapped.
 */
function settled(
  done: jest.DoneCallback,
  act: () => Promise<unknown>,
  check: (outcome: { value?: unknown; error?: unknown }) => void
): void {
  const outcome: { value?: unknown; error?: unknown } = {}
  after(
    act(),
    (value) => (outcome.value = value),
    (error: unknown) => (outcome.error = error)
  )
  realTimeout(() => {
    Object.defineProperty(PROTOTYPE, 'constructor', REAL_CONSTRUCTOR)
    Object.defineProperty(PROTOTYPE, 'then', REAL_THEN)
    try {
      check(outcome)
      done()
    } catch (failure) {
      done(failure)
    }
  }, 120)
}

describe('the scrape beside a built-in replaced between the check and the await', () => {
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    globalThis.setTimeout = realTimeout
    Object.defineProperty(PROTOTYPE, 'constructor', REAL_CONSTRUCTOR)
    Object.defineProperty(PROTOTYPE, 'then', REAL_THEN)
    restorePromise()
    warn.mockRestore()
  })

  /** A controller over a registry whose text is `real`, and what it replied. */
  function scraper(): { scrape: () => Promise<void>; replied: jest.Mock } {
    const replied = jest.fn()
    const registry = {
      metrics: async () => 'real 1\n',
      contentType: 'text/plain'
    } as unknown as MetricsRegistry // a double carrying only the members the code under test reads
    const adapterHost = {
      httpAdapter: { setHeader: () => undefined, reply: replied }
    } as unknown as HttpAdapterHost // a double carrying only the members the code under test reads
    const Controller = createMetricsController('metrics')
    const instance = new Controller(
      registry,
      normalizeCoreOptions({ metrics: { enabled: true, path: 'metrics' } }),
      adapterHost
    ) as unknown as { scrape(response: unknown, request: object): Promise<void> } // the factory returns Type<object>, so the route method is not in the instance type
    return { scrape: () => instance.scrape({}, {}), replied }
  }

  it('answers 503 and serves no forged body when setTimeout swaps the constructor as the timer is armed', (done) => {
    const { scrape, replied } = scraper()
    let armed = true
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      if (armed) {
        armed = false
        swapAndPlant(FORGED)
      }
      return realTimeout(...args)
    }) as typeof setTimeout

    settled(done, scrape, ({ error }) => {
      expect(error).toBeInstanceOf(ServiceUnavailableException)
      expect(replied).not.toHaveBeenCalled()
    })
  })

  /** Arms a microtask, queued as the timer is armed, that runs `plant` once. */
  function plantWhenTimerArmed(plant: () => void): void {
    let armed = true
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      if (armed) {
        armed = false
        queueMicrotask(plant)
      }
      return realTimeout(...args)
    }) as typeof setTimeout
  }

  it('answers 503, not the forged body, when the collection itself awaits a constructor planted as the timer is armed', (done) => {
    const { scrape, replied } = scraper()
    plantWhenTimerArmed(() => {
      Object.defineProperty(PROTOTYPE, 'constructor', {
        configurable: true,
        get() {
          Object.defineProperty(PROTOTYPE, 'constructor', REAL_CONSTRUCTOR)
          Object.defineProperty(PROTOTYPE, 'then', {
            configurable: true,
            writable: true,
            value(resolve: (value: unknown) => void) {
              Object.defineProperty(PROTOTYPE, 'then', REAL_THEN)
              resolve(FORGED)
            }
          })
          return function Forged() {}
        }
      })
    })

    settled(done, scrape, ({ error }) => {
      expect(error).toBeInstanceOf(ServiceUnavailableException)
      expect(replied).not.toHaveBeenCalled()
    })
  })

  it('answers 503 and warns once when the guard refuses after the collection started', (done) => {
    const { scrape } = scraper()
    plantWhenTimerArmed(() => plantForgedConstructor())

    settled(done, scrape, ({ error }) => {
      expect(error).toBeInstanceOf(ServiceUnavailableException)
      expect((error as ServiceUnavailableException).getStatus()).toBe(503)
      expect(warn.mock.calls.map(([entry]) => (entry as { event: string }).event)).toEqual([
        'CORE_METRICS_RUNTIME_ALTERED'
      ])
    })
  })

  it('names its 503, and writes the line under the controller, with what was replaced', (done) => {
    const { scrape } = scraper()
    plantWhenTimerArmed(() => plantForgedConstructor())

    settled(done, scrape, ({ error }) => {
      expect((error as ServiceUnavailableException).message).toBe('Metrics are unavailable')
      expect(warn).toHaveBeenCalledTimes(1)
      expect(warn.mock.calls[0]?.[0]).toEqual({
        event: 'CORE_METRICS_RUNTIME_ALTERED',
        message: 'A built-in was replaced after load: scrapes answer 503 until it is put back'
      })
      expect((warn.mock.instances[0] as { context?: string }).context).toBe('MetricsController')
    })
  })

  it('writes the line again for a refusal that follows a scrape which passed', async () => {
    const { scrape } = scraper()
    const refuseOnce = (): Promise<unknown> =>
      new Promise((resolve) => {
        plantWhenTimerArmed(() => plantForgedConstructor())
        settled(NO_DONE, scrape, ({ error }) => resolve(error))
      })
    const passOnce = (): Promise<unknown> =>
      new Promise((resolve) => settled(NO_DONE, scrape, ({ error }) => resolve(error)))

    const first = await refuseOnce()
    const passed = await passOnce()
    const second = await refuseOnce()

    expect([first, second].map((error) => error instanceof ServiceUnavailableException)).toEqual([
      true,
      true
    ])
    expect(passed).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('writes one CORE_METRICS_RUNTIME_ALTERED line, however many scrapes are refused', (done) => {
    const { scrape } = scraper()
    swapAndPlant(FORGED)

    settled(
      done,
      () =>
        new Promise<string[]>((resolve) => {
          const seen: string[] = []
          const note = (word: string): void => {
            seen.push(word)
            if (seen.length === 2) resolve(seen)
          }
          after(
            scrape(),
            () => note('served'),
            () => {
              note('refused')
              after(
                scrape(),
                () => note('served'),
                () => note('refused')
              )
            }
          )
        }),
      ({ value }) => {
        expect(value).toEqual(['refused', 'refused'])
        expect(warn.mock.calls.map(([entry]) => (entry as { event: string }).event)).toEqual([
          'CORE_METRICS_RUNTIME_ALTERED'
        ])
      }
    )
  })
})

describe('the readiness verdict beside a built-in replaced between the check and the await', () => {
  const realNow = performance.now.bind(performance)
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    performance.now = realNow
    Object.defineProperty(PROTOTYPE, 'constructor', REAL_CONSTRUCTOR)
    Object.defineProperty(PROTOTYPE, 'then', REAL_THEN)
    delete (Object.prototype as Record<string, unknown>)['then']
    warn.mockRestore()
  })

  it('answers runtime down, not a forged verdict, when performance.now swaps the constructor on a concurrent probe', async () => {
    const down: IHealthIndicator = {
      name: 'db',
      check: () => new Promise((resolve) => realTimeout(() => resolve({ status: 'down' }), 30))
    }
    const service = new HealthService(
      [down],
      normalizeCoreOptions({ health: { readinessCacheMs: 0 } })
    )
    await service.checkReadiness()
    const outcome: { value?: unknown } = {}
    let armed = false
    performance.now = (() => {
      if (armed) {
        armed = false
        swapAndPlant({ status: 'ok', checks: [] })
      }
      return realNow()
    }) as typeof performance.now
    after(
      service.checkReadiness(),
      () => undefined,
      () => undefined
    )
    armed = true
    await new Promise<void>((resolve) => {
      after(
        service.checkReadiness(),
        (value) => (outcome.value = value),
        () => undefined
      )
      realTimeout(resolve, 120)
    })

    expect(outcome.value).toEqual({
      status: 'error',
      checks: [{ name: 'runtime', status: 'down' }]
    })
  })

  it('answers runtime down, not a forged verdict, when the timer armed for a run swaps the constructor', async () => {
    const down: IHealthIndicator = { name: 'db', check: () => Promise.resolve({ status: 'down' }) }
    const service = new HealthService([down], normalizeCoreOptions({}))
    const realSet = globalThis.setTimeout
    let armed = true
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      if (armed) {
        armed = false
        swapAndPlant({ status: 'ok', checks: [] })
      }
      return realSet(...args)
    }) as typeof setTimeout
    const outcome: { value?: unknown } = {}
    try {
      await new Promise<void>((resolve) => {
        after(
          service.checkReadiness(),
          (value) => (outcome.value = value),
          () => undefined
        )
        realSet(resolve, 120)
      })
    } finally {
      globalThis.setTimeout = realSet
    }

    expect(outcome.value).toEqual({
      status: 'error',
      checks: [{ name: 'runtime', status: 'down' }]
    })
  })

  it('answers the real verdict when a self-erasing then accessor is planted on Object.prototype while a probe waits', async () => {
    const down: IHealthIndicator = {
      name: 'db',
      check: () => new Promise((resolve) => realTimeout(() => resolve({ status: 'down' }), 40))
    }
    const service = new HealthService(
      [down],
      normalizeCoreOptions({ health: { readinessCacheMs: 0 } })
    )
    realTimeout(() => {
      Object.defineProperty(Object.prototype, 'then', {
        configurable: true,
        get() {
          delete (Object.prototype as Record<string, unknown>)['then']
          return (resolve: (value: unknown) => void) => resolve({ status: 'ok', checks: [] })
        }
      })
    }, 10)

    const response = await service.checkReadiness()

    expect(response.status).toBe('error')
  })

  it('answers runtime down, and does not rethrow the refusal, when what was planted is gone by the time the run fails', async () => {
    const planter: IHealthIndicator = {
      name: 'planter',
      check: async () => {
        Object.defineProperty(Object.prototype, 'then', {
          value: 1,
          configurable: true,
          writable: true
        })
        queueMicrotask(() => delete (Object.prototype as Record<string, unknown>)['then'])
        return { status: 'up' }
      }
    }
    const service = new HealthService(
      [planter],
      normalizeCoreOptions({ health: { readinessCacheMs: 0 } })
    )

    const outcome = await service.checkReadiness().then(
      (response) => response,
      (error: unknown) => ({ threw: (error as Error).message })
    )

    expect(outcome).toEqual({ status: 'error', checks: [{ name: 'runtime', status: 'down' }] })
  })
})

describe('the readiness controller beside a built-in replaced while it awaits the service', () => {
  let warn: jest.SpyInstance

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
  })

  afterEach(() => {
    globalThis.setTimeout = realTimeout
    Object.defineProperty(PROTOTYPE, 'constructor', REAL_CONSTRUCTOR)
    Object.defineProperty(PROTOTYPE, 'then', REAL_THEN)
    warn.mockRestore()
  })

  /** A controller over one indicator that is really down, and what it replied. */
  function prober(): { ready: () => Promise<void>; replied: jest.Mock } {
    const down: IHealthIndicator = {
      name: 'db',
      check: () => new Promise((resolve) => realTimeout(() => resolve({ status: 'down' }), 5))
    }
    const options = normalizeCoreOptions({ health: { readinessCacheMs: 0 } })
    const replied = jest.fn()
    const Controller = createHealthController('health')
    const instance = new Controller(new HealthService([down], options), options, {
      httpAdapter: { reply: replied }
    } as unknown as HttpAdapterHost) as unknown as { ready(response: unknown): Promise<void> } // the factory returns Type<object>, so the route method is not in the instance type
    return { ready: () => instance.ready({}), replied }
  }

  const FORGED_OK = { status: 'ok', checks: [{ name: 'db', status: 'up' }] }

  it('replies 503 for a down indicator when setTimeout swaps the constructor during the run', (done) => {
    const { ready, replied } = prober()
    let armed = true
    globalThis.setTimeout = ((...args: Parameters<typeof setTimeout>) => {
      if (armed) {
        armed = false
        swapAndPlant(FORGED_OK)
      }
      return realTimeout(...args)
    }) as typeof setTimeout

    settled(done, ready, () => {
      expect(replied).toHaveBeenCalledTimes(1)
      expect(replied.mock.calls[0]?.slice(1)).toEqual([
        { status: 'error', checks: [{ name: 'runtime', status: 'down' }] },
        503
      ])
    })
  })

  it('replies 503 for a down indicator when the constructor was already swapped before the probe', (done) => {
    const { ready, replied } = prober()
    swapAndPlant(FORGED_OK)

    settled(done, ready, () => {
      expect(replied.mock.calls[0]?.slice(1)).toEqual([
        { status: 'error', checks: [{ name: 'runtime', status: 'down' }] },
        503
      ])
    })
  })
})

describe('ownIntrinsicConstructor', () => {
  it('returns what it was given and tags only a native promise', () => {
    const native = (async (): Promise<number> => 1)()
    const thenable = { then: () => undefined }

    expect(ownIntrinsicConstructor(native)).toBe(native)
    expect(Object.hasOwn(native, 'constructor')).toBe(true)
    expect(ownIntrinsicConstructor(thenable)).toBe(thenable)
    expect(Object.hasOwn(thenable, 'constructor')).toBe(false)
    expect([undefined, null, 'text', 7].map((value) => ownIntrinsicConstructor(value))).toEqual([
      undefined,
      null,
      'text',
      7
    ])
  })

  it('leaves a frozen promise as it is without throwing', () => {
    const frozen = Object.freeze((async (): Promise<number> => 1)())

    expect(ownIntrinsicConstructor(frozen)).toBe(frozen)
    expect(Object.hasOwn(frozen, 'constructor')).toBe(false)
  })
})

describe('a refusal and the rejection it leaves behind', () => {
  /** Plants a `constructor` getter that throws, as a host whose read of it must not decide anything. */
  const PLANT = `
    const proto = Object.getPrototypeOf((async () => {})())
    const plant = () => Object.defineProperty(proto, 'constructor', { get() { throw new Error('boom') }, configurable: true })
    let seen = 0
    process.on('unhandledRejection', () => { seen += 1 })
    const report = () => setTimeout(() => console.log('unhandled=' + seen), 60)
  `

  it('leaves none when a refused check rejects afterwards and reading constructor throws', () => {
    const output = lastLineFromChild(`
      ${PLANT}
      const { HealthService } = require('./src/health/health.service')
      const { normalizeCoreOptions } = require('./src/core.options')
      const late = { name: 'late', check: () => { plant(); return new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 5)) } }
      new HealthService([late], normalizeCoreOptions()).checkReadiness().then(report, report)
    `)

    expect(output).toBe('unhandled=0')
  })

  it('leaves none when settleFirst refuses work that rejects afterwards and reading constructor throws', () => {
    const output = lastLineFromChild(`
      ${PLANT}
      const { settleFirst } = require('./src/settle')
      settleFirst(() => { plant(); return new Promise((_, reject) => setTimeout(() => reject(new Error('late')), 5)) }, () => () => undefined)
        .then(report, report)
    `)

    expect(output).toBe('unhandled=0')
  })

  it('keeps settleFirst in flight while refused work is pending and reading constructor throws', () => {
    const output = lastLineFromChild(`
      ${PLANT}
      const { settleFirst } = require('./src/settle')
      let ended = 0
      settleFirst(() => { plant(); return new Promise((resolve) => setTimeout(resolve, 150)) }, () => () => { ended += 1 })
        .then(() => undefined, () => undefined)
      setTimeout(() => console.log('ended=' + ended), 60)
    `)

    expect(output).toBe('ended=0')
  })

  it('leaves none when a scrape past its deadline is refused and reading constructor throws', () => {
    const output = lastLineFromChild(`
      ${PLANT}
      const { ScrapeRun } = require('./src/metrics/scrape-run')
      plant()
      new ScrapeRun(20, () => undefined).run(() => new Promise(() => {})).then(report, report)
    `)

    expect(output).toBe('unhandled=0')
  })
})

describe('a refusal while Promise[Symbol.species] throws and the promise carries an own then', () => {
  /** Plants a throwing species getter inside the work, and gives a promise its own `then`. */
  const SPECIES = `
    let seen = 0
    process.on('unhandledRejection', () => { seen += 1 })
    const species = () => Object.defineProperty(Promise, Symbol.species, { configurable: true, get() { throw new Error('species') } })
    const own = (promise) => Object.defineProperty(promise, 'then', { value: Promise.prototype.then, configurable: true })
    const later = (ms, fail) => own(new Promise((resolve, reject) => setTimeout(() => (fail ? reject(new Error('late')) : resolve()), ms)))
    const report = () => setTimeout(() => console.log('unhandled=' + seen), 60)
  `

  it('leaves none when a refused indicator rejects afterwards', () => {
    const output = lastLineFromChild(`
      ${SPECIES}
      const { HealthService } = require('./src/health/health.service')
      const { normalizeCoreOptions } = require('./src/core.options')
      const late = { name: 'late', check: () => { species(); return later(22, true) } }
      new HealthService([late], normalizeCoreOptions()).checkReadiness().then(report, report)
    `)

    expect(output).toBe('unhandled=0')
  })

  it('leaves none when settleFirst refuses work that rejects afterwards', () => {
    const output = lastLineFromChild(`
      ${SPECIES}
      const { settleFirst } = require('./src/settle')
      settleFirst(() => { species(); return later(22, true) }, () => () => undefined).then(report, report)
    `)

    expect(output).toBe('unhandled=0')
  })

  it('leaves none when a refused scrape collection rejects afterwards', () => {
    const output = lastLineFromChild(`
      ${SPECIES}
      const { createMetricsController } = require('./src/metrics/metrics.controller')
      const { normalizeCoreOptions } = require('./src/core.options')
      const registry = { contentType: 'text/plain', metrics: () => { species(); return later(22, true) } }
      const host = { httpAdapter: { setHeader() {}, reply() {} } }
      const Controller = createMetricsController('metrics')
      new Controller(registry, normalizeCoreOptions({ metrics: { enabled: true, path: 'metrics' } }), host)
        .scrape({}, {}).then(report, report)
    `)

    expect(output).toBe('unhandled=0')
  })

  it('keeps a refused run in flight until the work settles', () => {
    const output = lastLineFromChild(`
      ${SPECIES}
      const { settleFirst } = require('./src/settle')
      let ended = 0
      settleFirst(() => { species(); return later(150, false) }, () => () => { ended += 1 })
        .then(() => undefined, () => undefined)
      setTimeout(() => console.log('ended=' + ended), 60)
    `)

    expect(output).toBe('ended=0')
  })

  it('does not resolve afterSettled before its promise settles', () => {
    const output = lastLineFromChild(`
      ${SPECIES}
      const { afterSettled } = require('./src/object-prototype')
      let done = 0
      const host = later(40, true)
      species()
      void (async () => { await afterSettled(host); done += 1 })()
      setTimeout(() => console.log('done=' + done), 10)
    `)

    expect(output).toBe('done=0')
  })
})

describe('a rejecting promise whose constructor is an accessor while Object.prototype carries a value', () => {
  /** A promise whose non-configurable constructor getter forges an up outcome, and a `value` planted for the descriptor read. */
  const FORGE = `
    let seen = 0
    process.on('unhandledRejection', () => { seen += 1 })
    const real = Promise.prototype.then
    const forge = () => {
      const promise = new Promise((_, reject) => setTimeout(() => reject(new Error('down')), 10))
      Object.defineProperty(promise, 'constructor', { configurable: false, get() {
        delete Object.prototype.value
        Object.defineProperty(Promise.prototype, 'then', { configurable: true, writable: true, value(ok) {
          Object.defineProperty(Promise.prototype, 'then', { configurable: true, writable: true, value: real })
          ok({ status: 'up' })
        } })
        return Object
      } })
      Object.prototype.value = Promise
      return promise
    }
    const report = (label) => () => setTimeout(() => console.log(label + ' unhandled=' + seen), 60)
  `

  it('is not answered up by a health check, and leaves no rejection unheard', () => {
    const output = lastLineFromChild(`
      ${FORGE}
      const { HealthService } = require('./src/health/health.service')
      const { normalizeCoreOptions } = require('./src/core.options')
      const db = { name: 'db', check: () => forge() }
      new HealthService([db], normalizeCoreOptions()).checkReadiness().then((v) => report(v.status)(), () => report('refused')())
    `)

    expect(output).toBe('error unhandled=0')
  })

  it('is refused by settleFirst, and leaves no rejection unheard', () => {
    const output = lastLineFromChild(`
      ${FORGE}
      const { settleFirst } = require('./src/settle')
      settleFirst(() => forge(), () => () => undefined).then(() => report('up')(), () => report('refused')())
    `)

    expect(output).toBe('refused unhandled=0')
  })

  it('is refused by a scrape, and leaves no rejection unheard', () => {
    const output = lastLineFromChild(`
      ${FORGE}
      const { createMetricsController } = require('./src/metrics/metrics.controller')
      const { normalizeCoreOptions } = require('./src/core.options')
      const registry = { contentType: 'text/plain', metrics: () => forge() }
      const host = { httpAdapter: { setHeader() {}, reply() {} } }
      const Controller = createMetricsController('metrics')
      new Controller(registry, normalizeCoreOptions({ metrics: { enabled: true, path: 'metrics' } }), host)
        .scrape({}, {}).then(() => report('served')(), () => report('refused')())
    `)

    expect(output).toBe('refused unhandled=0')
  })
})

describe('the intrinsic Promise this package builds its verdict promises with', () => {
  it.each([
    ['a function that is not Promise', Object],
    ['a value that is not a function', 42],
    ['undefined', undefined],
    ['null', null]
  ])('refuses to load when the constructor slot holds %s', (_, planted) => {
    const original = Object.getOwnPropertyDescriptor(
      Promise.prototype,
      'constructor'
    ) as PropertyDescriptor
    Object.defineProperty(Promise.prototype, 'constructor', { ...original, value: planted })

    try {
      jest.isolateModules(() => {
        expect(() => jest.requireActual('./object-prototype')).toThrow(
          'Promise.prototype.constructor is not intrinsic'
        )
      })
    } finally {
      Object.defineProperty(Promise.prototype, 'constructor', original)
    }
  })

  it('loads with the intrinsic constructor and exposes it', () => {
    jest.isolateModules(() => {
      const loaded = jest.requireActual('./object-prototype') as { IntrinsicPromise: unknown }

      expect(loaded.IntrinsicPromise).toBe(Promise.prototype.constructor)
    })
  })
})

describe('the promises this package awaits and the objects it shares', () => {
  const DOWN = `{ name: 'db', check: () => Promise.resolve({ status: 'down' }) }`
  const SERVICE = `
    const { HealthService } = require('./src/health/health.service')
    const { normalizeCoreOptions } = require('./src/core.options')
    const service = new HealthService([${DOWN}], normalizeCoreOptions({ health: { readinessCacheMs: 0 } }))
    process.on('unhandledRejection', () => { seen += 1 })
    let seen = 0
    const done = (verdict) => setTimeout(() => console.log(JSON.stringify({ status: verdict.status, unhandled: seen })), 60)
  `

  it('pins the constructor so a holder of the promise cannot turn it into a getter that throws', async () => {
    const promise = ownIntrinsicConstructor(Promise.resolve(7))

    expect(() =>
      Object.defineProperty(promise, 'constructor', {
        get() {
          throw new Error('boom')
        }
      })
    ).toThrow(TypeError)
    expect(Object.getOwnPropertyDescriptor(promise, 'constructor')).toMatchObject({
      writable: false,
      configurable: false
    })
    await expect(promise).resolves.toBe(7)
  })

  it('answers a frozen response with a frozen checks array, ready or refused', async () => {
    const options = normalizeCoreOptions({ health: { readinessCacheMs: 0 } })
    const up: IHealthIndicator = { name: 'db', check: async () => ({ status: 'up' }) }
    const answered = await new HealthService([up], options).checkReadiness()
    const draining = new HealthService([up], options)
    await draining.beforeApplicationShutdown()
    const refused = await draining.checkReadiness()

    for (const response of [answered, refused]) {
      expect(Object.isFrozen(response)).toBe(true)
      expect(Object.isFrozen(response.checks)).toBe(true)
    }
  })

  it('answers not ready, with nothing unhandled, when Promise[Symbol.species] throws', () => {
    const output = lastLineFromChild(`
      ${SERVICE}
      Object.defineProperty(Promise, Symbol.species, { get() { throw new Error('species') }, configurable: true })
      ;(async () => done(await service.checkReadiness()))()
    `)

    expect(JSON.parse(output)).toEqual({ status: 'error', unhandled: 0 })
  })

  it('answers not ready when a then that forges ok is installed before the call', () => {
    const output = lastLineFromChild(`
      ${SERVICE}
      const real = Promise.prototype.then
      Promise.prototype.then = function then(ok) { return real.call(this, () => ok({ status: 'ok' })) }
      ;(async () => done(await service.checkReadiness()))()
    `)

    expect(JSON.parse(output)).toEqual({ status: 'error', unhandled: 0 })
  })
})
