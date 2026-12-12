/**
 * @fileoverview The unit of a metric, read from its name. A name that resolves to no unit is a
 * metric the catalogue cannot describe honestly, and a test fails on it.
 * @layer Domain
 */

/** The units the catalogue reports. */
export type MetricUnit = 'seconds' | 'bytes' | 'ratio' | 'info' | 'count'

/** Name suffixes in priority order. A gauge of a count has no unit word in its name, so those are listed. */
const SUFFIXES: readonly (readonly [string, MetricUnit])[] = [
  ['_seconds_total', 'seconds'],
  ['_seconds', 'seconds'],
  ['_bytes_total', 'bytes'],
  ['_bytes', 'bytes'],
  ['_ratio', 'ratio'],
  ['_utilization', 'ratio'],
  ['_utilization_summary', 'ratio'],
  ['_utilization_histogram', 'ratio'],
  ['_info', 'info'],
  ['_total', 'count'],
  ['_handles', 'count'],
  ['_requests', 'count'],
  ['_resources', 'count'],
  ['_fds', 'count'],
  ['_inflight', 'count'],
  ['_in_flight', 'count']
]

/**
 * The unit a metric name implies.
 *
 * @param name - The metric name.
 * @returns The unit, or `undefined` when no suffix of the name states one.
 */
export function unitOf(name: string): MetricUnit | undefined {
  return SUFFIXES.find(([suffix]) => name.endsWith(suffix))?.[1]
}
