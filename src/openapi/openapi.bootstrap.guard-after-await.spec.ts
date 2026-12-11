/**
 * Unit tests for the guard's place in `applyBymaxOpenApi`.
 *
 * Layer: integration.
 * Goal: a name planted on `Object.prototype` after the guard first ran and before `@nestjs/swagger` reads
 * (the lazy load of the peer is an `await` between them) is refused, so the guard runs again after the
 * last `await`, immediately before the synchronous scan, and nothing planted is served. One planted before
 * the call is refused before the peer is loaded, and one planted by the load before its builder is built.
 * Mocks: `loadSwagger`, which plants the name while it loads the real peer.
 */
import request from 'supertest'

import { applyBymaxOpenApi } from './openapi.bootstrap'
import { bootApp, ExampleController } from './__tests__/bootstrap.harness'

jest.mock('./openapi.loader', () => {
  const actual = jest.requireActual<typeof import('./openapi.loader')>('./openapi.loader')
  return {
    ...actual,
    loadSwagger: async () => {
      const seen = globalThis as { __loads?: number; __builders?: number }
      seen.__loads = (seen.__loads ?? 0) + 1
      const swagger = await actual.loadSwagger()
      const planted = (globalThis as { __planted?: string }).__planted
      if (planted !== undefined) {
        Object.defineProperty(Object.prototype, planted, {
          value: [],
          enumerable: true,
          configurable: true,
          writable: true
        })
      }
      class CountedBuilder extends swagger.DocumentBuilder {
        constructor() {
          super()
          seen.__builders = (seen.__builders ?? 0) + 1
        }
      }
      return { ...swagger, DocumentBuilder: CountedBuilder }
    }
  }
})

/** How often the peer was loaded and its builder constructed. */
const counts = globalThis as { __loads?: number; __builders?: number }

describe('a name planted while the peer loads', () => {
  afterEach(() => {
    const planted = (globalThis as { __planted?: string }).__planted
    if (planted !== undefined) delete (Object.prototype as Record<string, unknown>)[planted]
    delete (globalThis as { __planted?: string }).__planted
    delete counts.__loads
    delete counts.__builders
  })

  it('does not load the peer when the name is there before the call', async () => {
    const app = await bootApp({ openapi: { enabled: true } } as never, [ExampleController])
    ;(globalThis as { __planted?: string }).__planted = 'responses'
    Object.defineProperty(Object.prototype, 'responses', {
      value: [],
      enumerable: true,
      configurable: true,
      writable: true
    })

    await expect(applyBymaxOpenApi(app)).rejects.toMatchObject({ count: 1 })
    expect(counts.__loads).toBeUndefined()
    await app.close()
  })

  it('builds nothing with the peer it loaded while the name was planted', async () => {
    const app = await bootApp({ openapi: { enabled: true } } as never, [ExampleController])
    ;(globalThis as { __planted?: string }).__planted = 'description'

    await expect(applyBymaxOpenApi(app)).rejects.toMatchObject({ count: 1 })
    expect(counts.__loads).toBe(1)
    expect(counts.__builders).toBeUndefined()
    await app.close()
  })

  it.each(['security', 'responses', 'description'])(
    'is refused when %s is planted after the first check, and no document is mounted',
    async (name) => {
      const app = await bootApp({ openapi: { enabled: true } } as never, [ExampleController])
      ;(globalThis as { __planted?: string }).__planted = name

      await expect(applyBymaxOpenApi(app)).rejects.toMatchObject({
        message: 'Object.prototype holds names or changes this package cannot run beside',
        count: 1
      })
      await app.init()
      // Nothing was mounted: the document and its UI are absent.
      expect((await request(app.getHttpServer()).get('/docs')).status).toBe(404)
      expect((await request(app.getHttpServer()).get('/docs-json')).status).toBe(404)
      await app.close()
    }
  )
})
