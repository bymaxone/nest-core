/**
 * Tests that an unexpected-error sink's asynchronous rejection never becomes an unhandled one.
 *
 * Layer: integration.
 * Goal: a sink whose `record` rejects after it returned, as an `async record()` does, leaves no
 * unhandled rejection behind once the filter has answered.
 * Mocks: a hand-built ArgumentsHost and HttpAdapter. Each case runs in a child Node process: a listener
 * registered inside a spec sees Jest's sandboxed `process`, never a real unhandled rejection, so only a
 * child can count them. The control row proves the child's counter sees one.
 */
import { lastLineFromChild } from '../__tests__/promise-forgery.harness'

/** Let the filter answer one unexpected error with `sink` (an expression) bound, then print how many rejections went unhandled. */
function unhandledAfterCatching(sink: string): string {
  return lastLineFromChild(`
    const { BymaxExceptionFilter } = require('./src/envelope/exception.filter')
    const { normalizeCoreOptions } = require('./src/core.options')
    let unhandled = 0
    process.on('unhandledRejection', () => { unhandled += 1 })
    let status
    const httpAdapter = {
      getRequestUrl: (req) => req.url,
      getRequestMethod: (req) => req.method,
      reply: (_response, _body, code) => { status = code }
    }
    const request = { url: '/probe', method: 'GET', route: { path: '/probe' } }
    const host = {
      getType: () => 'http',
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => ({}) })
    }
    const filter = new BymaxExceptionFilter(
      normalizeCoreOptions({}),
      { getCorrelationId: () => undefined },
      { httpAdapter },
      { getTraceContext: () => undefined },
      ${sink}
    )
    filter.catch(new Error('boom'), host)
    setTimeout(() => console.log('status=' + status + ' unhandled=' + unhandled), 20)
  `)
}

describe('the exception filter with a sink that rejects later', () => {
  it('counts a rejection nobody hears, so a zero below is a measurement', () => {
    expect(
      unhandledAfterCatching(`{ record: () => { void Promise.reject(new Error('unheard')) } }`)
    ).toBe('status=500 unhandled=1')
  })

  it('answers 500 and leaves no unhandled rejection from an async record', () => {
    expect(
      unhandledAfterCatching(`{ record: async () => { throw new Error('async sink is broken') } }`)
    ).toBe('status=500 unhandled=0')
  })
})
