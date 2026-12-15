/**
 * Unit tests for `describeRateLimitStoreContract`, run against stores that each break one rule of
 * the port.
 *
 * Layer: unit.
 * Goal: each expectation of the suite is what rejects one of these stores, and a sound store passes.
 * Mocks: stores built over `InMemoryRateLimitStore`.
 */
import { createHash } from 'node:crypto'

import { InMemoryRateLimitStore } from '../rate-limit/rate-limit.memory-store'
import type { IRateLimitStore, RateLimitHit } from '../rate-limit/rate-limit.types'
import { describeRateLimitStoreContract } from './rate-limit-store.contract'

// The suite waits through `node:timers/promises`, which Jest's fake timers do not reach. Its wait
// advances the fake clock instead, so the stores under test (`performance.now`, `Date.now`) see the
// whole wait and the cases that outlast a window cost no real time.
jest.mock('node:timers/promises', () => ({
  setTimeout: async (ms: number): Promise<void> => {
    jest.advanceTimersByTime(ms)
  }
}))

const FIRST = 'counts the first hit of a window as one, with the whole window left'
const RACE = 'allows exactly the limit when the hits race'
const APART = 'counts each key apart'
const FIXED = 'keeps the window where it started, however often it is hit'
const AGAIN = 'starts again once the window ends'
const LONGER = 'keeps a block past the end of the window, counting nothing and extending nothing'
const SHORTER = 'holds a block shorter than the window until the window ends'
const CLEARS = 'clears the count and the block, and says whether there was anything to clear'

/** The cases of one declaration of the suite, by name. */
function casesOf(
  makeStore: () => IRateLimitStore,
  suites: string[] = []
): Map<string, () => Promise<void>> {
  const cases = new Map<string, () => Promise<void>>()
  describeRateLimitStoreContract(makeStore, {
    describe: (name, suite) => {
      suites.push(name)
      suite()
    },
    it: (name, test) => {
      cases.set(name, test)
    },
    expect
  })
  return cases
}

/** The names of the contract cases a store fails. */
async function failedCases(makeStore: () => IRateLimitStore): Promise<string[]> {
  const failed: string[] = []
  for (const [name, test] of casesOf(makeStore)) {
    try {
      await test()
    } catch {
      failed.push(name)
    }
  }
  return failed
}

/** What a broken store changes in an answer of a sound one. */
type Change = (hit: RateLimitHit, windowMs: number, blockMs: number, key: string) => RateLimitHit

/** A memory store whose answers pass through `change`. */
class ChangedStore extends InMemoryRateLimitStore {
  constructor(private readonly change: Change) {
    super()
  }

  override async hit(
    key: string,
    windowMs: number,
    limit: number,
    blockMs: number
  ): Promise<RateLimitHit> {
    return this.change(await super.hit(key, windowMs, limit, blockMs), windowMs, blockMs, key)
  }
}

/** A store that counts every key as one. */
class OneCountStore extends InMemoryRateLimitStore {
  override async hit(
    _key: string,
    windowMs: number,
    limit: number,
    blockMs: number
  ): Promise<RateLimitHit> {
    return super.hit('one', windowMs, limit, blockMs)
  }
}

/** A store whose `clear` of one key forgets all of them. */
class ForgetfulStore extends InMemoryRateLimitStore {
  private readonly keys = new Set<string>()

  override async hit(
    key: string,
    windowMs: number,
    limit: number,
    blockMs: number
  ): Promise<RateLimitHit> {
    this.keys.add(key)
    return super.hit(key, windowMs, limit, blockMs)
  }

  override async clear(key: string): Promise<boolean> {
    const had = await super.clear(key)
    for (const other of this.keys) await super.clear(other)
    return had
  }
}

const DIGEST = /^[0-9a-f]{64}$/

/** A sound store that keeps the keys it is given to `hit` and to `clear`. */
class RecordingStore extends InMemoryRateLimitStore {
  readonly hitKeys: string[] = []
  readonly clearKeys: string[] = []

  override async hit(
    key: string,
    windowMs: number,
    limit: number,
    blockMs: number
  ): Promise<RateLimitHit> {
    this.hitKeys.push(key)
    return super.hit(key, windowMs, limit, blockMs)
  }

  override async clear(key: string): Promise<boolean> {
    this.clearKeys.push(key)
    return super.clear(key)
  }
}

/** A count that goes on across windows, told while the key is not refused. */
function neverRestarting(): Change {
  const totals = new Map<string, number>()
  return (hit, _windowMs, _blockMs, key) => {
    const total = (totals.get(key) ?? 0) + 1
    totals.set(key, total)
    return hit.isBlocked ? hit : { ...hit, hits: total }
  }
}

/** A memory store whose `clear` answers what `answer` makes of the sound answer. */
class MisansweringStore extends InMemoryRateLimitStore {
  constructor(private readonly answer: (had: boolean) => boolean) {
    super()
  }

  override async clear(key: string): Promise<boolean> {
    return this.answer(await super.clear(key))
  }
}

/** A store whose `clear` says what a sound one says and forgets nothing. */
class KeepingStore extends InMemoryRateLimitStore {
  private readonly held = new Set<string>()

  override async hit(
    key: string,
    windowMs: number,
    limit: number,
    blockMs: number
  ): Promise<RateLimitHit> {
    this.held.add(key)
    return super.hit(key, windowMs, limit, blockMs)
  }

  override async clear(key: string): Promise<boolean> {
    return this.held.has(key)
  }
}

/** A store whose `clear` forgets the count and keeps a block it has seen running. */
class BlockKeepingStore extends InMemoryRateLimitStore {
  private readonly blockEnds = new Map<string, number>()

  override async hit(
    key: string,
    windowMs: number,
    limit: number,
    blockMs: number
  ): Promise<RateLimitHit> {
    const answer = await super.hit(key, windowMs, limit, blockMs)
    const now = Date.now()
    if (answer.isBlocked) this.blockEnds.set(key, now + answer.blockResetMs)
    const left = (this.blockEnds.get(key) ?? 0) - now
    return !answer.isBlocked && left > 0
      ? { ...answer, isBlocked: true, blockResetMs: left }
      : answer
  }
}

/** Counts the calls a predicate holds for, apart for each key. */
function countByKey(): (key: string) => number {
  const calls = new Map<string, number>()
  return (key) => {
    const nth = (calls.get(key) ?? 0) + 1
    calls.set(key, nth)
    return nth
  }
}

/** The first hit of every key after the first one is told as a second hit. */
function secondKeyStartsAtTwo(): Change {
  const nth = countByKey()
  let keys = 0
  return (hit, _windowMs, _blockMs, key) => {
    if (nth(key) !== 1) return hit
    keys += 1
    return keys > 1 ? { ...hit, hits: hit.hits + 1 } : hit
  }
}

/** A key refused once with no block stays refused. */
function neverForgiving(): Change {
  const refused = new Set<string>()
  return (hit, _windowMs, blockMs, key) => {
    if (blockMs === 0 && hit.isBlocked) refused.add(key)
    return refused.has(key) ? { ...hit, isBlocked: true } : hit
  }
}

/** The first answer under a block lets its request through. */
function lateToRefuse(): Change {
  const nth = countByKey()
  return (hit, _windowMs, _blockMs, key) =>
    hit.blockResetMs > 0 && nth(key) === 1 ? { ...hit, isBlocked: false } : hit
}

/** The third hit of a key blocked for longer than its window counts, though it is refused. */
function countingARefusal(): Change {
  const nth = countByKey()
  return (hit, windowMs, blockMs, key) =>
    blockMs > windowMs && nth(key) === 3 ? { ...hit, hits: hit.hits + 1 } : hit
}

/** The third hit of a key, the one a block refuses inside its window, counts once more. */
function countingInsideABlock(): Change {
  const nth = countByKey()
  return (hit, _windowMs, _blockMs, key) =>
    nth(key) === 3 && hit.isBlocked && hit.hits > 0 ? { ...hit, hits: hit.hits + 1 } : hit
}

/** The third hit of a key that is let through, the first after a `clear` in that case, is altered. */
function afterClear(alter: (hit: RateLimitHit) => RateLimitHit): () => Change {
  return () => {
    const nth = countByKey()
    return (hit, _windowMs, _blockMs, key) => (nth(key) === 3 && !hit.isBlocked ? alter(hit) : hit)
  }
}

/** A memory store whose answers pass through `change`, built anew for every case. */
function changed(change: () => Change): () => IRateLimitStore {
  return () => new ChangedStore(change())
}

/** Broken stores, each with the case it must fail; some rules are guarded alone in a table below. */
const BROKEN: ReadonlyArray<[string, string, () => IRateLimitStore]> = [
  ['keeps the block of a key it has cleared', CLEARS, () => new BlockKeepingStore()],
  [
    'counts on after a clear',
    CLEARS,
    changed(afterClear((hit) => ({ ...hit, hits: hit.hits + 1 })))
  ],
  [
    'refuses the first request after a clear',
    CLEARS,
    changed(afterClear((hit) => ({ ...hit, isBlocked: true })))
  ],
  [
    'reports a block still running after a clear',
    CLEARS,
    changed(afterClear((hit) => ({ ...hit, blockResetMs: 1 })))
  ],
  ['counts one hit too many', FIRST, changed(() => (hit) => ({ ...hit, hits: hit.hits + 1 }))],
  [
    'refuses the first hit',
    FIRST,
    changed(() => (hit) => (hit.hits === 1 ? { ...hit, isBlocked: true } : hit))
  ],
  [
    'reports a block on a request it lets through',
    FIRST,
    changed(() => (hit) => (hit.isBlocked ? hit : { ...hit, blockResetMs: 1 }))
  ],
  [
    'answers no time left in a window just opened',
    FIRST,
    changed(() => (hit) => (hit.hits === 1 ? { ...hit, resetMs: 0 } : hit))
  ],
  [
    'answers more time than the window',
    FIRST,
    changed(() => (hit, windowMs) => (hit.hits === 1 ? { ...hit, resetMs: windowMs + 1 } : hit))
  ],
  [
    'lets a racing hit past the limit',
    RACE,
    changed(() => (hit) => ({ ...hit, isBlocked: hit.hits > 101 }))
  ],
  ['counts keys together', APART, () => new OneCountStore()],
  ['starts a second key at two', APART, changed(secondKeyStartsAtTwo)],
  [
    'refuses nothing when no block is asked for',
    AGAIN,
    changed(() => (hit, _windowMs, blockMs) => ({
      ...hit,
      isBlocked: blockMs > 0 && hit.isBlocked
    }))
  ],
  ['counts on into the next window', AGAIN, changed(neverRestarting)],
  ['goes on refusing after the window', AGAIN, changed(neverForgiving)],
  ['lets the first request under a block through', LONGER, changed(lateToRefuse)],
  [
    'blocks for less than it was asked to',
    LONGER,
    changed(
      () => (hit, windowMs, blockMs) =>
        blockMs > windowMs && hit.blockResetMs > 0
          ? { ...hit, blockResetMs: Math.max(1, hit.blockResetMs - 6_000) }
          : hit
    )
  ],
  ['counts a request it refuses', LONGER, changed(countingARefusal)],
  ['counts a request a block refuses inside the window', LONGER, changed(countingInsideABlock)],
  [
    'ends a block with its window',
    LONGER,
    changed(() => (hit) => (hit.resetMs === 0 ? { ...hit, isBlocked: false } : hit))
  ],
  [
    'counts under a block that outlived its window',
    LONGER,
    changed(() => (hit) => (hit.resetMs === 0 ? { ...hit, hits: 2 } : hit))
  ],
  [
    'starts a block again with each hit',
    LONGER,
    changed(
      () => (hit, _windowMs, blockMs) =>
        hit.blockResetMs > 0 ? { ...hit, blockResetMs: blockMs } : hit
    )
  ],
  [
    'lets a request through under a block shorter than the window',
    SHORTER,
    changed(
      () => (hit, windowMs, blockMs) =>
        blockMs > 0 && blockMs < windowMs ? { ...hit, isBlocked: false } : hit
    )
  ],
  ['says it cleared a key it never held', CLEARS, () => new MisansweringStore(() => true)],
  ['says it never clears anything', CLEARS, () => new MisansweringStore(() => false)],
  ['forgets nothing on clear', CLEARS, () => new KeepingStore()]
]

describe('describeRateLimitStoreContract', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('declares these cases', () => {
    expect([...casesOf(() => new InMemoryRateLimitStore()).keys()]).toStrictEqual([
      FIRST,
      RACE,
      APART,
      FIXED,
      AGAIN,
      LONGER,
      SHORTER,
      CLEARS
    ])
  })

  it('declares its cases under one named suite', () => {
    const suites: string[] = []

    casesOf(() => new InMemoryRateLimitStore(), suites)

    expect(suites).toStrictEqual(['the IRateLimitStore contract'])
  })

  // A test run against a shared store finds what the run before it left there.
  it('passes twice against one store that outlives a run', async () => {
    const shared = new InMemoryRateLimitStore()

    expect(await failedCases(() => shared)).toStrictEqual([])
    expect(await failedCases(() => shared)).toStrictEqual([])
  })

  // A store may validate the keys it is given, so `hit` and `clear` alike must get a digest.
  it('sends only keys of the form the port documents to hit and to clear, in every case', async () => {
    const store = new RecordingStore()

    expect(await failedCases(() => store)).toStrictEqual([])

    expect(store.hitKeys.length).toBeGreaterThan(0)
    expect(store.clearKeys.length).toBeGreaterThan(0)
    const malformed = [...store.hitKeys, ...store.clearKeys].filter((key) => !DIGEST.test(key))
    expect(malformed).toStrictEqual([])
  })

  it('derives the second key of a case from its first', async () => {
    const store = new RecordingStore()

    await casesOf(() => store).get(APART)!()

    const [first, second] = store.hitKeys
    expect(second).toBe(createHash('sha256').update(`${first}:other`).digest('hex'))
  })

  it.each(BROKEN)('fails a store that %s: %s', async (_how, name, makeStore) => {
    expect(await failedCases(makeStore)).toContain(name)
  })

  it.each<[string, () => IRateLimitStore, string[]]>([
    [
      'window moves with each hit',
      () => new ChangedStore((hit, windowMs) => ({ ...hit, resetMs: windowMs })),
      [FIXED]
    ],
    [
      'block ends before its window',
      () =>
        new ChangedStore((hit, _windowMs, blockMs) => ({
          ...hit,
          blockResetMs: Math.min(hit.blockResetMs, blockMs)
        })),
      [SHORTER]
    ],
    [
      'refusal with no block names one',
      () =>
        new ChangedStore((hit) =>
          hit.isBlocked && hit.blockResetMs === 0 ? { ...hit, blockResetMs: 1 } : hit
        ),
      [AGAIN]
    ],
    ['clear forgets other keys', () => new ForgetfulStore(), [APART]]
  ])('fails a store whose %s, on that rule alone', async (_rule, makeStore, cases) => {
    expect(await failedCases(makeStore)).toStrictEqual(cases)
  })

  // The wait has to be long enough to tell a moving window and short enough for a store's own tests.
  it('hits the same window twice within twice its length of waiting', async () => {
    const at: number[] = []
    const store = new ChangedStore((hit) => {
      at.push(performance.now())
      return hit
    })

    await casesOf(() => store).get(FIXED)!()

    expect((at[1] as number) - (at[0] as number)).toBeLessThan(800)
  })

  // The runner fails this test if a hit is left rejecting with nothing to handle it.
  it('leaves no hit unhandled when the store rejects', async () => {
    const store: IRateLimitStore = {
      kind: 'external',
      hit: async () => {
        throw new Error('down')
      },
      clear: async () => false
    }

    expect(await failedCases(() => store)).toContain(RACE)
  })
})
