/**
 * Tests for option validation: defaults, the store URL rules, the fixed selector and every bound.
 * @layer configuration
 */
import { isLabelName, resolveMetricsAdminOptions } from './metrics-admin.options'
import { MetricsAdminConfigError } from './metrics-admin.error'

const refused = (given: unknown, option: string): void => {
  expect(() => resolveMetricsAdminOptions(given)).toThrow(
    expect.objectContaining({ name: 'MetricsAdminConfigError', option })
  )
}

describe('resolveMetricsAdminOptions', () => {
  it('gives every default for no options at all', () => {
    for (const given of [undefined, null, {}]) {
      const resolved = resolveMetricsAdminOptions(given)
      expect(resolved).toMatchObject({
        storeUrl: undefined,
        authorization: undefined,
        selector: [],
        scrapeIntervalSeconds: 15,
        retentionHours: 360,
        maxWindowMs: 86_400_000,
        maxPoints: 1500,
        timeoutMs: 10_000,
        maxResponseBytes: 4 * 1024 * 1024,
        topN: 8,
        maxTopN: 20,
        isGlobal: false
      })
      expect(resolved.fetch).toBeUndefined()
      expect(Object.isFrozen(resolved)).toBe(true)
    }
  })

  it('accepts and normalises a store URL, keeping a path prefix', () => {
    expect(resolveMetricsAdminOptions({ storeUrl: 'http://prom.test:9090/' }).storeUrl).toBe(
      'http://prom.test:9090'
    )
    expect(resolveMetricsAdminOptions({ storeUrl: 'https://h.test/prometheus//' }).storeUrl).toBe(
      'https://h.test/prometheus'
    )
  })

  it.each([
    [42],
    ['not a url'],
    ['/relative'],
    ['ftp://h.test'],
    ['http://user:pw@h.test'],
    ['http://user@h.test'],
    ['http://h.test/?a=1'],
    ['http://h.test/?'],
    ['http://h.test/#frag'],
    ['http://h.test/#']
  ])('refuses the store URL %j without echoing it', (value) => {
    refused({ storeUrl: value }, 'storeUrl')
    try {
      resolveMetricsAdminOptions({ storeUrl: value })
    } catch (error) {
      expect(String((error as Error).message)).not.toContain('pw')
    }
  })

  it('validates the fixed selector', () => {
    expect(resolveMetricsAdminOptions({ selector: { service: 'api' } }).selector).toEqual([
      ['service', 'api']
    ])
    refused({ selector: 'x' }, 'selector')
    refused({ selector: { 'a-b': 'x' } }, 'selector')
    refused({ selector: { a: '' } }, 'selector')
    refused({ selector: { a: 'x'.repeat(257) } }, 'selector')
    refused({ selector: { a: 1 } }, 'selector')
  })

  it.each([
    ['scrapeIntervalSeconds', 0],
    ['scrapeIntervalSeconds', 3601],
    ['retentionHours', 1.5],
    ['maxWindowMs', -1],
    ['maxPoints', 11_001],
    ['timeoutMs', '10'],
    ['maxResponseBytes', Number.NaN],
    ['topN', 0],
    ['maxTopN', 51]
  ])('refuses %s = %j', (option, value) => {
    refused({ [option]: value }, option)
  })

  it('refuses a topN above maxTopN', () => {
    refused({ topN: 10, maxTopN: 5 }, 'topN')
  })

  it('refuses the wrong kinds of the remaining options', () => {
    refused('x', 'options')
    refused([], 'options')
    refused({ nope: 1 }, 'options')
    refused({ authorization: '' }, 'authorization')
    refused({ authorization: 3 }, 'authorization')
    refused({ fetch: 'x' }, 'fetch')
    refused({ isGlobal: 'yes' }, 'isGlobal')
  })

  it('keeps what is valid', () => {
    const fetcher = jest.fn()
    const resolved = resolveMetricsAdminOptions({
      authorization: 'Bearer t',
      fetch: fetcher as unknown as typeof fetch,
      isGlobal: true,
      topN: 3,
      maxTopN: 4
    })
    expect(resolved).toMatchObject({
      authorization: 'Bearer t',
      isGlobal: true,
      topN: 3,
      maxTopN: 4
    })
    expect(resolved.fetch).toBe(fetcher)
  })

  it('says what a label name is', () => {
    expect(isLabelName('route')).toBe(true)
    expect(isLabelName('__x')).toBe(false)
    expect(isLabelName('1x')).toBe(false)
    expect(new MetricsAdminConfigError('x', 'y').message).toBe('metrics-admin option x y')
  })
})
