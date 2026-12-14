/**
 * @fileoverview An in-memory {@link IRateLimitStore}. It is one process's memory: each instance of a
 * deployment counts on its own, so more than one instance wants a shared store.
 * @layer Provider
 */
import type { IRateLimitStore, RateLimitHit } from './rate-limit.types'

/** One held key. */
interface Entry {
  hits: number
  windowEndsAt: number
  blockEndsAt: number
}

/** The most keys held; past it the oldest is dropped, and that client starts a new window. */
const MAX_KEYS = 100_000

/** A process-local fixed-window counter. */
export class InMemoryRateLimitStore implements IRateLimitStore {
  readonly kind = 'memory'
  private readonly entries = new Map<string, Entry>()

  /**
   * @param now - A clock in milliseconds; replaceable so a test can move time. The default does not
   *   jump when the wall clock is set.
   */
  constructor(private readonly now: () => number = () => performance.now()) {}

  /** @inheritdoc */
  async hit(key: string, windowMs: number, limit: number, blockMs: number): Promise<RateLimitHit> {
    // Whole milliseconds, so that a time left is never a fraction above the time given.
    const now = Math.floor(this.now())
    const held = this.entries.get(key)
    if (held !== undefined && held.blockEndsAt > now) return answer(held, now, true)
    const entry =
      held !== undefined && held.windowEndsAt > now ? held : this.open(key, now + windowMs)
    entry.hits += 1
    const isOver = entry.hits > limit
    // A block that ended inside a spent window would send its client back to be refused again.
    if (isOver && blockMs > 0) entry.blockEndsAt = Math.max(now + blockMs, entry.windowEndsAt)
    return answer(entry, now, isOver)
  }

  /** @inheritdoc */
  async clear(key: string): Promise<boolean> {
    return this.entries.delete(key)
  }

  /** A new window under `key`, moved to the young end of the map. */
  private open(key: string, windowEndsAt: number): Entry {
    this.entries.delete(key)
    if (this.entries.size >= MAX_KEYS) {
      this.entries.delete(this.entries.keys().next().value as string)
    }
    const entry: Entry = { hits: 0, windowEndsAt, blockEndsAt: 0 }
    this.entries.set(key, entry)
    return entry
  }
}

/** What the store says about an entry at `now`. */
function answer(entry: Entry, now: number, isBlocked: boolean): RateLimitHit {
  const resetMs = Math.max(0, entry.windowEndsAt - now)
  return {
    // A block can outlive its window, whose count is then gone.
    hits: resetMs > 0 ? entry.hits : 0,
    resetMs,
    isBlocked,
    blockResetMs: Math.max(0, entry.blockEndsAt - now)
  }
}
