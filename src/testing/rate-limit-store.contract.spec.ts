/**
 * Unit tests for `describeRateLimitStoreContract`, run against stores that each break one rule of
 * the port.
 *
 * Layer: unit.
 * Goal: every assertion of the suite is what rejects some broken store, and a sound store passes.
 * Mocks: stores built over `InMemoryRateLimitStore`.
 */
import { createHash } from 'node:crypto'

import { InMemoryRateLimitStore } from '../rate-limit/rate-limit.memory-store'
import type { IRateLimitStore, RateLimitHit } from '../rate-limit/rate-limit.types'
import { describeRateLimitStoreContract } from './rate-limit-store.contract'

const FIRST = 'counts the first hit of a window as one, with the whole window left'
const RACE = 'allows exactly the limit when the hits race'
const APART = 'counts each key apart'
const FIXED = 'keeps the window where it started, however often it is hit'
const AGAIN = 'starts again once the window ends'
const LONGER = 'keeps a block past the end of the window, counting nothing and extending nothing'
const SHORTER = 'holds a block shorter than the window until the window ends'
const CLEARS = 'clears the count and the block, and says whether there was anything to clear'

/** The cases of one declaration of the suite, by name. */
function casesOf(makeStore: () => IRateLimitStore): Map<string, () => Promise<void>> {
  const cases = new Map<string, () => Promise<void>>()
  describeRateLimitStoreContract(makeStore, {
    describe: (_name, suite) => suite(),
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

/** A count that goes on across windows, told while the key is not refused. */
function neverRestarting(): Change {
  const totals = new Map<string, number>()
  return (hit, _windowMs, _blockMs, key) => {
    const total = (totals.get(key) ?? 0) + 1
    totals.set(key, total)
    return hit.isBlocked ? hit : { ...hit, hits: total }
  }
}

describe('describeRateLimitStoreContract', () => {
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

  // A test run against a shared store finds what the run before it left there.
  it('passes twice against one store that outlives a run', async () => {
    const shared = new InMemoryRateLimitStore()

    expect(await failedCases(() => shared)).toStrictEqual([])
    expect(await failedCases(() => shared)).toStrictEqual([])
  })

  // The port promises a store a hexadecimal digest, so the suite may send nothing else.
  it('sends only keys of the form the port documents, the second key derived from the first', async () => {
    const keys: string[] = []
    const store = new ChangedStore((hit, _windowMs, _blockMs, key) => {
      keys.push(key)
      return hit
    })

    await casesOf(() => store).get(APART)!()

    expect(keys.every((key) => /^[0-9a-f]{64}$/.test(key))).toBe(true)
    expect(keys[1]).toBe(createHash('sha256').update(`${keys[0]}:other`).digest('hex'))
  })

  it.each<[string, Change]>([
    ['counts one hit too many', (hit) => ({ ...hit, hits: hit.hits + 1 })],
    [
      'reports a block on a request it lets through',
      (hit) => (hit.isBlocked ? hit : { ...hit, blockResetMs: 1 })
    ],
    [
      'answers more time than the window',
      (hit, windowMs) => (hit.hits === 1 ? { ...hit, resetMs: windowMs + 1 } : hit)
    ]
  ])('fails a store that %s, on the first hit', async (_how, change) => {
    expect(await failedCases(() => new ChangedStore(change))).toContain(FIRST)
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

  it('fails a store that counts keys together', async () => {
    expect(await failedCases(() => new OneCountStore())).toContain(APART)
  })

  it('fails a store whose count goes on into the next window', async () => {
    const change = neverRestarting()

    expect(await failedCases(() => new ChangedStore(change))).toContain(AGAIN)
  })

  it('fails a store that lets a racing hit past the limit', async () => {
    const store = (): IRateLimitStore =>
      new ChangedStore((hit) => ({ ...hit, isBlocked: hit.hits > 101 }))

    expect(await failedCases(store)).toContain(RACE)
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
