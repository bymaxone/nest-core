/**
 * @fileoverview The most-refused clients of this process: a space-saving top-K that holds masked
 * clients only and forgets an entry a window after its last refusal.
 * @layer Core
 */
import { maskRateLimitClient } from './rate-limit.mask'
import type { RateLimitKeyKind } from './rate-limit.metrics'
import type { RateLimitRefusedClient } from './rate-limit.report.types'

/** The least time between two sweeps a full sketch runs before it evicts. */
const SWEEP_INTERVAL_MS = 1000

/** One refused request, as the guard saw it. */
export interface Refusal {
  /** The store key. Kept for `keyOf` and never shown by a read. */
  readonly key: string
  /** A keyed handle of the store key, never the key. */
  readonly entryId: string
  readonly bucket: string
  readonly keyKind: RateLimitKeyKind
  /** Masked before anything is kept. */
  readonly tracker: string
  /** The subject's tenant; `undefined` for an address. */
  readonly tenantId: string | undefined
  /** The route template that refused. */
  readonly route: string
}

/** What a read asks for. */
export interface RefusalQuery {
  readonly limit: number
  readonly bucket?: string | undefined
  readonly tenantId?: string | undefined
}

/** What is kept of one client. */
interface Entry {
  readonly entryId: string
  readonly bucket: string
  readonly keyKind: RateLimitKeyKind
  readonly client: string
  readonly tenantId: string | undefined
  refusals: number
  seenAt: number
  refusedAt: number
  route: string
}

/** The store key of each entry, held apart so no read, inspection or serialization reaches it. */
const KEYS = new WeakMap<Entry, string>()

/** What is said of an entry about to be acted on. */
export interface HeldEntry {
  readonly bucket: string
  readonly keyKind: RateLimitKeyKind
  /** Masked. */
  readonly client: string
}

/** One entry as a read returns it. */
function refused(entry: Entry): RateLimitRefusedClient {
  const { entryId, bucket, keyKind, client, tenantId, refusals, refusedAt, route } = entry
  return Object.freeze({
    entryId,
    bucket,
    keyKind,
    client,
    ...(tenantId === undefined ? {} : { tenantId }),
    refusals,
    lastRefusedAt: new Date(refusedAt).toISOString(),
    lastRoute: route
  })
}

/** The bounded record of refusals. */
export class RefusalSketch {
  private readonly entries = new Map<string, Entry>()
  /** The entry ids at each count, so the least refused is found without a scan. */
  private readonly ranks = new Map<number, Set<string>>()
  /** The least count held; a sweep can leave it stale until the next admission sets it. */
  private lowest = 1
  private evictedAt = -Infinity
  private sweptAt = 0
  private readonly timer: NodeJS.Timeout

  /**
   * @param capacity - The most entries held.
   * @param windowMs - How long an entry outlives its last refusal.
   */
  constructor(
    private readonly capacity: number,
    private readonly windowMs: number
  ) {
    this.timer = setInterval(() => this.sweep(), windowMs)
    this.timer.unref()
  }

  /** How many entries are held. */
  get size(): number {
    return this.entries.size
  }

  /** Count one refusal. */
  record(refusal: Refusal): void {
    const now = performance.now()
    let entry = this.entries.get(refusal.entryId)
    if (entry !== undefined && this.isExpired(entry, now)) {
      this.drop(entry)
      entry = undefined
    }
    if (entry === undefined) entry = this.admit(refusal, now)
    else this.promote(entry)
    entry.seenAt = now
    entry.refusedAt = Date.now()
    entry.route = refusal.route
  }

  /** The entries the query selects, most refused first, then latest. */
  top({ limit, bucket, tenantId }: RefusalQuery): readonly RateLimitRefusedClient[] {
    this.sweep()
    const selected = [...this.entries.values()].filter(
      (entry) =>
        (bucket === undefined || entry.bucket === bucket) &&
        (tenantId === undefined || entry.tenantId === tenantId)
    )
    selected.sort((a, b) => b.refusals - a.refusals || b.seenAt - a.seenAt)
    return Object.freeze(selected.slice(0, limit).map(refused))
  }

  /** What is held of an entry, without its key; `undefined` when the sketch does not hold it. */
  peek(entryId: string): HeldEntry | undefined {
    const entry = this.entries.get(entryId)
    if (entry === undefined) return undefined
    const { bucket, keyKind, client } = entry
    return { bucket, keyKind, client }
  }

  /** The store key of an entry still held. */
  keyOf(entryId: string): string | undefined {
    const entry = this.entries.get(entryId)
    return entry === undefined ? undefined : KEYS.get(entry)
  }

  /** The refusals an entry holds. */
  refusalsOf(entryId: string): number | undefined {
    return this.entries.get(entryId)?.refusals
  }

  /** Forget an entry; with `refusals`, only while it holds that many. */
  forget(entryId: string, refusals?: number): void {
    const entry = this.entries.get(entryId)
    if (entry !== undefined && (refusals === undefined || entry.refusals === refusals)) {
      this.drop(entry)
    }
  }

  /** `false` while an eviction is younger than the window. */
  isComplete(): boolean {
    return performance.now() - this.evictedAt >= this.windowMs
  }

  /** Stop the timer. */
  stop(): void {
    clearInterval(this.timer)
  }

  private isExpired(entry: Entry, now: number): boolean {
    return now - entry.seenAt >= this.windowMs
  }

  /** Make room if needed and add the client, counted above whatever it displaced. */
  private admit(refusal: Refusal, now: number): Entry {
    if (this.entries.size >= this.capacity && now - this.sweptAt >= SWEEP_INTERVAL_MS) this.sweep()
    const refusals = this.entries.size < this.capacity ? 1 : this.evict(now) + 1
    const { entryId, bucket, keyKind, tenantId, route } = refusal
    const client = maskRateLimitClient(refusal.tracker)
    const kept = { entryId, bucket, keyKind, client, tenantId, route }
    const entry: Entry = { ...kept, refusals, seenAt: now, refusedAt: 0 }
    KEYS.set(entry, refusal.key)
    this.entries.set(entryId, entry)
    this.rank(entry)
    if (refusals === 1) this.lowest = 1
    else if (!this.ranks.has(this.lowest)) this.lowest = refusals
    return entry
  }

  /**
   * Remove the entry that has held the lowest count longest. It answers that count, or 0 when the
   * entry had expired: its room was free, so nothing was lost.
   */
  private evict(now: number): number {
    const [entryId] = this.ranks.get(this.lowest) as Set<string>
    const entry = this.entries.get(entryId as string) as Entry
    this.drop(entry)
    if (this.isExpired(entry, now)) return 0
    this.evictedAt = now
    return entry.refusals
  }

  /** Count one more for an entry already held. */
  private promote(entry: Entry): void {
    this.unrank(entry)
    if (!this.ranks.has(this.lowest)) this.lowest += 1
    entry.refusals += 1
    this.rank(entry)
  }

  private rank(entry: Entry): void {
    const ids = this.ranks.get(entry.refusals) ?? new Set<string>()
    this.ranks.set(entry.refusals, ids.add(entry.entryId))
  }

  private unrank(entry: Entry): void {
    const ids = this.ranks.get(entry.refusals) as Set<string>
    ids.delete(entry.entryId)
    if (ids.size === 0) this.ranks.delete(entry.refusals)
  }

  private drop(entry: Entry): void {
    this.unrank(entry)
    this.entries.delete(entry.entryId)
  }

  private sweep(): void {
    const now = performance.now()
    this.sweptAt = now
    for (const entry of this.entries.values()) {
      if (this.isExpired(entry, now)) this.drop(entry)
    }
  }
}
