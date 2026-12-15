/**
 * Tests for `RefusalSketch`: the bounded record of who was refused most.
 *
 * Layer: unit.
 * Goal: it never holds more than its capacity, evicts the least refused first and says so, forgets
 * an entry a window after its last refusal, keeps no unmasked tracker and holds its store key apart.
 * Mocks: jest fake timers for the window.
 */
import { inspect } from 'node:util'

import { RefusalSketch } from './rate-limit.sketch'
import type { Refusal } from './rate-limit.sketch'

const WINDOW_MS = 60_000
const sketches: RefusalSketch[] = []

/** A sketch of `capacity` entries over the test window. */
function sketchOf(capacity: number): RefusalSketch {
  const sketch = new RefusalSketch(capacity, WINDOW_MS)
  sketches.push(sketch)
  return sketch
}

/** A refusal of an anonymous client whose entry is `id`. */
function refusal(id: string, extra: Partial<Refusal> = {}): Refusal {
  return {
    key: `key-${id}`,
    entryId: id,
    bucket: 'main',
    keyKind: 'address',
    tracker: 'ip:203.0.113.42',
    tenantId: undefined,
    route: '/a',
    ...extra
  }
}

/** The entry ids of a read, in order. */
function ids(sketch: RefusalSketch): string[] {
  return sketch.top({ limit: 50 }).map(({ entryId }) => entryId)
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-01-01T00:00:00.000Z') })
})

afterEach(() => {
  sketches.splice(0).forEach((sketch) => sketch.stop())
  jest.useRealTimers()
})

it('reads one entry with its count, its last instant and its last route', () => {
  const sketch = sketchOf(10)
  sketch.record(refusal('one'))
  jest.advanceTimersByTime(5)
  sketch.record(refusal('one', { route: '/b/:id' }))
  const [entry] = sketch.top({ limit: 10 })
  expect(entry).toStrictEqual({
    entryId: 'one',
    bucket: 'main',
    keyKind: 'address',
    client: '203.0.113.x',
    refusals: 2,
    lastRefusedAt: '2026-01-01T00:00:00.005Z',
    lastRoute: '/b/:id'
  })
  expect(Object.isFrozen(entry)).toBe(true)
})

it('sorts by refusals, then by the latest', () => {
  const sketch = sketchOf(10)
  for (const id of ['twice', 'older', 'newer', 'twice']) {
    sketch.record(refusal(id))
    jest.advanceTimersByTime(1)
  }
  expect(ids(sketch)).toStrictEqual(['twice', 'newer', 'older'])
  expect(sketch.top({ limit: 1 }).map(({ entryId }) => entryId)).toStrictEqual(['twice'])
})

it('filters by bucket, and by tenant to subjects of that tenant only', () => {
  const sketch = sketchOf(10)
  sketch.record(refusal('address'))
  sketch.record(refusal('tight', { bucket: 'tight' }))
  sketch.record(refusal('mine', { keyKind: 'subject', tracker: 'u:t1:a', tenantId: 't1' }))
  sketch.record(refusal('theirs', { keyKind: 'subject', tracker: 'u:t2:a', tenantId: 't2' }))
  const byTenant = sketch.top({ limit: 50, tenantId: 't1' })
  expect(byTenant.map(({ entryId, tenantId }) => [entryId, tenantId])).toStrictEqual([
    ['mine', 't1']
  ])
  expect(sketch.top({ limit: 50, bucket: 'tight' }).map(({ entryId }) => entryId)).toStrictEqual([
    'tight'
  ])
})

it('evicts the least refused, counts the newcomer above it and reports the gap', () => {
  const sketch = sketchOf(2)
  sketch.record(refusal('often'))
  sketch.record(refusal('often'))
  sketch.record(refusal('often'))
  sketch.record(refusal('once'))
  expect(sketch.isComplete()).toBe(true)
  sketch.record(refusal('next'))
  expect(sketch.top({ limit: 50 }).map((entry) => [entry.entryId, entry.refusals])).toStrictEqual([
    ['often', 3],
    ['next', 2]
  ])
  expect(sketch.isComplete()).toBe(false)
})

it('is complete again one window after the last eviction', () => {
  const sketch = sketchOf(1)
  sketch.record(refusal('a'))
  sketch.record(refusal('b'))
  jest.advanceTimersByTime(WINDOW_MS - 1)
  expect(sketch.isComplete()).toBe(false)
  jest.advanceTimersByTime(1)
  expect(sketch.isComplete()).toBe(true)
})

it('evicts in rank order as counts move', () => {
  const sketch = sketchOf(3)
  for (const id of ['a', 'b', 'c', 'a', 'b', 'c', 'c']) sketch.record(refusal(id))
  jest.advanceTimersByTime(1)
  sketch.record(refusal('d'))
  expect(ids(sketch)).toStrictEqual(['d', 'c', 'b'])
  sketch.record(refusal('e'))
  expect(ids(sketch).sort()).toStrictEqual(['c', 'd', 'e'])
})

it('drops an entry one window after its last refusal and starts it again from one', () => {
  const sketch = sketchOf(10)
  sketch.record(refusal('one'))
  sketch.record(refusal('one'))
  jest.advanceTimersByTime(WINDOW_MS - 1)
  expect(ids(sketch)).toStrictEqual(['one'])
  jest.advanceTimersByTime(1)
  expect(ids(sketch)).toStrictEqual([])
  sketch.record(refusal('one'))
  expect(sketch.top({ limit: 1 })[0]?.refusals).toBe(1)
})

it('starts again an expired entry that no read or sweep has dropped', () => {
  const sketch = sketchOf(10)
  jest.advanceTimersByTime(1)
  sketch.record(refusal('one'))
  sketch.record(refusal('one'))
  jest.advanceTimersByTime(WINDOW_MS)
  sketch.record(refusal('one'))
  expect(sketch.top({ limit: 1 })[0]?.refusals).toBe(1)
})

it('takes the room of expired entries without counting it an eviction', () => {
  const sketch = sketchOf(2)
  jest.advanceTimersByTime(1)
  sketch.record(refusal('a'))
  sketch.record(refusal('b'))
  jest.advanceTimersByTime(WINDOW_MS)
  sketch.record(refusal('c'))
  expect(sketch.top({ limit: 50 }).map((entry) => [entry.entryId, entry.refusals])).toStrictEqual([
    ['c', 1]
  ])
  expect(sketch.isComplete()).toBe(true)
})

it('sweeps on a timer of one window, which holds no process open', () => {
  const timer = setInterval(() => undefined, WINDOW_MS)
  const unref = jest.spyOn(timer, 'unref')
  const interval = jest.spyOn(global, 'setInterval').mockReturnValueOnce(timer)
  sketchOf(10)
  expect(interval).toHaveBeenCalledWith(expect.any(Function), WINDOW_MS)
  expect(unref).toHaveBeenCalledTimes(1)
  interval.mockRestore()
  clearInterval(timer)
})

it('frees what expired when the timer fires, and stops the timer on stop', () => {
  const sketch = sketchOf(10)
  sketch.record(refusal('one'))
  expect(sketch.size).toBe(1)
  jest.advanceTimersByTime(WINDOW_MS)
  expect(sketch.size).toBe(0)
  sketch.stop()
  expect(jest.getTimerCount()).toBe(0)
})

it('never exceeds its capacity under 100,000 distinct addresses', () => {
  const sketch = sketchOf(500)
  for (let index = 0; index < 100_000; index += 1) {
    const tracker = `ip:10.${(index >> 16) & 255}.${(index >> 8) & 255}.${index & 255}`
    sketch.record(refusal(`k${index}`, { tracker }))
  }
  expect(sketch.size).toBe(500)
  expect(sketch.isComplete()).toBe(false)
})

it('keeps no unmasked tracker', () => {
  const sketch = sketchOf(10)
  sketch.record(refusal('a', { tracker: 'ip:198.51.100.77' }))
  sketch.record(refusal('s', { keyKind: 'subject', tracker: 'u:t1:sentinel-id', tenantId: 't1' }))
  const held = JSON.stringify([...Reflect.get(sketch, 'entries').values()])
  expect(held).toContain('198.51.100.x')
  expect(held).not.toContain('198.51.100.77')
  expect(held).not.toContain('sentinel-id')
})

describe('the store key', () => {
  const KEY = 'tenant-9:subject:SECRET-KEY-VALUE'

  it('is returned by keyOf and appears in no read, serialisation or inspection', () => {
    const sketch = sketchOf(10)
    sketch.record(refusal('one', { key: KEY }))

    expect(sketch.keyOf('one')).toBe(KEY)
    const seen = [
      JSON.stringify(sketch.top({ limit: 10 })),
      JSON.stringify(sketch.peek('one')),
      JSON.stringify(sketch),
      inspect(sketch, { depth: null, showHidden: true }),
      inspect(sketch.top({ limit: 10 }), { depth: null, showHidden: true })
    ].join('\n')
    expect(seen).not.toContain('SECRET-KEY-VALUE')
  })

  it('is the one of the first refusal of an entry, whatever a later one carries', () => {
    const sketch = sketchOf(10)
    sketch.record(refusal('one', { key: KEY }))
    sketch.record(refusal('one', { key: 'other' }))

    expect(sketch.keyOf('one')).toBe(KEY)
  })
})

describe('peek, keyOf and watch', () => {
  it('describe a held entry without its key', () => {
    const sketch = sketchOf(10)
    sketch.record(refusal('one'))

    expect(sketch.peek('one')).toStrictEqual({
      bucket: 'main',
      keyKind: 'address',
      client: '203.0.113.x'
    })
  })

  it('answer nothing for an entry that was never held', () => {
    const sketch = sketchOf(10)

    expect(sketch.peek('absent')).toBeUndefined()
    expect(sketch.keyOf('absent')).toBeUndefined()
  })

  it('answer nothing for an entry the sweep dropped', () => {
    const sketch = sketchOf(10)
    sketch.record(refusal('one'))
    jest.advanceTimersByTime(WINDOW_MS + 1)

    expect(sketch.peek('one')).toBeUndefined()
    expect(sketch.keyOf('one')).toBeUndefined()
    expect(ids(sketch)).toStrictEqual([])
  })

  it('watch forgets an entry from every read, and forgetting twice does nothing', () => {
    const sketch = sketchOf(10)
    sketch.record(refusal('one'))
    sketch.record(refusal('two'))
    const forget = sketch.watch('one')

    forget?.()
    forget?.()

    expect(sketch.watch('absent')).toBeUndefined()
    expect(ids(sketch)).toStrictEqual(['two'])
    expect(sketch.keyOf('one')).toBeUndefined()
  })

  it('watch keeps an entry refused again after it was taken', () => {
    const sketch = sketchOf(10)
    sketch.record(refusal('one'))
    const forget = sketch.watch('one')
    sketch.record(refusal('one'))

    forget?.()

    expect(ids(sketch)).toStrictEqual(['one'])
  })

  it('watch keeps a replacement of the entry that was evicted and recorded again', () => {
    const sketch = sketchOf(10)
    sketch.record(refusal('one'))
    const forget = sketch.watch('one')
    jest.advanceTimersByTime(WINDOW_MS + 1)
    expect(ids(sketch)).toStrictEqual([])
    sketch.record(refusal('one'))

    forget?.()

    expect(ids(sketch)).toStrictEqual(['one'])
  })

  it('leave room for a new entry once one is forgotten', () => {
    const sketch = sketchOf(1)
    sketch.record(refusal('one'))
    sketch.watch('one')?.()
    sketch.record(refusal('two'))

    expect(ids(sketch)).toStrictEqual(['two'])
  })
})
