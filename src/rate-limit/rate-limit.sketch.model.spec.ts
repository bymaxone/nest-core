/**
 * Tests for `RefusalSketch` against a plain reference model.
 *
 * Layer: unit.
 * Goal: for any sequence of refusals, reads and elapsed time, the sketch holds the entries, counts
 * and completeness the model derives from the written rules: the least refused entry leaves first,
 * the one that reached that count earliest among equals; an entry past the window is gone; a full
 * sketch sweeps at most once a second before it evicts.
 * Mocks: jest fake timers for the clock.
 */
import { RefusalSketch } from './rate-limit.sketch'

const WINDOW_MS = 5000
const SWEEP_MS = 1000
const IDS = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
const STEPS_MS = [0, 0, 1, 500, 999, 1000, 1001, 2500, 4999, 5000, 7000]

interface Held {
  refusals: number
  seenAt: number
  rankedAt: number
}

/** The rules of the sketch written as a scan, with no ranks and no `lowest`. */
class Model {
  readonly held = new Map<string, Held>()
  evictedAt = -Infinity
  sweptAt = -Infinity
  private order = 0

  constructor(
    private readonly capacity: number,
    private nextTick: number
  ) {}

  /** Run the interval sweeps that fell between the last call and `now`. */
  tickTo(now: number): void {
    while (this.nextTick <= now) {
      this.sweep(this.nextTick)
      this.nextTick += WINDOW_MS
    }
  }

  sweep(now: number): void {
    this.sweptAt = now
    for (const [id, entry] of this.held) {
      if (now - entry.seenAt >= WINDOW_MS) this.held.delete(id)
    }
  }

  record(id: string, now: number): void {
    const entry = this.held.get(id)
    if (entry !== undefined && now - entry.seenAt >= WINDOW_MS) this.held.delete(id)
    const kept = this.held.get(id)
    if (kept !== undefined) {
      kept.refusals += 1
      kept.rankedAt = this.order++
      kept.seenAt = now
      return
    }
    if (this.held.size >= this.capacity && now - this.sweptAt >= SWEEP_MS) this.sweep(now)
    const refusals = this.held.size < this.capacity ? 1 : this.evict(now) + 1
    this.held.set(id, { refusals, seenAt: now, rankedAt: this.order++ })
  }

  private evict(now: number): number {
    const [id, entry] = [...this.held].reduce((low, row) =>
      row[1].refusals < low[1].refusals ||
      (row[1].refusals === low[1].refusals && row[1].rankedAt < low[1].rankedAt)
        ? row
        : low
    )
    this.held.delete(id)
    if (now - entry.seenAt >= WINDOW_MS) return 0
    this.evictedAt = now
    return entry.refusals
  }

  /** The `[id, refusals]` rows most refused first, then latest, ties in insertion order. */
  top(now: number): [string, number][] {
    this.sweep(now)
    return [...this.held]
      .sort((a, b) => b[1].refusals - a[1].refusals || b[1].seenAt - a[1].seenAt)
      .map(([id, entry]) => [id, entry.refusals])
  }

  isComplete(now: number): boolean {
    return now - this.evictedAt >= WINDOW_MS
  }
}

/** A deterministic generator of integers below `bound`. */
function generator(seed: number): (bound: number) => number {
  let state = seed
  return (bound) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.floor((state / 2 ** 32) * bound)
  }
}

/** Replay one seeded sequence on both and return the first disagreement, if any. */
function replay(seed: number, capacity: number): string | undefined {
  const next = generator(seed)
  const sketch = new RefusalSketch(capacity, WINDOW_MS)
  const model = new Model(capacity, performance.now() + WINDOW_MS)
  try {
    for (let step = 0; step < 300; step += 1) {
      const wait = STEPS_MS[next(STEPS_MS.length)] as number
      jest.advanceTimersByTime(wait)
      const now = performance.now()
      model.tickTo(now)
      if (next(3) > 0) {
        const id = IDS[next(IDS.length)] as string
        sketch.record({
          key: `key-${id}`,
          entryId: id,
          bucket: 'main',
          keyKind: 'address',
          tracker: 'ip:203.0.113.42',
          tenantId: undefined,
          route: '/a'
        })
        model.record(id, now)
        if (sketch.size !== model.held.size) return `seed ${seed} step ${step}: size`
      } else {
        const rows = sketch.top({ limit: 50 }).map((row) => [row.entryId, row.refusals])
        if (JSON.stringify(rows) !== JSON.stringify(model.top(now))) {
          return `seed ${seed} step ${step}: top`
        }
        if (sketch.isComplete() !== model.isComplete(now)) return `seed ${seed} step ${step}: done`
      }
    }
    return undefined
  } finally {
    sketch.stop()
  }
}

beforeEach(() => {
  jest.useFakeTimers({ now: new Date('2026-01-01T00:00:00.000Z') })
})

afterEach(() => {
  jest.useRealTimers()
})

describe.each([1, 2, 3, 5])('a sketch of capacity %i', (capacity) => {
  it('agrees with the model on size, counts, order and completeness over 40 seeded runs', () => {
    const disagreements: string[] = []
    for (let seed = 1; seed <= 40; seed += 1) {
      const found = replay(seed * 7919 + capacity, capacity)
      if (found !== undefined) disagreements.push(found)
    }
    expect(disagreements).toStrictEqual([])
  })
})
