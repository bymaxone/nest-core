/**
 * Tests that a native promise carrying its own `constructor` and `then` leaves no unhandled rejection.
 *
 * Layer: integration.
 * Goal: a rejected native promise whose own `constructor` is foreign and whose own `then` answers up has
 * its rejection heard by every reader handed it: `settleFirst`, `ignoreRejection`, a readiness check and
 * a metrics scrape.
 * Mocks: a hand-built indicator, registry stub and adapter host. Each case runs in a child Node process:
 * a listener registered inside a spec sees Jest's sandboxed `process`, never a real unhandled rejection,
 * so only a child can count them. The control row proves the child's counter sees one.
 */
import { lastLineFromChild } from './__tests__/promise-forgery.harness'

/** Run `reader` (statements that may call `forged`) in a child, then print how many rejections went unhandled. */
function unhandledAfter(reader: string): string {
  return lastLineFromChild(`
    const { settleFirst, ignoreRejection } = require('./src/settle')
    const { HealthService } = require('./src/health/health.service')
    const { createMetricsController } = require('./src/metrics/metrics.controller')
    const { normalizeCoreOptions } = require('./src/core.options')
    let unhandled = 0
    process.on('unhandledRejection', () => { unhandled += 1 })
    const forged = (reason) => {
      const promise = Promise.reject(reason)
      Object.defineProperty(promise, 'constructor', { value: function Forged() {}, writable: false, configurable: false })
      Object.defineProperty(promise, 'then', { value: (ok) => ok({ status: 'up', forged: true }), configurable: true })
      return promise
    }
    const ignore = () => undefined
    ;(async () => { ${reader} })().catch(ignore)
    setTimeout(() => console.log('unhandled=' + unhandled), 50)
  `)
}

describe('a native promise with an own constructor and an own then, counted in a child', () => {
  it('counts the rejection when nothing reads it, so a zero below is a measurement', () => {
    expect(unhandledAfter(`forged(new Error('unheard'))`)).toBe('unhandled=1')
  })

  it('leaves none behind when settleFirst races it against a guard', () => {
    expect(
      unhandledAfter(
        `await settleFirst(() => forged(new Error('down')), () => () => undefined).catch(ignore)`
      )
    ).toBe('unhandled=0')
  })

  it('leaves none behind when ignoreRejection is handed it', () => {
    expect(unhandledAfter(`ignoreRejection(forged(new Error('down')), ignore)`)).toBe('unhandled=0')
  })

  it('leaves none behind when a readiness check returns it', () => {
    expect(
      unhandledAfter(`
        const indicator = { name: 'db', check: () => forged(new Error('down')) }
        await new HealthService([indicator], normalizeCoreOptions()).checkReadiness()
      `)
    ).toBe('unhandled=0')
  })

  it('leaves none behind when a metrics collection returns it', () => {
    expect(
      unhandledAfter(`
        const registry = { metrics: () => forged(new Error('down')), contentType: 'text/plain' }
        const adapterHost = { httpAdapter: { setHeader: () => undefined, reply: () => undefined } }
        const Controller = createMetricsController('metrics')
        const options = normalizeCoreOptions({ metrics: { enabled: true, path: 'metrics' } })
        await new Controller(registry, options, adapterHost).scrape({}, {}).catch(ignore)
      `)
    ).toBe('unhandled=0')
  })
})
