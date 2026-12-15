/**
 * @fileoverview One call to the store, held to its timeout, and its reply checked: a store that
 * fails, hangs or answers something else is one failure to the guard.
 * @layer Utility
 */
import { settleFirst } from '../settle'
import type { IRateLimitStore, RateLimitHit, ResolvedRateLimitBucket } from './rate-limit.types'

/** Whether a member is a number a duration or a count can be. */
function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

/** The reply, copied. */
function checked(reply: RateLimitHit): RateLimitHit {
  const { hits, resetMs, isBlocked, blockResetMs } = reply
  if (!isCount(hits) || !isCount(resetMs) || !isCount(blockResetMs)) {
    throw new Error('rate limit store reply is malformed')
  }
  if (typeof isBlocked !== 'boolean') throw new Error('rate limit store reply is malformed')
  return { hits, resetMs, isBlocked, blockResetMs }
}

/**
 * Count one request.
 *
 * @param store - The bound store.
 * @param key - The request's key.
 * @param bucket - The limit to apply.
 * @param timeoutMs - How long the store may take.
 * @returns The store's reply.
 * @throws Error When the store throws, rejects, answers too late or answers something else.
 */
export async function countHit(
  store: IRateLimitStore,
  key: string,
  bucket: ResolvedRateLimitBucket,
  timeoutMs: number
): Promise<RateLimitHit> {
  const reply = await within(
    () => store.hit(key, bucket.windowSeconds * 1000, bucket.limit, bucket.blockSeconds * 1000),
    timeoutMs
  )
  return checked(reply)
}

/**
 * Forget one key.
 *
 * @param store - The bound store.
 * @param key - The key to forget.
 * @param timeoutMs - How long the store may take.
 * @returns Whether the store held a counter or a block for the key.
 * @throws Error When the store throws, rejects, answers too late or answers something else.
 */
export async function clearKey(
  store: IRateLimitStore,
  key: string,
  timeoutMs: number
): Promise<boolean> {
  const reply: unknown = await within(() => store.clear(key), timeoutMs)
  if (typeof reply !== 'boolean') throw new Error('rate limit store reply is malformed')
  return reply
}

/** A store call, failing once `timeoutMs` passes. */
function within<T>(call: () => Promise<T>, timeoutMs: number): Promise<T> {
  return settleFirst(call, (_win, lose): (() => void) => {
    const timer = setTimeout(() => {
      lose(new Error('rate limit store timed out'))
    }, timeoutMs)
    return () => {
      clearTimeout(timer)
    }
  })
}
