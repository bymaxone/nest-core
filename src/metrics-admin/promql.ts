/**
 * @fileoverview The only place a query string is built. No caller text becomes PromQL except as a
 * double-quoted label value, escaped here; every name is checked against the label-name grammar or
 * the catalogue before it is written.
 * @layer Domain
 */
import { invalidQuery } from './metrics-admin.error'
import { isLabelName, MAX_LABEL_VALUE_LENGTH } from './metrics-admin.options'

/** A metric name as Prometheus writes it. */
const METRIC_NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/

/** Whether `value` holds a control character no escape covers (tab, line feed and carriage return have one). */
function hasUnescapable(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if ((code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f)
      return true
  }
  return false
}

/**
 * A label value as a PromQL string literal body: backslash, double quote and the three whitespace
 * controls escaped, so nothing in it can end the string.
 *
 * @param parameter - The parameter name, for the refusal.
 * @param value - The caller's value.
 * @returns The escaped body, without the surrounding quotes.
 * @throws {MetricsAdminError} `core.invalid_query` when it is not a string, is empty or too long, or has a control character.
 */
export function escapeLabelValue(parameter: string, value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_LABEL_VALUE_LENGTH) {
    throw invalidQuery(parameter, `must be a string of 1 to ${MAX_LABEL_VALUE_LENGTH} characters`)
  }
  if (hasUnescapable(value)) throw invalidQuery(parameter, 'must not contain control characters')
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('\t', '\\t')
}

/** A metric name checked against the grammar. */
export function metricName(name: string): string {
  if (!METRIC_NAME.test(name)) throw invalidQuery('metric', 'is not a metric name')
  return name
}

/** A label name checked against the grammar. */
export function labelName(parameter: string, name: string): string {
  if (!isLabelName(name)) throw invalidQuery(parameter, 'has a name that is not a label name')
  return name
}

/** `{a="x",b="y"}` from validated equalities; the empty selector is the empty string. */
export function selectorOf(equalities: readonly (readonly [string, string])[]): string {
  if (equalities.length === 0) return ''
  return `{${equalities.map(([name, value]) => `${name}="${escapeLabelValue(name, value)}"`).join(',')}}`
}

/** ` by (a, b)` for a non-empty list, `` otherwise. */
export function byClause(labels: readonly string[]): string {
  return labels.length === 0 ? '' : ` by (${labels.join(', ')})`
}
