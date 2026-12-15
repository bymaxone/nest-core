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

describeRateLimitStoreContract(() => new InMemoryRateLimitStore(), { describe, it, expect })

/** Open `count` keys named `k0` onwards; a `limit` of 0 leaves each one blocked. */
async function fill(store: InMemoryRateLimitStore, count: number, limit = 5): Promise<void> {
  for (let at = 0; at < count; at += 1) await store.hit(`k${at}`, 1000, limit, 1000)
}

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

  it('drops the oldest keys, a batch at a time, once it holds a hundred thousand', async () => {
    const store = new InMemoryRateLimitStore(() => 0)
    await fill(store, 100_000)

    await store.hit('one-more', 1000, 5, 0)

    expect(await store.clear('k0')).toBe(false)
    expect(await store.clear('k999')).toBe(false)
    expect(await store.clear('k1000')).toBe(true)
  })

  // A client rotating its address opens new keys at will, and must not lift another's block by it.
  it.each([
    ['while its window runs', 0],
    ['after its window has ended', 5000]
  ])('keeps a running block when new keys fill the store %s', async (_when, filledAt) => {
    let now = 0
    const store = new InMemoryRateLimitStore(() => now)
    await store.hit('held', 1000, 0, 3_600_000)
    now = filledAt

    await fill(store, 100_000)

    // Under a limit it is nowhere near, only the block that was running can refuse it.
    expect(await store.hit('held', 1000, 5, 0)).toMatchObject({ isBlocked: true })
  })

  it('drops everything that has ended before any live count', async () => {
    let now = 0
    const store = new InMemoryRateLimitStore(() => now)
    await store.hit('live', 60_000, 5, 0)
    await fill(store, 99_999)
    now = 1000

    await store.hit('one-more', 1000, 5, 0)

    expect(await store.clear('live')).toBe(true)
    expect(await store.clear('k0')).toBe(false)
    expect(await store.clear('k99998')).toBe(false)
  })

  it('drops a running block only when nothing else is left to drop', async () => {
    const store = new InMemoryRateLimitStore(() => 0)
    await fill(store, 100_000, 0)

    await store.hit('one-more', 1000, 5, 0)

    expect(await store.clear('k0')).toBe(false)
    expect(await store.clear('k1000')).toBe(true)
    expect(await store.clear('one-more')).toBe(true)
  })

  it('counts a key that starts a new window as the youngest', async () => {
    let now = 0
    const store = new InMemoryRateLimitStore(() => now)
    await store.hit('again', 10, 5, 0)
    await fill(store, 99_998)
    now = 20
    await store.hit('again', 1000, 5, 0)
    await store.hit('last-place', 1000, 5, 0)

    await store.hit('one-more', 1000, 5, 0)

    expect(await store.clear('again')).toBe(true)
    expect(await store.clear('k0')).toBe(false)
  })

  it('takes a block that ends this millisecond as ended when it makes room', async () => {
    let now = 0
    const store = new InMemoryRateLimitStore(() => now)
    await store.hit('ending', 10, 0, 1000)
    await fill(store, 99_999)
    now = 1000

    await store.hit('one-more', 1000, 5, 0)

    expect(await store.clear('ending')).toBe(false)
  })

  it('keeps what has ended until it needs the room', async () => {
    let now = 0
    const store = new InMemoryRateLimitStore(() => now)
    await store.hit('ended', 10, 5, 0)
    now = 100

    await store.hit('other', 10, 5, 0)

    expect(await store.clear('ended')).toBe(true)
  })
})
