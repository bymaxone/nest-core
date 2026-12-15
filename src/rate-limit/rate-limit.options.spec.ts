/**
 * Unit tests for `resolveRateLimitOptions`.
 *
 * Layer: unit.
 * Goal: each option has its default and its bound, and a refusal names the option.
 * Mocks: none.
 */
import { resolveRateLimitOptions } from './rate-limit.options'

const BUCKET = { name: 'main', limit: 10, windowSeconds: 60, isDefault: true }

/** Options around one bucket. */
function withBucket(change: Record<string, unknown>): Record<string, unknown> {
  return { enabled: true, buckets: [{ ...BUCKET, ...change }] }
}

describe('resolveRateLimitOptions', () => {
  it('gives every option its default, frozen', () => {
    const resolved = resolveRateLimitOptions({ enabled: true, buckets: [BUCKET] })

    expect(resolved).toStrictEqual({
      enabled: true,
      buckets: [{ ...BUCKET, blockSeconds: 0, scope: 'client' }],
      failMode: 'open',
      storeTimeoutMs: 250,
      clientIpSource: 'peer',
      excludePaths: [],
      topRefused: { capacity: 500, windowSeconds: 3600 },
      instanceCount: 1
    })
    expect(Object.isFrozen(resolved)).toBe(true)
    expect(Object.isFrozen(resolved.topRefused)).toBe(true)
    expect(Object.isFrozen(resolved.buckets)).toBe(true)
    expect(Object.isFrozen(resolved.buckets[0])).toBe(true)
    expect(Object.isFrozen(resolved.excludePaths)).toBe(true)
  })

  it('keeps what is given, and lets a disabled limiter give no bucket', () => {
    expect(
      resolveRateLimitOptions({
        ...withBucket({ blockSeconds: 86_400, scope: 'client-route', limit: 1_000_000 }),
        failMode: 'closed',
        storeTimeoutMs: 10_000,
        clientIpSource: 'trusted-proxy',
        excludePaths: ['/', '/docs/', '/a']
      })
    ).toMatchObject({
      buckets: [{ blockSeconds: 86_400, scope: 'client-route', limit: 1_000_000 }],
      failMode: 'closed',
      storeTimeoutMs: 10_000,
      clientIpSource: 'trusted-proxy',
      excludePaths: ['/', '/docs', '/a']
    })
    expect(resolveRateLimitOptions({})).toMatchObject({ enabled: false, buckets: [] })
  })

  it('takes a block of 0, twenty buckets and fifty excluded paths', () => {
    const many = Array.from({ length: 20 }, (_, at) => ({
      ...BUCKET,
      name: `b${at}`,
      blockSeconds: 0,
      isDefault: at === 0
    }))

    const resolved = resolveRateLimitOptions({
      enabled: true,
      buckets: many,
      excludePaths: Array(50).fill('/a')
    })

    expect(resolved.buckets).toHaveLength(20)
    expect(resolved.excludePaths).toHaveLength(50)
  })

  // A member added to `Object.prototype` would read as an option the host never gave.
  it('refuses to read options through a changed Object.prototype', () => {
    Object.defineProperty(Object.prototype, 'failMode', { value: 'closed', configurable: true })
    try {
      expect(() => resolveRateLimitOptions({})).toThrow(/^\[BymaxRateLimitModule\] /)
    } finally {
      delete (Object.prototype as { failMode?: unknown }).failMode
    }
  })

  it.each([
    [10, 60, 1],
    [5000, 86_400, 10_000]
  ])(
    'takes a capacity of %d, a window of %d and %d instances',
    (capacity, windowSeconds, count) => {
      expect(
        resolveRateLimitOptions({ topRefused: { capacity, windowSeconds }, instanceCount: count })
      ).toMatchObject({ topRefused: { capacity, windowSeconds }, instanceCount: count })
    }
  )

  it.each<[string, unknown, string]>([
    ['no options', undefined, 'options must be an object'],
    ['a string', 'on', 'options must be an object'],
    ['an unknown option', { enbled: true }, 'options has an unknown option'],
    ['enabled as a string', { enabled: 'yes' }, 'enabled must be true or false'],
    ['enabled with no buckets', { enabled: true }, 'buckets must be a list of 1 to 20 buckets'],
    ['buckets as a map', { buckets: {} }, 'buckets must be a list'],
    ['an empty list', { buckets: [] }, 'buckets must be a list of 1 to 20 buckets, received 0'],
    [
      'twenty-one buckets',
      { buckets: Array.from({ length: 21 }, (_, at) => ({ ...BUCKET, name: `b${at}` })) },
      'buckets must be a list of 1 to 20 buckets, received 21'
    ],
    ['a bucket that is null', { buckets: [null] }, 'buckets[0] must be an object'],
    ['an unknown bucket option', withBucket({ burst: 1 }), 'buckets[0] has an unknown option'],
    ['no name', withBucket({ name: undefined }), 'buckets[0].name must be'],
    ['a name with a capital', withBucket({ name: 'Main' }), 'name must be a name matching ^'],
    ['a name of 33 letters', withBucket({ name: 'a'.repeat(33) }), 'buckets[0].name must be'],
    ['a limit of 0', withBucket({ limit: 0 }), 'buckets[0].limit must be'],
    ['a limit past a million', withBucket({ limit: 1_000_001 }), 'buckets[0].limit must be'],
    ['a fraction of a window', withBucket({ windowSeconds: 1.5 }), 'windowSeconds must be'],
    ['a window past a day', withBucket({ windowSeconds: 86_401 }), 'windowSeconds must be'],
    ['a negative block', withBucket({ blockSeconds: -1 }), 'blockSeconds must be an integer'],
    ['a fraction of a block', withBucket({ blockSeconds: 0.5 }), 'blockSeconds must be'],
    ['a block as a string', withBucket({ blockSeconds: '9' }), 'blockSeconds must be'],
    ['a block past a day', withBucket({ blockSeconds: 86_401 }), 'blockSeconds must be'],
    ['an unknown scope', withBucket({ scope: 'route' }), "scope must be 'client' or"],
    ['isDefault as 1', withBucket({ isDefault: 1 }), 'isDefault must be true or false'],
    ['no default', withBucket({ isDefault: false }), 'exactly one with isDefault true, received 0'],
    ['two defaults', { buckets: [BUCKET, { ...BUCKET, name: 'b' }] }, 'received 2'],
    ['one name twice', { buckets: [BUCKET, BUCKET] }, 'buckets must have unique names'],
    ['an unknown failMode', { failMode: 'ajar' }, "failMode must be 'open' or 'closed'"],
    ['failMode as a number', { failMode: 1 }, 'failMode must be a string'],
    ['a timeout of 0', { storeTimeoutMs: 0 }, 'storeTimeoutMs must be'],
    ['a timeout past ten seconds', { storeTimeoutMs: 10_001 }, 'storeTimeoutMs must be'],
    ['an unknown ip source', { clientIpSource: 'header' }, 'clientIpSource must be'],
    ['excludePaths as a string', { excludePaths: '/a' }, 'excludePaths must be a list'],
    [
      'fifty-one paths',
      { excludePaths: Array(51).fill('/a') },
      'excludePaths must be a list of at most 50 paths, received 51'
    ],
    ['a path with no slash', { excludePaths: ['a'] }, 'excludePaths[0] must be a path'],
    ['a path with a query', { excludePaths: ['/a?b'] }, 'excludePaths[0] must be a path'],
    ['a path that is a number', { excludePaths: [1] }, 'excludePaths[0] must be a path'],
    ['topRefused as a number', { topRefused: 1 }, 'topRefused must be an object'],
    ['an unknown read option', { topRefused: { size: 1 } }, 'topRefused has an unknown option'],
    ['a capacity of 9', { topRefused: { capacity: 9 } }, 'topRefused.capacity must be'],
    ['a capacity past 5000', { topRefused: { capacity: 5001 } }, 'topRefused.capacity must be'],
    ['a fraction of a capacity', { topRefused: { capacity: 10.5 } }, 'capacity must be an integer'],
    ['a capacity as a string', { topRefused: { capacity: '10' } }, 'capacity must be an integer'],
    ['a window of 59', { topRefused: { windowSeconds: 59 } }, 'topRefused.windowSeconds must be'],
    ['a window past a day', { topRefused: { windowSeconds: 86_401 } }, 'windowSeconds must be'],
    ['no instance', { instanceCount: 0 }, 'instanceCount must be an integer from 1 to 10000'],
    ['ten thousand and one instances', { instanceCount: 10_001 }, 'instanceCount must be']
  ])('refuses %s', (_what, given, expected) => {
    expect(() => resolveRateLimitOptions(given)).toThrow(expected)
    expect(() => resolveRateLimitOptions(given)).toThrow(/^\[BymaxRateLimitModule\] /)
  })
})
