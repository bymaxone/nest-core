/**
 * @fileoverview The behaviour an `IRateLimitStore` owes the limiter, as a suite a store's own tests
 * run. The test functions are handed in, so this file imports no test framework.
 * @layer Utility
 */
import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'

import type { IRateLimitStore, RateLimitHit } from '../rate-limit/rate-limit.types'

/** What the suite uses of `expect`. */
interface Assertion {
  toBe(expected: unknown): void
  toBeGreaterThan(expected: number): void
  toBeLessThanOrEqual(expected: number): void
}

/** The test functions of Jest or Vitest. */
export interface RateLimitStoreContractRunner {
  readonly describe: (name: string, suite: () => void) => void
  readonly it: (name: string, test: () => Promise<void>) => void
  readonly expect: (actual: unknown) => Assertion
}

/** Long enough to outlast a slow round trip to a shared store. */
const WINDOW_MS = 400

/** A window or block the suite never waits out. */
const LONG_MS = 60_000

/** A key of the form the port documents: the digest of `text`. */
function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** One hit's answer or its error, caught where the hit starts so that none is left unhandled. */
async function settled(
  hit: () => Promise<RateLimitHit>
): Promise<{ readonly hit: RateLimitHit } | { readonly error: unknown }> {
  try {
    return { hit: await hit() }
  } catch (error) {
    return { error }
  }
}

/** Wait, with a margin over a store's timer resolution. */
async function after(ms: number): Promise<void> {
  await sleep(ms + 100)
}

/** One case: what it is called, and what it asserts against a fresh store. */
type Case = readonly [
  string,
  (
    store: IRateLimitStore,
    expect: RateLimitStoreContractRunner['expect'],
    key: string
  ) => Promise<void>
]

/** What a window counts. */
const WINDOW_CASES: readonly Case[] = [
  [
    'counts the first hit of a window as one, with the whole window left',
    async (store, expect, key): Promise<void> => {
      const hit = await store.hit(key, LONG_MS, 5, 0)
      expect(hit.hits).toBe(1)
      expect(hit.isBlocked).toBe(false)
      expect(hit.blockResetMs).toBe(0)
      expect(hit.resetMs).toBeGreaterThan(LONG_MS - 5_000)
      expect(hit.resetMs).toBeLessThanOrEqual(LONG_MS)
    }
  ],
  [
    'allows exactly the limit when the hits race',
    async (store, expect, key): Promise<void> => {
      // Every hit is started before the first one is awaited.
      const pending = Array.from({ length: 200 }, () =>
        settled(() => store.hit(key, LONG_MS, 100, 0))
      )
      let allowed = 0
      for (const next of pending) {
        const answer = await next
        if ('error' in answer) throw answer.error
        allowed += answer.hit.isBlocked ? 0 : 1
      }
      expect(allowed).toBe(100)
    }
  ],
  [
    'counts each key apart',
    async (store, expect, key): Promise<void> => {
      const other = digest(`${key}:other`)
      await store.hit(key, LONG_MS, 1, 0)
      expect((await store.hit(other, LONG_MS, 1, 0)).hits).toBe(1)
      await store.clear(key)
      expect((await store.hit(other, LONG_MS, 1, 0)).hits).toBe(2)
    }
  ],
  [
    'keeps the window where it started, however often it is hit',
    async (store, expect, key): Promise<void> => {
      const first = await store.hit(key, LONG_MS, 1, 0)
      await after(WINDOW_MS / 2)
      const later = await store.hit(key, LONG_MS, 1, 0)
      expect(later.resetMs).toBeLessThanOrEqual(first.resetMs - WINDOW_MS / 2)
    }
  ],
  [
    'starts again once the window ends',
    async (store, expect, key): Promise<void> => {
      await store.hit(key, WINDOW_MS, 1, 0)
      const over = await store.hit(key, WINDOW_MS, 1, 0)
      expect(over.isBlocked).toBe(true)
      expect(over.blockResetMs).toBe(0)
      await after(WINDOW_MS)
      const next = await store.hit(key, WINDOW_MS, 1, 0)
      expect(next.hits).toBe(1)
      expect(next.isBlocked).toBe(false)
    }
  ]
]

/** What a block and `clear` do. */
const BLOCK_CASES: readonly Case[] = [
  [
    'keeps a block past the end of the window, counting nothing and extending nothing',
    async (store, expect, key): Promise<void> => {
      await store.hit(key, WINDOW_MS, 1, LONG_MS)
      const first = await store.hit(key, WINDOW_MS, 1, LONG_MS)
      expect(first.isBlocked).toBe(true)
      expect(first.blockResetMs).toBeGreaterThan(LONG_MS - 5_000)
      expect((await store.hit(key, WINDOW_MS, 1, LONG_MS)).hits).toBe(first.hits)
      await after(WINDOW_MS)
      const later = await store.hit(key, WINDOW_MS, 1, LONG_MS)
      expect(later.isBlocked).toBe(true)
      expect(later.hits).toBe(0)
      expect(later.blockResetMs).toBeLessThanOrEqual(first.blockResetMs - WINDOW_MS)
    }
  ],
  [
    'holds a block shorter than the window until the window ends',
    async (store, expect, key): Promise<void> => {
      await store.hit(key, LONG_MS, 1, WINDOW_MS)
      const blocked = await store.hit(key, LONG_MS, 1, WINDOW_MS)
      expect(blocked.isBlocked).toBe(true)
      expect(blocked.blockResetMs).toBeGreaterThan(LONG_MS - 5_000)
    }
  ],
  [
    'clears the count and the block, and says whether there was anything to clear',
    async (store, expect, key): Promise<void> => {
      expect(await store.clear(key)).toBe(false)
      await store.hit(key, LONG_MS, 1, LONG_MS)
      await store.hit(key, LONG_MS, 1, LONG_MS)
      expect(await store.clear(key)).toBe(true)
      const next = await store.hit(key, LONG_MS, 1, LONG_MS)
      expect(next.hits).toBe(1)
      expect(next.isBlocked).toBe(false)
      expect(next.blockResetMs).toBe(0)
    }
  ]
]

/**
 * Declare the suite every rate limit store passes. Each case takes a new store and a key of its own.
 *
 * @param makeStore - Builds the store under test.
 * @param runner - `describe`, `it` and `expect`.
 */
export function describeRateLimitStoreContract(
  makeStore: () => IRateLimitStore | Promise<IRateLimitStore>,
  { describe, it, expect }: RateLimitStoreContractRunner
): void {
  const run = Math.random().toString(36).slice(2)
  describe('the IRateLimitStore contract', () => {
    for (const [name, check] of [...WINDOW_CASES, ...BLOCK_CASES]) {
      it(name, async () => check(await makeStore(), expect, digest(`${run}:${name}`)))
    }
  })
}
