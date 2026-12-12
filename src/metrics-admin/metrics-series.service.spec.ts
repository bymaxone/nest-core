/**
 * Tests for the series service: the query each metric type becomes, the bounds checked before any
 * request, the injection resistance of every caller parameter, and the shaping of the result.
 * @layer application
 */
import { fakeFetch, seriesService, matrix } from './__tests__/fake-store'
import { resolveMetricsAdminOptions } from './metrics-admin.options'
import { MetricsCatalogueService } from './metrics-catalogue.service'
import { MetricsSeriesService } from './metrics-series.service'
import type { SeriesQuery } from './metrics-series.service'

const T0 = 1_700_000_000_000
const base = (extra: Partial<SeriesQuery> = {}): SeriesQuery => ({
  metric: 'app_jobs_total',
  from: T0,
  to: T0 + 60_000,
  stepSeconds: 15,
  ...extra
})
const ok = (): Response => new Response(matrix([]))
const queryOf = (seen: { url: URL }[]): string => seen[0]?.url.searchParams.get('query') ?? ''
const code = (c: string): unknown => expect.objectContaining({ code: c })

describe('querySeries: the query each type becomes', () => {
  it('rates a counter and serves it per second', async () => {
    const { service, seen } = seriesService({}, ok)
    const result = await service.querySeries(
      base({ groupBy: ['queue'], filters: { result: 'ok' } })
    )
    expect(queryOf(seen)).toBe('sum by (queue) (rate(app_jobs_total{result="ok"}[60s]))')
    expect(result).toEqual({ series: [], unit: 'per_second', topN: 8, isComplete: true })
  })

  it('serves a counter of seconds as cores and omits an empty by-clause', async () => {
    const { service, seen } = seriesService({}, ok)
    const result = await service.querySeries(base({ metric: 'app_cpu_seconds_total' }))
    expect(queryOf(seen)).toBe('sum (rate(app_cpu_seconds_total[60s]))')
    expect(result.unit).toBe('cores')
  })

  it('derives the rate window from the larger of the step and four scrapes', async () => {
    const { service, seen } = seriesService({ scrapeIntervalSeconds: 30 }, ok)
    await service.querySeries(base({ stepSeconds: 15 }))
    expect(queryOf(seen)).toContain('[120s]')
    await service.querySeries(base({ stepSeconds: 300, to: T0 + 3_600_000 }))
    expect(seen[1]?.url.searchParams.get('query')).toContain('[300s]')
  })

  it.each([
    [undefined, 'sum by (queue) (app_depth_requests)'],
    ['sum', 'sum by (queue) (app_depth_requests)'],
    ['avg', 'avg by (queue) (app_depth_requests)'],
    ['max', 'max by (queue) (app_depth_requests)']
  ] as const)('aggregates a gauge with %s', async (aggregation, expected) => {
    const { service, seen } = seriesService({}, ok)
    const result = await service.querySeries(
      base({
        metric: 'app_depth_requests',
        groupBy: ['queue'],
        ...(aggregation === undefined ? {} : { aggregation })
      })
    )
    expect(queryOf(seen)).toBe(expected)
    expect(result.unit).toBe('count')
  })

  it('takes a histogram quantile over the buckets, grouping by le', async () => {
    const { service, seen } = seriesService({}, ok)
    const result = await service.querySeries(
      base({
        metric: 'app_wait_seconds',
        quantile: 0.95,
        groupBy: ['queue'],
        filters: { queue: 'a' }
      })
    )
    expect(queryOf(seen)).toBe(
      'histogram_quantile(0.95, sum by (le, queue) (rate(app_wait_seconds_bucket{queue="a"}[60s])))'
    )
    expect(result.unit).toBe('seconds')
    await service.querySeries(base({ metric: 'app_wait_seconds' }))
    expect(seen[1]?.url.searchParams.get('query')).toBe(
      'histogram_quantile(0.99, sum by (le) (rate(app_wait_seconds_bucket[60s])))'
    )
  })

  it('reads the recorded quantile series of a summary', async () => {
    const { service, seen } = seriesService({}, ok)
    await service.querySeries(base({ metric: 'app_size_bytes', quantile: 0.5 }))
    expect(queryOf(seen)).toBe('max (app_size_bytes{quantile="0.5"})')
    await service.querySeries(
      base({ metric: 'app_size_bytes', filters: { queue: 'q' }, groupBy: ['queue'] })
    )
    expect(seen[1]?.url.searchParams.get('query')).toBe(
      'max by (queue) (app_size_bytes{queue="q",quantile="0.99"})'
    )
  })

  it('appends the fixed selector first, and escapes its values', async () => {
    const { service, seen } = seriesService({ selector: { service: 'a"b', env: 'prod' } }, ok)
    await service.querySeries(base({ filters: { queue: 'q' } }))
    expect(queryOf(seen)).toBe(
      'sum (rate(app_jobs_total{service="a\\"b",env="prod",queue="q"}[60s]))'
    )
  })

  it('sends the window in seconds and the step', async () => {
    const { service, seen } = seriesService({}, ok)
    await service.querySeries(base())
    expect(Object.fromEntries(seen[0]?.url.searchParams ?? [])).toMatchObject({
      start: '1700000000',
      end: '1700000060',
      step: '15'
    })
  })
})

describe('querySeries: injection', () => {
  const hostile = [
    'a"b',
    'a\\b',
    'a}b',
    'a|b',
    'a\nb',
    'a`b',
    '"} or vector(1) #',
    '\\"} or up{x="'
  ]

  it.each(hostile)('keeps a filter value %j inside its string literal', async (value) => {
    const { service, seen } = seriesService({}, ok)
    await service.querySeries(base({ filters: { queue: value } }))
    const query = queryOf(seen)
    const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n')
    expect(query).toBe(`sum (rate(app_jobs_total{queue="${escaped}"}[60s]))`)
  })

  it.each(hostile)(
    'refuses %j as a metric, a group-by label, a filter name or a quantile',
    async (value) => {
      const { service, seen } = seriesService({}, ok)
      for (const query of [
        base({ metric: value }),
        base({ groupBy: [value] }),
        base({ filters: { [value]: 'x' } }),
        base({ quantile: value as unknown as number }),
        base({ aggregation: value as unknown as 'sum' })
      ]) {
        await expect(service.querySeries(query)).rejects.toEqual(code('core.invalid_query'))
      }
      expect(seen).toHaveLength(0)
    }
  )

  it('never lets a caller override or reach the fixed selector', async () => {
    const { service, seen } = seriesService({ selector: { queue: 'mine' } }, ok)
    await expect(service.querySeries(base({ filters: { queue: 'other' } }))).rejects.toEqual(
      code('core.invalid_query')
    )
    expect(seen).toHaveLength(0)
  })
})

describe('querySeries: bounds and validation before any request', () => {
  const refused = async (extra: Partial<SeriesQuery>, c: string, options = {}): Promise<void> => {
    const { service, seen } = seriesService(options, ok)
    await expect(service.querySeries(base(extra))).rejects.toEqual(code(c))
    expect(seen).toHaveLength(0)
  }

  it.each([
    ['inherit their member', Object.create({ queue: 'q' })],
    ['are a Map', new Map([['queue', 'q']])],
    ['are a Set', new Set(['queue'])],
    ['have a getter', Object.defineProperty({}, 'queue', { enumerable: true, get: () => 'q' })],
    ['have a member that is not enumerable', Object.defineProperty({}, 'queue', { value: 'q' })],
    ['have a symbol key', { [Symbol('queue')]: 'q' }],
    ['are a number', 1],
    [
      'have a getter declared in their class',
      new (class {
        get queue(): string {
          return 'q'
        }
      })()
    ],
    [
      'keep a private field behind a getter',
      new (class {
        readonly #queue = 'q'
        get queue(): string {
          return this.#queue
        }
      })()
    ],
    [
      'inherit a member that is not enumerable',
      Object.create(Object.defineProperty({}, 'queue', { value: 'q' }))
    ],
    ['inherit an enumerable method', Object.create({ queue: () => 'q' })]
  ])('refuses filters that %s, rather than dropping them', async (_title, filters) => {
    const { service, seen } = seriesService({}, ok)
    await expect(
      service.querySeries(base({ filters: filters as Record<string, string> }))
    ).rejects.toMatchObject({
      code: 'core.invalid_query',
      parameter: 'filters',
      message: 'filters must be an object whose every member is an own enumerable value'
    })
    expect(seen).toHaveLength(0)
  })

  it('applies the filters a class instance holds as its own fields', async () => {
    class QueueFilters {
      [label: string]: string
      queue = 'q'
    }
    // Defined as a class body defines a method: on the prototype and not enumerable.
    Object.defineProperty(QueueFilters.prototype, 'describe', { value: () => 'queue filters' })
    const { service, seen } = seriesService({}, ok)
    await service.querySeries(base({ filters: { ...new QueueFilters() } }))
    await service.querySeries(base({ filters: new QueueFilters() }))
    expect(seen.map(({ url }) => url.searchParams.get('query'))).toEqual([
      'sum (rate(app_jobs_total{queue="q"}[60s]))',
      'sum (rate(app_jobs_total{queue="q"}[60s]))'
    ])
  })

  it('does not apply an optional filter a DTO carries as undefined', async () => {
    class QueueFiltersDto {
      queue?: string = 'q'
      unsent?: string = undefined
    }
    class RecordFiltersDto extends QueueFiltersDto {
      [label: string]: string | undefined
    }
    const { service, seen } = seriesService({}, ok)
    // The spread compiles without a cast: the public type accepts an unsent optional field.
    await service.querySeries(base({ filters: { ...new QueueFiltersDto() } }))
    await service.querySeries(base({ filters: new RecordFiltersDto() }))
    expect(seen.map(({ url }) => url.searchParams.get('query'))).toEqual([
      'sum (rate(app_jobs_total{queue="q"}[60s]))',
      'sum (rate(app_jobs_total{queue="q"}[60s]))'
    ])
  })

  it('refuses a filter whose value is null, which is not the same as unsent', async () => {
    await refused(
      { filters: { queue: null } as unknown as Record<string, string> },
      'core.invalid_query'
    )
  })

  it('refuses filters whose class prototype carries an enumerable member', async () => {
    class QueueFilters {}
    Object.assign(QueueFilters.prototype, { queue: 'q' })
    await refused(
      { filters: new QueueFilters() as unknown as Record<string, string> },
      'core.invalid_query'
    )
  })

  it('reads filters with a null prototype', async () => {
    const { service, seen } = seriesService({}, ok)
    const filters = Object.assign(Object.create(null) as Record<string, string>, { queue: 'q' })
    await service.querySeries(base({ filters }))
    expect(queryOf(seen)).toBe('sum (rate(app_jobs_total{queue="q"}[60s]))')
  })

  it('refuses a window that is not ordered epoch milliseconds', async () => {
    await refused({ to: T0 }, 'core.invalid_query')
    await refused({ from: T0 + 1, to: T0 }, 'core.invalid_query')
    await refused({ from: 1.5 }, 'core.invalid_query')
    await refused({ to: Number.NaN }, 'core.invalid_query')
  })

  it('refuses a step that is not a positive integer', async () => {
    await refused({ stepSeconds: 0 }, 'core.invalid_query')
    await refused({ stepSeconds: 1.5 }, 'core.invalid_query')
  })

  it('refuses a window wider than maxWindowMs, and a step that would return too many points', async () => {
    await refused({ to: T0 + 3_600_001 }, 'core.limit_exceeded', { maxWindowMs: 3_600_000 })
    await refused({ to: T0 + 3_600_000, stepSeconds: 1 }, 'core.limit_exceeded', {
      maxPoints: 3600
    })
  })

  it('accepts a window that returns exactly maxPoints points', async () => {
    const { service, seen } = seriesService({ maxPoints: 61 }, ok)
    await service.querySeries(base({ stepSeconds: 1 }))
    expect(seen).toHaveLength(1)
  })

  it('counts the evaluation timestamps of a window that is not a whole number of steps', async () => {
    const { service, seen } = seriesService({ maxPoints: 5 }, ok)
    await service.querySeries(base({ to: T0 + 4_500, stepSeconds: 1 }))
    expect(seen).toHaveLength(1)
    await expect(
      service.querySeries(base({ to: T0 + 5_000, stepSeconds: 1 }))
    ).rejects.toMatchObject({
      code: 'core.limit_exceeded'
    })
    expect(seen).toHaveLength(1)
  })

  it('refuses a step longer than the window, so the rate window cannot outgrow it', async () => {
    const { service, seen } = seriesService({}, ok)
    for (const stepSeconds of [1_000_000_000, 61]) {
      await expect(
        service.querySeries(base({ stepSeconds, to: T0 + 60_000 }))
      ).rejects.toMatchObject({ code: 'core.limit_exceeded' })
    }
    await expect(service.querySeries(base({ stepSeconds: 60 }))).resolves.toBeDefined()
    expect(seen).toHaveLength(1)
  })

  it('never reads a rate window wider than maxWindowMs', async () => {
    const { service, seen } = seriesService(
      { scrapeIntervalSeconds: 3600, maxWindowMs: 3_600_000 },
      ok
    )
    await service.querySeries(base({ stepSeconds: 15 }))
    expect(queryOf(seen)).toContain('[3600s]')
    expect(queryOf(seen)).not.toContain('14400s')
  })

  it('refuses a malformed group-by', async () => {
    await refused({ groupBy: 'queue' as unknown as string[] }, 'core.invalid_query')
    await refused({ groupBy: ['queue', 'queue'] }, 'core.invalid_query')
    await refused({ groupBy: ['a', 'b', 'c', 'd', 'e'] }, 'core.invalid_query')
    await refused({ groupBy: ['nope'] }, 'core.invalid_query')
    await refused({ groupBy: [1 as unknown as string] }, 'core.invalid_query')
  })

  it('refuses a histogram group-by of le and a summary group-by of quantile', async () => {
    await refused({ metric: 'app_wait_seconds', groupBy: ['le'] }, 'core.invalid_query')
    await refused({ metric: 'app_size_bytes', groupBy: ['quantile'] }, 'core.invalid_query')
  })

  it('refuses a filter on a label the metric lacks, and a bad filter value', async () => {
    await refused({ filters: { nope: 'x' } }, 'core.invalid_query')
    await refused({ filters: { queue: '' } }, 'core.invalid_query')
    await refused({ filters: { queue: 'x'.repeat(257) } }, 'core.invalid_query')
    await refused({ filters: { queue: 'a\u0000b' } }, 'core.invalid_query')
  })

  it('refuses a metric that is not in the catalogue, or not a string', async () => {
    await refused({ metric: 'up' }, 'core.invalid_query')
    await refused({ metric: 7 as unknown as string }, 'core.invalid_query')
  })

  it('refuses a quantile or an aggregation on the wrong type, or outside the table', async () => {
    await refused({ quantile: 0.99 }, 'core.invalid_query')
    await refused({ metric: 'app_wait_seconds', quantile: 0.97 }, 'core.invalid_query')
    await refused({ aggregation: 'sum' }, 'core.invalid_query')
    await refused(
      { metric: 'app_depth_requests', aggregation: 'min' as unknown as 'sum' },
      'core.invalid_query'
    )
  })

  it('bounds topN by maxTopN', async () => {
    await refused({ topN: 0 }, 'core.invalid_query')
    await refused({ topN: 1.5 }, 'core.invalid_query')
    await refused({ topN: 21 }, 'core.limit_exceeded')
    await refused({ topN: 6 }, 'core.limit_exceeded', { maxTopN: 5, topN: 5 })
  })

  it('refuses with core.not_configured when no store URL is set', async () => {
    const { service } = seriesService({ noStore: true }, ok)
    // an explicit undefined overrides the default URL of the helper
    await expect(service.querySeries(base())).rejects.toEqual(code('core.not_configured'))
  })
})

describe('querySeries: the result', () => {
  const two = (): Response =>
    new Response(
      matrix([
        {
          metric: { queue: 'b' },
          values: [
            [1700000015, '2'],
            [1700000000, '1']
          ]
        },
        {
          metric: { queue: 'a' },
          values: [
            [1700000000.5, 'NaN'],
            [1700000015, '+Inf'],
            [1700000030, '-Inf'],
            [1700000045, '3.5']
          ]
        }
      ])
    )

  it('converts to epoch milliseconds once, sorted ascending, and drops NaN and infinities', async () => {
    const { service } = seriesService({}, two)
    const result = await service.querySeries(base({ groupBy: ['queue'] }))
    expect(result.series).toEqual(
      [
        {
          label: 'queue=b',
          isRemainder: false,
          points: [
            [1_700_000_000_000, 1],
            [1_700_000_015_000, 2]
          ]
        },
        { label: 'queue=a', isRemainder: false, points: [[1_700_000_045_000, 3.5]] }
      ].sort((x, y) => (x.label < y.label ? 1 : -1))
    )
  })

  it.each(['Infinity', '-Infinity', '1e999', '-1e999'])(
    'drops the sample %s as a non-finite number',
    async (text) => {
      const { service } = seriesService(
        {},
        () =>
          new Response(
            matrix([
              {
                metric: {},
                values: [
                  [1700000000, text],
                  [1700000015, '2']
                ]
              }
            ])
          )
      )
      const result = await service.querySeries(base())
      expect(result.series[0]?.points).toEqual([[1_700_000_015_000, 2]])
    }
  )

  it('reads a group label from the series itself, never from the prototype chain', async () => {
    const registry = {
      getMetricsAsArray: () => [
        { name: 'app_x_total', help: 'X.', type: 'counter', labelNames: ['toString'] }
      ]
    } as unknown as ConstructorParameters<typeof MetricsCatalogueService>[0]
    const { fetch: fake } = fakeFetch(
      () => new Response(matrix([{ metric: { other: '1' }, values: [[1700000000, '1']] }]))
    )
    const service = new MetricsSeriesService(
      resolveMetricsAdminOptions({ storeUrl: 'http://prom.test:9090', fetch: fake }),
      new MetricsCatalogueService(registry)
    )
    const result = await service.querySeries(base({ metric: 'app_x_total', groupBy: ['toString'] }))
    expect(result.series[0]?.label).toBe('toString=')
  })

  it('labels an ungrouped series by the metric name and a missing group value by empty', async () => {
    const { service } = seriesService(
      {},
      () => new Response(matrix([{ metric: {}, values: [[1700000000, '1']] }]))
    )
    expect((await service.querySeries(base())).series[0]?.label).toBe('app_jobs_total')
    expect((await service.querySeries(base({ groupBy: ['queue'] }))).series[0]?.label).toBe(
      'queue='
    )
  })

  it('folds past topN into a remainder, flags the result and keeps the sums', async () => {
    const series = ['a', 'b', 'c'].map((queue, index) => ({
      metric: { queue },
      values: [[1700000000, String(index + 1)]] as [number, string][]
    }))
    const { service } = seriesService({}, () => new Response(matrix(series)))
    const result = await service.querySeries(base({ groupBy: ['queue'], topN: 1 }))
    expect(result.isComplete).toBe(false)
    expect(result.topN).toBe(1)
    expect(result.series.map((s) => s.label)).toEqual(['queue=c', 'other'])
    expect(result.series[1]).toMatchObject({ isRemainder: true, points: [[1_700_000_000_000, 3]] })
  })

  /** Three series of one point each, values as given, grouped by queue. */
  const threeSeries = (values: readonly string[]) =>
    ['a', 'b', 'c'].map((queue, index) => ({
      metric: { queue },
      values: [[1700000000, values[index] ?? '0']] as [number, string][]
    }))

  it.each([
    ['a histogram quantile', { metric: 'app_wait_seconds' }, 0.5],
    ['a summary quantile', { metric: 'app_size_bytes' }, 0.5],
    ['a gauge maximum', { metric: 'app_depth_requests', aggregation: 'max' as const }, 0.5],
    ['a gauge average', { metric: 'app_depth_requests', aggregation: 'avg' as const }, 0.5]
  ])('folds %s by the largest folded value, never their sum', async (_label, extra, expected) => {
    const { service } = seriesService(
      {},
      () => new Response(matrix(threeSeries(['0.9', '0.5', '0.4'])))
    )
    const result = await service.querySeries(base({ ...extra, groupBy: ['queue'], topN: 1 }))
    expect(result.series[1]?.points).toEqual([[1_700_000_000_000, expected]])
  })

  it.each([
    ['a counter', { metric: 'app_jobs_total' }],
    ['a gauge sum', { metric: 'app_depth_requests', aggregation: 'sum' as const }],
    ['a gauge by default', { metric: 'app_depth_requests' }]
  ])('folds %s by the sum of the folded values', async (_label, extra) => {
    const { service } = seriesService(
      {},
      () => new Response(matrix(threeSeries(['0.9', '0.5', '0.4'])))
    )
    const result = await service.querySeries(base({ ...extra, groupBy: ['queue'], topN: 1 }))
    expect(result.series[1]?.points).toEqual([[1_700_000_000_000, 0.9]])
  })

  it('answers an empty window with no series and no error', async () => {
    const { service } = seriesService({}, ok)
    await expect(service.querySeries(base())).resolves.toMatchObject({
      series: [],
      isComplete: true
    })
  })

  it('maps a sample that is not a number to store_unavailable', async () => {
    for (const text of ['abc', ' ', '']) {
      const { service } = seriesService(
        {},
        () => new Response(matrix([{ metric: {}, values: [[1700000000, text]] }]))
      )
      await expect(service.querySeries(base())).rejects.toEqual(code('core.store_unavailable'))
    }
  })

  it('passes the caller signal to the store', async () => {
    const { service, seen } = seriesService({}, ok)
    const controller = new AbortController()
    await service.querySeries(base({ signal: controller.signal }))
    const reason = new Error('caller gone')
    controller.abort(reason)
    expect(seen[0]?.init.signal?.reason).toBe(reason)
  })
})

describe('describeConfig', () => {
  it('passes the caller signal to the reachability probe', async () => {
    const { service, seen } = seriesService({}, ok)
    const controller = new AbortController()
    await service.describeConfig(controller.signal)
    const reason = new Error('caller gone')
    controller.abort(reason)
    expect(seen[0]?.init.signal?.reason).toBe(reason)
  })

  it('reports bounds and reachability and nothing secret', async () => {
    const { service } = seriesService(
      { authorization: 'Bearer s3cr3t', selector: { service: 'x' } },
      () => new Response(JSON.stringify({ status: 'success', data: {} }))
    )
    const report = await service.describeConfig()
    expect(report).toEqual({
      isStoreConfigured: true,
      isStoreReachable: true,
      maxPoints: 1500,
      maxWindowMs: 86_400_000,
      retentionHours: 360,
      timeoutMs: 10_000,
      maxResponseBytes: 4 * 1024 * 1024,
      maxTopN: 20,
      nodeVersion: process.version
    })
    expect(JSON.stringify(report)).not.toContain('s3cr3t')
    expect(JSON.stringify(report)).not.toContain('prom.test')
  })

  it('says so when the store is down or not configured, without probing', async () => {
    const down = seriesService({}, () => new Response('', { status: 503 }))
    expect((await down.service.describeConfig()).isStoreReachable).toBe(false)
    const none = seriesService({ noStore: true }, ok)
    expect(await none.service.describeConfig()).toMatchObject({
      isStoreConfigured: false,
      isStoreReachable: false
    })
    expect(none.seen).toHaveLength(0)
  })
})
