/**
 * Tests for the store client: GET only, the deadline and caller signal, the streamed byte cap, and
 * every failure mapped to core.store_unavailable with the original on cause and nothing secret in
 * the message.
 * @layer infrastructure
 */
import { inspect } from 'node:util'

import { resolveMetricsAdminOptions } from './metrics-admin.options'
import { StoreClient } from './store-client'
import { fakeFetch, matrix } from './__tests__/fake-store'

const SECRET_URL = 'http://secret-host.internal:9090'
const client = (
  answer: Parameters<typeof fakeFetch>[0],
  extra: Record<string, unknown> = {}
): { client: StoreClient; seen: ReturnType<typeof fakeFetch>['seen'] } => {
  const { fetch: fake, seen } = fakeFetch(answer)
  const options = resolveMetricsAdminOptions({ storeUrl: SECRET_URL, fetch: fake, ...extra })
  return { client: new StoreClient(options), seen }
}
const unavailable = expect.objectContaining({ code: 'core.store_unavailable', status: 503 })

describe('StoreClient', () => {
  it('sends one GET with the encoded query, the authorization header and no redirect following', async () => {
    const { client: c, seen } = client(() => new Response(matrix([])), {
      authorization: 'Bearer t0k3n'
    })
    await c.queryRange('sum(rate(a[1m]))', 1_000_000, 2_000_000, 15)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.init.method).toBe('GET')
    expect(seen[0]?.init.redirect).toBe('error')
    expect(seen[0]?.init.headers).toEqual({
      accept: 'application/json',
      authorization: 'Bearer t0k3n'
    })
    expect(seen[0]?.url.pathname).toBe('/api/v1/query_range')
    expect(Object.fromEntries(seen[0]?.url.searchParams ?? [])).toEqual({
      query: 'sum(rate(a[1m]))',
      start: '1000',
      end: '2000',
      step: '15'
    })
  })

  it('omits the authorization header when none is configured', async () => {
    const { client: c, seen } = client(() => new Response(matrix([])))
    await c.queryRange('a', 0, 1000, 1)
    expect(seen[0]?.init.headers).toEqual({ accept: 'application/json' })
  })

  it('returns the matrix series', async () => {
    const result = [{ metric: { a: 'b' }, values: [[1, '2']] as [number, string][] }]
    const { client: c } = client(() => new Response(matrix(result)))
    await expect(c.queryRange('a', 0, 1000, 1)).resolves.toEqual(result)
  })

  it.each([[400], [422], [500], [503], [404]])(
    'maps a store %i to store_unavailable',
    async (status) => {
      const { client: c } = client(() => new Response('secret-body', { status }))
      await expect(c.queryRange('a', 0, 1000, 1)).rejects.toEqual(unavailable)
    }
  )

  it.each([
    ['not JSON', 'nope'],
    [
      'status error with HTTP 200',
      JSON.stringify({ status: 'error', errorType: 'bad_data', error: 'secret-text' })
    ],
    [
      'a vector result',
      JSON.stringify({ status: 'success', data: { resultType: 'vector', result: [] } })
    ],
    ['no data', JSON.stringify({ status: 'success' })],
    [
      'a result that is not a list',
      JSON.stringify({ status: 'success', data: { resultType: 'matrix', result: 1 } })
    ],
    [
      'a series that is not an object',
      JSON.stringify({ status: 'success', data: { resultType: 'matrix', result: [1] } })
    ],
    [
      'a series without values',
      JSON.stringify({
        status: 'success',
        data: { resultType: 'matrix', result: [{ metric: {} }] }
      })
    ],
    [
      'a series with a null metric',
      JSON.stringify({
        status: 'success',
        data: { resultType: 'matrix', result: [{ metric: null, values: [] }] }
      })
    ],
    [
      'a sample of the wrong shape',
      JSON.stringify({
        status: 'success',
        data: { resultType: 'matrix', result: [{ metric: {}, values: [[1, 2]] }] }
      })
    ],
    [
      'a null series',
      JSON.stringify({ status: 'success', data: { resultType: 'matrix', result: [null] } })
    ]
  ])('maps %s to store_unavailable without the text', async (_name, body) => {
    const { client: c } = client(() => new Response(body))
    const error = await c.queryRange('a', 0, 1000, 1).catch((e: unknown) => e)
    expect(error).toEqual(unavailable)
    expect(JSON.stringify(error)).not.toContain('secret')
    expect(String((error as Error).message)).not.toContain('secret')
  })

  it('puts neither the message nor the response text of a foreign failure on cause', async () => {
    const thrown = new TypeError(`fetch failed ${SECRET_URL}`)
    const rejecting = client(() => Promise.reject(thrown)).client
    const unparsable = client(() => new Response('secret-host is not json')).client
    for (const [c, name] of [
      [rejecting, 'TypeError'],
      [unparsable, 'SyntaxError']
    ] as const) {
      const error = (await c.queryRange('a', 0, 1000, 1).catch((e: unknown) => e)) as Error
      expect(error.cause).toMatchObject({ name, message: 'the store request failed' })
      expect(inspect(error, { depth: 8 })).not.toContain('secret-host')
    }
  })

  it('cancels a response past the byte cap while it streams', async () => {
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(600))
      },
      cancel() {
        cancelled = true
      }
    })
    const { client: c } = client(() => new Response(body), { maxResponseBytes: 1000 })
    await expect(c.queryRange('a', 0, 1000, 1)).rejects.toEqual(unavailable)
    expect(cancelled).toBe(true)
  })

  it('accepts a body of exactly the cap', async () => {
    const text = matrix([])
    const { client: c } = client(() => new Response(text), {
      maxResponseBytes: new TextEncoder().encode(text).length
    })
    await expect(c.queryRange('a', 0, 1000, 1)).resolves.toEqual([])
  })

  it('treats a response without a body as unavailable', async () => {
    const { client: c } = client(() => new Response(null, { status: 200 }))
    await expect(c.queryRange('a', 0, 1000, 1)).rejects.toEqual(unavailable)
  })

  it('times out and honours the caller signal', async () => {
    const hang = (_url: URL, init: RequestInit): Promise<Response> =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal?.reason))
      })
    const { client: slow } = client(hang, { timeoutMs: 20 })
    await expect(slow.queryRange('a', 0, 1000, 1)).rejects.toEqual(unavailable)
    const { client: other } = client(hang)
    const controller = new AbortController()
    const pending = other.queryRange('a', 0, 1000, 1, controller.signal)
    controller.abort()
    await expect(pending).rejects.toEqual(unavailable)
  })

  it('looks the global fetch up at each call when none was given', async () => {
    const original = globalThis.fetch
    const seen = jest.fn().mockResolvedValue(new Response(matrix([])))
    globalThis.fetch = seen
    try {
      const global = new StoreClient(resolveMetricsAdminOptions({ storeUrl: SECRET_URL }))
      await global.queryRange('a', 0, 1000, 1)
      expect(seen).toHaveBeenCalledTimes(1)
    } finally {
      globalThis.fetch = original
    }
  })

  it('refuses with core.not_configured when there is no store URL', async () => {
    const unset = new StoreClient(resolveMetricsAdminOptions({}))
    expect(unset.isConfigured).toBe(false)
    await expect(unset.queryRange('a', 0, 1000, 1)).rejects.toEqual(
      expect.objectContaining({ code: 'core.not_configured' })
    )
    await expect(unset.isReachable()).resolves.toBe(false)
  })

  it('probes the build info', async () => {
    const ok = client(() => new Response(JSON.stringify({ status: 'success', data: {} })))
    await expect(ok.client.isReachable()).resolves.toBe(true)
    expect(ok.seen[0]?.url.pathname).toBe('/api/v1/status/buildinfo')
    const refused = client(() => new Response('{}', { status: 500 }))
    await expect(refused.client.isReachable()).resolves.toBe(false)
    const odd = client(() => new Response(JSON.stringify({ status: 'error' })))
    await expect(odd.client.isReachable()).resolves.toBe(false)
  })
})
