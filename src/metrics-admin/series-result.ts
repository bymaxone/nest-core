/**
 * @fileoverview The result shape of a series read, and the folding of series past `topN` into one
 * remainder series. Pure: no I/O.
 * @layer Domain
 */

/** One `[epochMs, value]` pair; epoch milliseconds, ascending. */
export type SeriesPoint = readonly [number, number]

/** One series of a result. */
export interface SeriesEntry {
  /**
   * The group's label values as `name=value,...`, the metric name when ungrouped, `other` for the
   * remainder. A backslash, comma or equals sign inside a value is written with a backslash before
   * it, so two different groups never share a label; a name is a label name and holds none of them.
   */
  readonly label: string
  readonly points: readonly SeriesPoint[]
  /** True for the series that folds everything past `topN`. */
  readonly isRemainder: boolean
}

/** What `querySeries` returns. */
export interface SeriesResult {
  readonly series: readonly SeriesEntry[]
  /** `per_second`, `cores`, or a catalogue unit. */
  readonly unit: string
  readonly topN: number
  /** False when series were folded into the remainder. */
  readonly isComplete: boolean
}

/** How the remainder combines the folded series at one timestamp. */
export type FoldMode = 'sum' | 'max'

/** Total of a series, the ranking key. */
function weight(entry: SeriesEntry): number {
  return entry.points.reduce((sum, [, value]) => sum + Math.abs(value), 0)
}

/** Combine folded series pointwise by timestamp. */
function fold(entries: readonly SeriesEntry[], mode: FoldMode): SeriesEntry {
  const byTime = new Map<number, number>()
  for (const entry of entries) {
    for (const [time, value] of entry.points) {
      const seen = byTime.get(time)
      byTime.set(
        time,
        seen === undefined ? value : mode === 'sum' ? seen + value : Math.max(seen, value)
      )
    }
  }
  const points = [...byTime.entries()].sort((a, b) => a[0] - b[0])
  return { label: 'other', points, isRemainder: true }
}

/**
 * Keep the `topN` heaviest series and fold the rest into one remainder.
 *
 * @param entries - Every series read.
 * @param topN - How many to keep.
 * @param mode - `sum` for rates and sums, `max` for quantiles, averages and maxima.
 * @returns The kept series, the remainder last, and whether anything was folded.
 */
export function foldToTopN(
  entries: readonly SeriesEntry[],
  topN: number,
  mode: FoldMode
): { readonly series: readonly SeriesEntry[]; readonly isComplete: boolean } {
  if (entries.length <= topN) return { series: entries, isComplete: true }
  const ranked = [...entries].sort((a, b) => weight(b) - weight(a))
  return { series: [...ranked.slice(0, topN), fold(ranked.slice(topN), mode)], isComplete: false }
}
