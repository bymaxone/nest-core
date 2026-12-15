/**
 * Unit tests for `countHit` and `clearKey`.
 *
 * Layer: unit.
 * Goal: a store is asked in milliseconds, and a late or unreadable reply is a failure.
 * Mocks: a store.
 */
import { clearKey, countHit } from './rate-limit.store-call'
import type { IRateLimitStore, RateLimitHit } from './rate-limit.types'

const BUCKET = {
  name: 'main',
  limit: 3,
  windowSeconds: 60,
  blockSeconds: 9,
  scope: 'client',
  isDefault: true
} as const

const HIT: RateLimitHit = { hits: 1, resetMs: 5, isBlocked: false, blockResetMs: 0 }

/** A store whose `hit` answers `reply`. */
function storeOf(reply: unknown): IRateLimitStore {
  return { kind: 'external', hit: jest.fn(async () => reply as RateLimitHit), clear: jest.fn() }
}

describe('countHit', () => {
  it('asks in milliseconds and copies the four members of the reply', async () => {
    const store = storeOf({ ...HIT, extra: 'x' })

    await expect(countHit(store, 'k', BUCKET, 100)).resolves.toStrictEqual(HIT)
    expect(store.hit).toHaveBeenCalledWith('k', 60_000, 3, 9_000)
  })

  it.each([
    ['hits as a string', { ...HIT, hits: '1' }],
    ['a negative reset', { ...HIT, resetMs: -1 }],
    ['an endless block', { ...HIT, blockResetMs: Infinity }],
    ['isBlocked as a string', { ...HIT, isBlocked: 'no' }]
  ])('refuses a reply of %s', async (_what, reply) => {
    await expect(countHit(storeOf(reply), 'k', BUCKET, 100)).rejects.toThrow(
      'rate limit store reply is malformed'
    )
  })

  it('fails on a store that answers nothing', async () => {
    await expect(countHit(storeOf(undefined), 'k', BUCKET, 100)).rejects.toThrow()
  })

  it('leaves no timer behind once the store answers', async () => {
    jest.useFakeTimers()

    await countHit(storeOf(HIT), 'k', BUCKET, 100)

    expect(jest.getTimerCount()).toBe(0)
    jest.useRealTimers()
  })

  it('gives up on a store that does not answer in time', async () => {
    const store = storeOf(new Promise(() => undefined))

    await expect(countHit(store, 'k', BUCKET, 5)).rejects.toThrow('timed out')
  })
})

describe('clearKey', () => {
  /** A store whose `clear` answers `reply`. */
  function clearing(reply: unknown): IRateLimitStore {
    return { kind: 'external', hit: jest.fn(), clear: jest.fn(async () => reply as boolean) }
  }

  it.each([true, false])('returns what the store answers: %s', async (reply) => {
    const store = clearing(reply)

    await expect(clearKey(store, 'k', 100)).resolves.toBe(reply)
    expect(store.clear).toHaveBeenCalledWith('k')
  })

  it.each([
    ['a string', 'yes'],
    ['nothing', undefined],
    ['a number', 1]
  ])('refuses a reply of %s', async (_what, reply) => {
    await expect(clearKey(clearing(reply), 'k', 100)).rejects.toThrow(
      'rate limit store reply is malformed'
    )
  })

  it('fails when the store throws', async () => {
    const store = clearing(true)
    jest.mocked(store.clear).mockRejectedValueOnce(new Error('down'))

    await expect(clearKey(store, 'k', 100)).rejects.toThrow('down')
  })

  it('gives up on a store that does not answer in time', async () => {
    await expect(clearKey(clearing(new Promise(() => undefined)), 'k', 5)).rejects.toThrow(
      'timed out'
    )
  })
})
