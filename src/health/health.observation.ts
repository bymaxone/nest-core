/**
 * @fileoverview What the readiness aggregator remembers of the last run of a check, and the filter an
 * indicator's `details` pass through before they are kept: bounded, scalar, and with no text that
 * may hold a credential.
 * @layer Utility
 */
import { frozen } from '../object-prototype'

/** The longest a kept detail string, or a kept key, may be. */
const MAX_DETAIL_TEXT = 200

/** The most detail keys kept for one check. */
const MAX_DETAIL_KEYS = 20

/** A value a kept detail may hold. */
export type DetailValue = string | number | boolean | null

/** An indicator's `details` after filtering. */
export type CheckDetail = Readonly<Record<string, DetailValue>>

/** The last run of one check. */
export interface CheckObservation {
  /** The check's name, as the indicator declares it. */
  readonly name: string
  /** Whether the dependency answered healthy. */
  readonly isUp: boolean
  /** Whole milliseconds from the call to the outcome; the bound for a timeout. */
  readonly latencyMs: number
  /** ISO 8601 instant the outcome was had. */
  readonly checkedAt: string
  /** Why it is down. */
  readonly cause?: 'rejected' | 'reported-down' | 'timed-out'
  /** The bound that elapsed, for `timed-out`. */
  readonly timeoutMs?: number
  /** The rejection's message, redacted and truncated, for `rejected`. */
  readonly reason?: string
  /** The indicator's filtered `details`, when they are kept and any of them qualify. */
  readonly detail?: CheckDetail
}

// A secret name followed by `=` or `:` and a value, a `Bearer` token, or an `Authorization` value.
// Any name ending in one of the words counts.
const NAMED_CREDENTIAL =
  /(?<![\w.-])[\w.-]*(?:password|pwd|token|secret|api[_-]?key)["']?\s*[:=]\s*\S|\bbearer\s+\S|\bauthorization["']?\s*[:=]/i

// What MySQL says about whether a password was sent, which names no secret.
const PASSWORD_WAS_SENT = /\busing password: (?:YES|NO)\)/g

/**
 * Whether a string may hold a credential: a named one, or an `@` anywhere after a `://`. A password
 * in a URL may hold `/`, `?`, `#` or a space unencoded, so no character ends that search.
 */
function holdsCredentials(text: string): boolean {
  const scheme = text.indexOf('://')
  return (
    (scheme !== -1 && text.indexOf('@', scheme) !== -1) ||
    NAMED_CREDENTIAL.test(text.replace(PASSWORD_WAS_SENT, ' '))
  )
}

/**
 * Replace a string that may hold a credential. Applied before any truncation: a cut that removed
 * what marks the credential would leave it unrecognizable and served.
 *
 * @param text - Any text a driver or an indicator authored.
 * @returns The text, or `"[redacted]"`.
 */
export function redactCredentials(text: string): string {
  return holdsCredentials(text) ? '[redacted]' : text
}

/** The value as it is kept, or `undefined` for one that is dropped. */
function keptValue(value: unknown): DetailValue | undefined {
  if (typeof value === 'string') return redactCredentials(value).slice(0, MAX_DETAIL_TEXT)
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'boolean' || value === null) return value
  return undefined
}

/** The first qualifying own enumerable entries of a `details` object. */
function keptEntries(details: object): [string, DetailValue][] {
  const entries: [string, DetailValue][] = []
  for (const key of Object.keys(details)) {
    if (entries.length === MAX_DETAIL_KEYS) break
    if (key.length > MAX_DETAIL_TEXT || holdsCredentials(key)) continue
    const value = keptValue((details as Record<string, unknown>)[key])
    if (value !== undefined) entries.push([key, value])
  }
  return entries
}

/**
 * Filter what an indicator returned as `details`. Reading it runs the indicator's own getters and
 * traps, so whatever throws leaves the check with no detail rather than with a different status.
 *
 * @param read - Reads the `details` value.
 * @returns The frozen filtered copy, or `undefined` when nothing qualifies or it cannot be read.
 */
export function snapshotDetail(read: () => unknown): CheckDetail | undefined {
  try {
    const details = read()
    if (typeof details !== 'object' || details === null || Array.isArray(details)) return undefined
    const entries = keptEntries(details)
    return entries.length === 0 ? undefined : frozen(Object.fromEntries(entries))
  } catch {
    return undefined
  }
}
