/**
 * Tests that a timing sink's asynchronous rejection never becomes an unhandled one.
 *
 * Layer: integration.
 * Goal: a sink whose `record` rejects after it returned, as an `async record()` or a userland thenable
 * does, leaves no unhandled rejection behind once its sample is delivered.
 * Mocks: none. Each case runs in a child Node process: a listener registered inside a spec sees Jest's
 * sandboxed `process`, never a real unhandled rejection, so only a child can count them. The control row
 * proves the child's counter sees one.
 */
import { lastLineFromChild } from '../__tests__/promise-forgery.harness'

/** Deliver one sample to `sink` (an expression) in a child, then print how many rejections went unhandled. */
function unhandledAfterDelivering(sink: string): string {
  return lastLineFromChild(`
    const { deliverSample } = require('./src/timing/timing.sample')
    let unhandled = 0
    process.on('unhandledRejection', () => { unhandled += 1 })
    const sample = { method: 'GET', route: '/probe', statusCode: 200, durationMs: 1, slow: false }
    deliverSample(${sink}, sample)
    setTimeout(() => console.log('unhandled=' + unhandled), 20)
  `)
}

describe('delivering a sample to a sink that rejects later', () => {
  it('counts a rejection nobody hears, so a zero below is a measurement', () => {
    expect(
      unhandledAfterDelivering(`{ record: () => { void Promise.reject(new Error('unheard')) } }`)
    ).toBe('unhandled=1')
  })

  it('leaves no unhandled rejection from an async record', () => {
    expect(
      unhandledAfterDelivering(`{ record: async () => { throw new Error('sink is down later') } }`)
    ).toBe('unhandled=0')
  })

  it('leaves no unhandled rejection from a record returning a rejecting native promise', () => {
    expect(
      unhandledAfterDelivering(`{ record: () => Promise.reject(new Error('sink is down')) }`)
    ).toBe('unhandled=0')
  })
})
