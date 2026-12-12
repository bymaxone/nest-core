/**
 * Tests for the series service's published refusals: each names its parameter and states its
 * reason, a bound holds exactly at its limit, and a registry that exposes a name the grammar
 * refuses never reaches a query.
 * @layer application
 */
import { seriesService, matrix } from './__tests__/fake-store'
import type { StubMetric } from './__tests__/fake-store'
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

const WIDE: StubMetric = {
  name: 'app_wide_total',
  help: 'Wide.',
  type: 'counter',
  labelNames: ['a', 'b', 'c', 'd', 'e']
}
const REFUSALS: readonly [string, Partial<SeriesQuery>, string, string, string][] = [
  [
    'a metric that is not a string',
    { metric: 7 as never },
    'core.invalid_query',
    'metric',
    'metric must be a string'
  ],
  [
    'an unregistered metric',
    { metric: 'up' },
    'core.invalid_query',
    'metric',
    'metric is not a registered metric'
  ],
  [
    'an unordered window',
    { to: T0 },
    'core.invalid_query',
    'from',
    'from and to must be epoch milliseconds with to after from'
  ],
  [
    'a bad step',
    { stepSeconds: 0 },
    'core.invalid_query',
    'stepSeconds',
    'stepSeconds must be a positive integer'
  ],
  [
    'a window past maxWindowMs',
    { to: T0 + 7_200_000 },
    'core.limit_exceeded',
    'to',
    'to makes the window wider than maxWindowMs'
  ],
  [
    'a step past the window',
    { stepSeconds: 61 },
    'core.limit_exceeded',
    'stepSeconds',
    'stepSeconds is longer than the window'
  ],
  [
    'too many points',
    { to: T0 + 3_600_000, stepSeconds: 1 },
    'core.limit_exceeded',
    'stepSeconds',
    'stepSeconds would return more points than maxPoints'
  ],
  [
    'a group-by that is not a list',
    { groupBy: 'abc' as never },
    'core.invalid_query',
    'groupBy',
    'groupBy must be up to 4 distinct label names'
  ],
  [
    'a repeated group-by',
    { groupBy: ['queue', 'queue'] },
    'core.invalid_query',
    'groupBy',
    'groupBy must be up to 4 distinct label names'
  ],
  [
    'a group-by name that is not a string',
    { groupBy: [1 as never] },
    'core.invalid_query',
    'groupBy',
    'groupBy has a name that is not a string'
  ],
  [
    'a group-by label the metric lacks',
    { groupBy: ['nope'] },
    'core.invalid_query',
    'groupBy',
    'groupBy names a label the metric does not have'
  ],
  [
    'a filter label the metric lacks',
    { filters: { nope: 'x' } },
    'core.invalid_query',
    'filters',
    'filters names a label the metric does not have'
  ],
  [
    'an empty filter value',
    { filters: { queue: '' } },
    'core.invalid_query',
    'filters',
    'filters must be a string of 1 to 256 characters'
  ],
  [
    'a topN that is not positive',
    { topN: 0 },
    'core.invalid_query',
    'topN',
    'topN must be a positive integer'
  ],
  ['a topN past maxTopN', { topN: 21 }, 'core.limit_exceeded', 'topN', 'topN is above maxTopN'],
  [
    'a quantile on a counter',
    { quantile: 0.5 },
    'core.invalid_query',
    'quantile',
    'quantile applies to histograms and summaries only'
  ],
  [
    'a quantile off the table',
    { metric: 'app_wait_seconds', quantile: 0.97 },
    'core.invalid_query',
    'quantile',
    'quantile must be one of 0.5, 0.9, 0.95, 0.99'
  ],
  [
    'an aggregation on a counter',
    { aggregation: 'sum' },
    'core.invalid_query',
    'aggregation',
    'aggregation applies to gauges only'
  ],
  [
    'an unknown aggregation',
    { metric: 'app_depth_requests', aggregation: 'min' as never },
    'core.invalid_query',
    'aggregation',
    'aggregation must be sum, avg or max'
  ]
]

/** The `name=value` groups of a label: split on a comma no backslash escapes, each group unescaped. */
function readLabel(label: string): string[] {
  const groups: string[] = ['']
  for (let at = 0; at < label.length; at += 1) {
    const char = label.charAt(at)
    if (char === '\\') {
      at += 1
      groups[groups.length - 1] += label.charAt(at)
    } else if (char === ',') groups.push('')
    else groups[groups.length - 1] += char
  }
  return groups
}

describe('querySeries: what each refusal says', () => {
  it.each(REFUSALS)(
    'refuses %s naming its parameter and reason',
    async (_title, extra, c, parameter, message) => {
      const { service, seen } = seriesService({ maxWindowMs: 3_600_000, maxPoints: 3600 }, ok)
      await expect(service.querySeries(base(extra))).rejects.toMatchObject({
        code: c,
        parameter,
        message
      })
      expect(seen).toHaveLength(0)
    }
  )

  it('names the fixed selector when a filter tries to override it', async () => {
    const { service } = seriesService({ selector: { queue: 'a' } }, ok)
    await expect(service.querySeries(base({ filters: { queue: 'b' } }))).rejects.toMatchObject({
      code: 'core.invalid_query',
      parameter: 'filters',
      message: 'filters cannot override the fixed selector'
    })
  })

  it('states that the store is not configured, and refuses before it validates anything', async () => {
    const { service } = seriesService({ noStore: true }, ok)
    await expect(service.querySeries(base({ metric: 'up' }))).rejects.toMatchObject({
      code: 'core.not_configured',
      status: 503,
      message: 'the metrics store is not configured'
    })
  })
})

describe('querySeries: a bound holds exactly at its limit', () => {
  it('accepts a window of exactly maxWindowMs', async () => {
    const { service, seen } = seriesService({ maxWindowMs: 3_600_000 }, ok)
    await service.querySeries(base({ to: T0 + 3_600_000, stepSeconds: 60 }))
    expect(seen).toHaveLength(1)
  })

  it('accepts a topN of exactly maxTopN', async () => {
    const { service } = seriesService({ maxTopN: 5, topN: 5 }, ok)
    await expect(service.querySeries(base({ topN: 5 }))).resolves.toMatchObject({ topN: 5 })
  })

  it('accepts exactly four group-by labels and refuses a fifth that the metric has', async () => {
    const { service, seen } = seriesService({ metrics: [WIDE] }, ok)
    const metric = 'app_wide_total'
    await service.querySeries(base({ metric, groupBy: ['a', 'b', 'c', 'd'] }))
    expect(queryOf(seen)).toBe('sum by (a, b, c, d) (rate(app_wide_total[60s]))')
    await expect(
      service.querySeries(base({ metric, groupBy: ['a', 'b', 'c', 'd', 'e'] }))
    ).rejects.toMatchObject({ message: 'groupBy must be up to 4 distinct label names' })
  })
})

describe('querySeries: what a registry can expose', () => {
  it('serves a gauge named like a seconds counter in its own unit, never as cores', async () => {
    const gauge = { name: 'app_idle_seconds_total', help: 'Idle.', type: 'gauge', labelNames: [] }
    const { service } = seriesService({ metrics: [gauge] }, ok)
    const result = await service.querySeries(base({ metric: 'app_idle_seconds_total' }))
    expect(result.unit).toBe('seconds')
  })

  it('refuses a registered metric whose name the grammar does not allow', async () => {
    const bad = { name: 'bad name{', help: 'Bad.', type: 'counter', labelNames: [] }
    const { service, seen } = seriesService({ metrics: [bad] }, ok)
    await expect(service.querySeries(base({ metric: 'bad name{' }))).rejects.toMatchObject({
      code: 'core.invalid_query',
      parameter: 'metric',
      message: 'metric is not a metric name'
    })
    expect(seen).toHaveLength(0)
  })

  it('refuses a registered label whose name the grammar does not allow', async () => {
    const bad = { name: 'app_x_total', help: 'X.', type: 'counter', labelNames: ['bad-label'] }
    const { service, seen } = seriesService({ metrics: [bad] }, ok)
    for (const extra of [{ groupBy: ['bad-label'] }, { filters: { 'bad-label': 'v' } }]) {
      await expect(
        service.querySeries(base({ metric: 'app_x_total', ...extra }))
      ).rejects.toMatchObject({
        code: 'core.invalid_query',
        message: expect.stringContaining('has a name that is not a label name')
      })
    }
    expect(seen).toHaveLength(0)
  })
})

describe('querySeries: the shape of a result', () => {
  it('labels a series by every group-by label, comma separated', async () => {
    const { service } = seriesService(
      {},
      () => new Response(matrix([{ metric: { queue: 'a', result: 'ok' }, values: [[1, '2']] }]))
    )
    const result = await service.querySeries(base({ groupBy: ['queue', 'result'] }))
    expect(result.series[0]?.label).toBe('queue=a,result=ok')
  })

  it('gives two different groups two different labels when a value holds a comma and an equals sign', async () => {
    const { service } = seriesService(
      {},
      () =>
        new Response(
          matrix([
            { metric: { queue: 'a,result=b', result: 'c' }, values: [[1, '2']] },
            { metric: { queue: 'a', result: 'b,result=c' }, values: [[1, '3']] }
          ])
        )
    )
    const result = await service.querySeries(base({ groupBy: ['queue', 'result'], topN: 5 }))
    const labels = result.series.map((entry) => entry.label)
    expect(new Set(labels).size).toBe(2)
    expect(labels).toEqual(
      expect.arrayContaining(['queue=a\\,result\\=b,result=c', 'queue=a,result=b\\,result\\=c'])
    )
  })

  it.each(['a,b', 'x=y', 'back\\slash', 'a\\,b', '=,\\', 'plain'])(
    'writes the value %j so that splitting the label on an unescaped comma returns it',
    async (value) => {
      const { service } = seriesService(
        {},
        () => new Response(matrix([{ metric: { queue: value, result: 'z' }, values: [[1, '2']] }]))
      )
      const result = await service.querySeries(base({ groupBy: ['queue', 'result'] }))
      expect(readLabel(result.series[0]?.label ?? '')).toEqual([`queue=${value}`, 'result=z'])
    }
  )

  it('keeps the sample that is not a number on cause, in the library own words', async () => {
    const { service } = seriesService(
      {},
      () => new Response(matrix([{ metric: {}, values: [[1, '']] }]))
    )
    await expect(service.querySeries(base())).rejects.toMatchObject({
      code: 'core.store_unavailable',
      cause: expect.objectContaining({ message: 'sample is not a number' })
    })
  })
})
