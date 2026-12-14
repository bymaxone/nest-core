/**
 * Unit tests for `InMemoryRateLimitStore`.
 *
 * Layer: unit.
 * Goal: it passes the published store contract, counts by the clock it is given and holds a bounded
 * number of keys.
 * Mocks: a clock.
 */
import { describeRateLimitStoreContract } from '../testing'
import { InMemoryRateLimitStore } from './rate-limit.memory-store'
import type { IRateLimitStore, RateLimitHit } from './rate-limit.types'

describeRateLimitStoreContract(() => new InMemoryRateLimitStore(), { describe, it, expect })

/** The names of the contract cases a store fails. */
async function failedCases(makeStore: () => IRateLimitStore): Promise<string[]> {
  const cases: Array<readonly [string, () => Promise<void>]> = []
  describeRateLimitStoreContract(makeStore, {
    describe: (_name, suite) => suite(),
    it: (name, test) => {
      cases.push([name, test])
    },
    expect
  })
  const failed: string[] = []
  for (const [name, test] of cases) {
    try {
      await test()
    } catch {
      failed.push(name)
    }
  }
  return failed
}

/** A store that answers the whole window left on every hit, as one whose window each hit moves. */
class MovingWindowStore extends InMemoryRateLimitStore {
  override async hit(
    key: string,
    windowMs: number,
    limit: number,
    blockMs: number
  ): Promise<RateLimitHit> {
    return { ...(await super.hit(key, windowMs, limit, blockMs)), resetMs: windowMs }
  }
}

/** A store whose block can end while the window that caused it is still spent. */
class EarlyBlockStore extends InMemoryRateLimitStore {
  override async hit(
    key: string,
    windowMs: number,
    limit: number,
    blockMs: number
  ): Promise<RateLimitHit> {
    const hit = await super.hit(key, windowMs, limit, blockMs)
    return { ...hit, blockResetMs: Math.min(hit.blockResetMs, blockMs) }
  }
}

/** A store that holds the port's callers to the key format it documents. */
class HexKeyStore extends InMemoryRateLimitStore {
  override async hit(
    key: string,
    windowMs: number,
    limit: number,
    blockMs: number
  ): Promise<RateLimitHit> {
    if (!/^[0-9a-f]{64}$/.test(key)) throw new Error('not a digest')
    return super.hit(key, windowMs, limit, blockMs)
  }
}

describe('the published store contract', () => {
  // A window that moves with each hit never ends under steady traffic.
  it('fails a store whose window moves with each hit, on that rule alone', async () => {
    expect(await failedCases(() => new MovingWindowStore())).toStrictEqual([
      'keeps the window where it started, however often it is hit'
    ])
  })

  // `Retry-After` is read from the block, so a block that ends early sends a client back too soon.
  it('fails a store whose block ends before its window, on that rule alone', async () => {
    expect(await failedCases(() => new EarlyBlockStore())).toStrictEqual([
      'holds a block shorter than the window until the window ends'
    ])
  })

  // The port promises a store a hexadecimal digest, so the suite may send nothing else.
  it('sends only keys of the form the port documents', async () => {
    expect(await failedCases(() => new HexKeyStore())).toStrictEqual([])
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

    expect(await failedCases(() => store)).toContain('allows exactly the limit when the hits race')
  })
})

describe('InMemoryRateLimitStore', () => {
  it('counts in this process, by the clock it is given', async () => {
    let now = 0
    const store = new InMemoryRateLimitStore(() => now)

    expect(store.kind).toBe('memory')
    expect(await store.hit('k', 1000, 1, 5000)).toStrictEqual({
      hits: 1,
      resetMs: 1000,
      isBlocked: false,
      blockResetMs: 0
    })
    now = 400
    expect(await store.hit('k', 1000, 1, 5000)).toStrictEqual({
      hits: 2,
      resetMs: 600,
      isBlocked: true,
      blockResetMs: 5000
    })
    now = 5399
    expect(await store.hit('k', 1000, 1, 5000)).toStrictEqual({
      hits: 0,
      resetMs: 0,
      isBlocked: true,
      blockResetMs: 1
    })
    now = 5400
    expect((await store.hit('k', 1000, 1, 5000)).hits).toBe(1)
  })

  // A fractional clock reading added to a window and taken away again can leave more than the window.
  it('never answers more time than it was given, whatever fraction the clock reads', async () => {
    const store = new InMemoryRateLimitStore(() => 12345.678901)

    expect((await store.hit('k', 60_000, 1, 0)).resetMs).toBe(60_000)
    expect((await store.hit('k', 60_000, 1, 90_000)).blockResetMs).toBe(90_000)
  })

  // A block shorter than the window would otherwise end with the window still spent.
  it('holds a block shorter than the window until the window ends', async () => {
    let now = 0
    const store = new InMemoryRateLimitStore(() => now)
    await store.hit('k', 60_000, 1, 5000)
    expect((await store.hit('k', 60_000, 1, 5000)).blockResetMs).toBe(60_000)

    now = 6000
    expect(await store.hit('k', 60_000, 1, 5000)).toMatchObject({
      isBlocked: true,
      blockResetMs: 54_000
    })
    now = 60_000
    expect(await store.hit('k', 60_000, 1, 5000)).toMatchObject({ hits: 1, isBlocked: false })
  })

  it('drops the oldest key once it holds a hundred thousand', async () => {
    const store = new InMemoryRateLimitStore(() => 0)
    for (let at = 0; at < 100_000; at += 1) await store.hit(`k${at}`, 1000, 5, 0)

    await store.hit('one-more', 1000, 5, 0)

    expect(await store.clear('k0')).toBe(false)
    expect(await store.clear('k1')).toBe(true)
  })
})
