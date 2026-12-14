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

  it('drops the oldest key once it holds a hundred thousand', async () => {
    const store = new InMemoryRateLimitStore(() => 0)
    for (let at = 0; at < 100_000; at += 1) await store.hit(`k${at}`, 1000, 5, 0)

    await store.hit('one-more', 1000, 5, 0)

    expect(await store.clear('k0')).toBe(false)
    expect(await store.clear('k1')).toBe(true)
  })
})
