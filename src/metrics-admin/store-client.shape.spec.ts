/**
 * Tests for how the store client tells a response it accepts from one it refuses: each malformed
 * shape is refused by the shape check itself, with the reason on cause, and a request carries only
 * the headers it was configured with.
 * @layer infrastructure
 */
import { resolveMetricsAdminOptions } from './metrics-admin.options'
import { StoreClient } from './store-client'
import { fakeFetch, matrix } from './__tests__/fake-store'

const body = (result: unknown, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ status: 'success', data: { resultType: 'matrix', result }, ...extra })
const clientOf = (
  answer: Parameters<typeof fakeFetch>[0],
  extra: Record<string, unknown> = {}
): { client: StoreClient; seen: ReturnType<typeof fakeFetch>['seen'] } => {
  const { fetch: fake, seen } = fakeFetch(answer)
  const options = resolveMetricsAdminOptions({
    storeUrl: 'http://store.test:9090',
    fetch: fake,
    ...extra
  })
  return { client: new StoreClient(options), seen }
}
const causeOf = async (promise: Promise<unknown>): Promise<unknown> => {
  const error = (await promise.catch((e: unknown) => e)) as Error
  expect(error).toMatchObject({ code: 'core.store_unavailable', status: 503 })
  return error.cause
}

const SHAPES: readonly [string, string, string][] = [
  [
    'a status that is not success',
    JSON.stringify({ status: 'error', data: { resultType: 'matrix', result: [] } }),
    'unexpected response'
  ],
  [
    'a result type that is not a matrix',
    JSON.stringify({ status: 'success', data: { resultType: 'vector', result: [] } }),
    'unexpected response'
  ],
  ['a result that is not a list', body(1), 'unexpected result'],
  ['a series that is a number', body([5]), 'unexpected result'],
  ['a series that is null', body([null]), 'unexpected result'],
  ['a series that is a string', body(['x']), 'unexpected result'],
  ['a metric that is a string', body([{ metric: 'x', values: [] }]), 'unexpected result'],
  ['a metric that is null', body([{ metric: null, values: [] }]), 'unexpected result'],
  ['values that are not a list', body([{ metric: {}, values: 1 }]), 'unexpected result'],
  [
    'one good pair beside a bad one',
    body([
      {
        metric: {},
        values: [
          [1, '2'],
          [1, 2]
        ]
      }
    ]),
    'unexpected result'
  ],
  ['a pair of three', body([{ metric: {}, values: [[1, '2', 'x']] }]), 'unexpected result'],
  ['a pair of one', body([{ metric: {}, values: [[1]] }]), 'unexpected result'],
  [
    'a pair that is an object',
    body([{ metric: {}, values: [{ length: 2, 0: 1, 1: 'x' }] }]),
    'unexpected result'
  ],
  [
    'a pair with a numeric string for a time',
    body([{ metric: {}, values: [['1', '2']] }]),
    'unexpected result'
  ],
  [
    'a pair with a number for a sample',
    body([{ metric: {}, values: [[1, 2]] }]),
    'unexpected result'
  ]
]

describe('StoreClient: the shape check', () => {
  it.each(SHAPES)('refuses %s and says which check refused it', async (_title, text, reason) => {
    const { client } = clientOf(() => new Response(text))
    await expect(causeOf(client.queryRange('a', 0, 1000, 1))).resolves.toMatchObject({
      message: reason
    })
  })

  it('accepts a matrix whose series carry no samples and several samples', async () => {
    const result = [
      { metric: {}, values: [] },
      {
        metric: { a: 'b' },
        values: [
          [1, '2'],
          [3, '4']
        ]
      }
    ]
    const { client } = clientOf(() => new Response(matrix(result as never)))
    await expect(client.queryRange('a', 0, 1000, 1)).resolves.toEqual(result)
  })
})

describe('StoreClient: what a refused request leaves on cause', () => {
  it('refuses a series that is a number even where numbers inherit a metric and values', async () => {
    Object.defineProperties(Number.prototype, {
      metric: { configurable: true, value: {} },
      values: { configurable: true, value: [] }
    })
    try {
      const { client } = clientOf(() => new Response(body([5])))
      await expect(causeOf(client.queryRange('a', 0, 1000, 1))).resolves.toMatchObject({
        message: 'unexpected result'
      })
    } finally {
      Reflect.deleteProperty(Number.prototype, 'metric')
      Reflect.deleteProperty(Number.prototype, 'values')
    }
  })

  it('refuses a non-2xx status however well formed its body is', async () => {
    const { client } = clientOf(() => new Response(matrix([]), { status: 500 }))
    await expect(causeOf(client.queryRange('a', 0, 1000, 1))).resolves.toMatchObject({
      message: 'status 500'
    })
  })

  it('names the cap when a body runs past it', async () => {
    const { client } = clientOf(() => new Response('x'.repeat(100)), { maxResponseBytes: 10 })
    await expect(causeOf(client.queryRange('a', 0, 1000, 1))).resolves.toMatchObject({
      message: 'response over the byte cap'
    })
  })

  it('reads a response without a body as empty text, which is not JSON', async () => {
    const { client } = clientOf(() => new Response(null))
    await expect(causeOf(client.queryRange('a', 0, 1000, 1))).resolves.toMatchObject({
      name: 'SyntaxError',
      message: expect.stringContaining('end of JSON input')
    })
  })

  it('refuses with core.not_configured and says so when no store URL is set', async () => {
    const { fetch: fake } = fakeFetch(() => new Response(matrix([])))
    const client = new StoreClient(resolveMetricsAdminOptions({ fetch: fake }))
    await expect(client.queryRange('a', 0, 1000, 1)).rejects.toMatchObject({
      code: 'core.not_configured',
      message: 'the metrics store is not configured'
    })
  })

  it('sends no authorization key at all when none is configured', async () => {
    const { client, seen } = clientOf(() => new Response(matrix([])))
    await client.queryRange('a', 0, 1000, 1)
    expect(Object.keys(seen[0]?.init.headers ?? {})).toEqual(['accept'])
  })
})
