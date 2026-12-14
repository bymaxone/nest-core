/**
 * @fileoverview One run of one indicator: called, timed, bounded by the per-indicator timeout, and
 * turned into an outcome that never rejects. It logs nothing and keeps nothing; the aggregator does
 * both.
 * @layer Service
 */
import { assertPromiseIntact, frozen, ownIntrinsicConstructor } from '../object-prototype'
import { ignoreRejection, settleFirst } from '../settle'
import type { MonotonicClock } from '../timing/timing.clock'
import type { NamedIndicator } from './health.discovery'
import type { HealthCheckEntry, HealthIndicatorResult } from './health.interfaces'
import { redactCredentials, snapshotDetail } from './health.observation'
import type { CheckObservation } from './health.observation'
import type { HealthTransitionCause } from './health.transition'

/**
 * The surfaced diagnostic message is at most this many characters, including the
 * trailing ellipsis added when a longer message is truncated.
 */
const MAX_ERROR_MESSAGE_LENGTH = 300

/** Appended to a truncated message; counts toward {@link MAX_ERROR_MESSAGE_LENGTH}. */
const TRUNCATION_ELLIPSIS = '...'

/**
 * A rejection reason's top-level message, whole. Never the raw error object, its stack, or any
 * nested cause.
 */
function rejectionMessage(reason: unknown): string {
  try {
    // An `Error`'s `message` is coerced rather than trusted. It is a writable
    // property, so `Object.assign(new Error(), { message: null })` is an `Error`
    // whose message is not a string — reading it throws nothing, and every
    // string operation on it then throws instead, outside this guard.
    return String(reason instanceof Error ? reason.message : reason)
  } catch {
    // Coercing an exotic reason (a null-prototype object, a throwing `toString`,
    // a `message` getter that throws) must not throw here: this runs inside the
    // rejection-to-`down` conversion, and a throw would reject the wrapper and
    // hide every other indicator.
    return 'Unknown error'
  }
}

/** Bound a message to {@link MAX_ERROR_MESSAGE_LENGTH}. */
function truncated(message: string): string {
  if (message.length <= MAX_ERROR_MESSAGE_LENGTH) {
    return message
  }
  return `${message.slice(0, MAX_ERROR_MESSAGE_LENGTH - TRUNCATION_ELLIPSIS.length)}${TRUNCATION_ELLIPSIS}`
}

/**
 * Summarize a rejection reason into a bounded-length message for the log.
 *
 * The result is written to the logger, not to the readiness response. An
 * indicator usually does not author this text — it lets a driver's error
 * propagate, and driver errors carry hosts, ports and sometimes credentials —
 * so bounding it is not enough to make it safe to serve. Where it goes is what
 * makes it safe.
 *
 * @param reason - Whatever was thrown or rejected with.
 * @returns At most 300 characters.
 */
export function summarizeRejection(reason: unknown): string {
  return truncated(rejectionMessage(reason))
}

/**
 * One indicator's resolved result, paired with why it is down. The cause cannot
 * be recovered from the entry afterwards: a timeout and a deliberate `down` are
 * the same entry once `health.exposeIndicatorErrors` is off, its production
 * setting. A union, so the reporter needs no branch for an impossible state.
 */
export type IndicatorOutcome =
  | {
      /** The entry as the readiness response will carry it. */
      readonly entry: HealthCheckEntry
      /** What the aggregator remembers of this run. */
      readonly observation: CheckObservation
      /** The dependency answered healthy. */
      readonly isUp: true
    }
  | {
      /** The entry as the readiness response will carry it. */
      readonly entry: HealthCheckEntry
      /** What the aggregator remembers of this run. */
      readonly observation: CheckObservation
      /** The dependency is not reachable. */
      readonly isUp: false
      /** Why. Carried in the type so the reporter needs no defensive branch. */
      readonly cause: HealthTransitionCause
    }

/** What every run of one readiness pass shares. */
export interface RunSettings {
  /** The per-indicator timeout, in milliseconds. */
  readonly timeoutMs: number
  /** Whether the details and a rejection's message are served on the readiness response. */
  readonly exposeErrors: boolean
  /** Whether observations keep the filtered `details`. */
  readonly keepsDetails: boolean
  /** What a run is timed with. */
  readonly clock: MonotonicClock
}

/**
 * An object with no prototype, as a promise is resolved with it: resolving reads `then` along the
 * object's chain, so one planted on `Object.prototype` would otherwise decide the verdict.
 *
 * @param value - The fields of the object.
 * @returns The same fields on an object that inherits nothing.
 */
export function outcomeOf<T extends object>(value: T): T {
  return frozen({ __proto__: null, ...value })
}

/** The fields every observation has, read when the outcome is had. */
function observed(
  name: string,
  latencyMs: number
): Pick<CheckObservation, 'name' | 'latencyMs' | 'checkedAt'> {
  return { name, latencyMs, checkedAt: new Date().toISOString() }
}

/**
 * The outcome of an indicator that answered. Anything that is not `up` counts as down, matching how
 * the aggregate status reads the same field, so a misbehaving indicator cannot be down in the
 * response and up in the log.
 */
function answered(entry: HealthCheckEntry, observation: CheckObservation): IndicatorOutcome {
  return observation.isUp
    ? outcomeOf({ entry, observation, isUp: true })
    : outcomeOf({ entry, observation, isUp: false, cause: { kind: 'reported-down' } })
}

/**
 * Read a result into the response entry and the observation. With the diagnostics switch off and
 * no detail kept, only `status` is read, so an unreadable diagnostic cannot turn an up indicator
 * down; kept details are read on their own, behind their own guard, for the same reason.
 */
function readResult(
  name: string,
  result: HealthIndicatorResult,
  latencyMs: number,
  settings: RunSettings
): IndicatorOutcome {
  // The details are whatever the indicator chose to return, and the response is usually
  // reachable without credentials, so they are served only with the diagnostics switch on.
  const { status, ...rest } = settings.exposeErrors ? result : { status: result.status }
  // The name is set last, so an indicator that returns its own `name` cannot spoof the declared one.
  const entry = settings.exposeErrors ? { status, ...rest, name } : { name, status }
  const served = rest as { readonly details?: unknown }
  const detail = settings.keepsDetails
    ? snapshotDetail(() => (settings.exposeErrors ? served.details : result.details))
    : undefined
  const isUp = status === 'up'
  return answered(
    entry,
    outcomeOf({
      ...observed(name, latencyMs),
      isUp,
      ...(isUp ? {} : { cause: 'reported-down' as const }),
      ...(detail === undefined ? {} : { detail })
    })
  )
}

/** The outcome of an indicator that threw, rejected, or returned something unreadable. */
function rejected(
  name: string,
  reason: unknown,
  latencyMs: number,
  exposeErrors: boolean
): IndicatorOutcome {
  const whole = rejectionMessage(reason)
  const message = truncated(whole)
  // The sink and the log line usually end in a log, so they get the message redacted.
  const redacted = truncated(redactCredentials(whole))
  return outcomeOf({
    entry: exposeErrors
      ? { name, status: 'down', details: { error: message } }
      : { name, status: 'down' },
    observation: outcomeOf({
      ...observed(name, latencyMs),
      isUp: false,
      cause: 'rejected',
      reason: redacted
    }),
    isUp: false,
    cause: { kind: 'rejected', message: redacted }
  })
}

/**
 * Read one indicator's result as an outcome. A rejection, a synchronous throw and an unreadable
 * result are all `down`: the conversion never rejects, so it cannot hide another indicator's result.
 *
 * @param named - The indicator to run, with the name it was read under.
 * @param controller - Its signal is aborted when the timeout is up, or when the guard refuses the run.
 * @param settings - What this pass shares.
 * @returns The outcome, with the cause behind it.
 */
async function checkIndicator(
  { name, indicator }: NamedIndicator,
  controller: AbortController,
  settings: RunSettings
): Promise<IndicatorOutcome> {
  const startedAt = settings.clock.now()
  const elapsed = (): number => Math.round(settings.clock.now() - startedAt)
  try {
    const returned = indicator.check(controller.signal)
    try {
      assertPromiseIntact()
      ownIntrinsicConstructor(returned)
    } catch (refusal) {
      ignoreRejection(returned)
      controller.abort()
      throw refusal
    }
    const result = await ownIntrinsicConstructor(returned)
    return readResult(name, result, elapsed(), settings)
  } catch (reason) {
    return rejected(name, reason, elapsed(), settings.exposeErrors)
  }
}

/** The outcome of an indicator the aggregator stopped waiting for. */
function timedOut(name: string, timeoutMs: number): IndicatorOutcome {
  return outcomeOf({
    entry: { name, status: 'down', details: { timedOutAfterMs: timeoutMs } },
    observation: outcomeOf({
      ...observed(name, timeoutMs),
      isUp: false,
      cause: 'timed-out',
      timeoutMs
    }),
    isUp: false,
    cause: { kind: 'timed-out', timeoutMs }
  })
}

/**
 * Run one indicator against a per-indicator timeout. A rejection or a timeout both resolve (never
 * reject) to a `down` entry, and the timer is cleared once the check ends. By the time the timeout
 * answers, the signal handed to the indicator is aborted, so a check that can cancel its query is
 * told to stop. The two are settled by `settleFirst`, never by a `Promise` static.
 *
 * Nothing is logged here. Every down path returns its cause instead, and the
 * caller decides what is worth a line.
 *
 * @param named - The indicator to run, with the name it was read under.
 * @param settings - What this pass shares.
 * @returns The named check entry — the indicator's real result, or a `down`
 *   entry describing the timeout or the summarized rejection reason — with the
 *   observation and the cause behind it.
 */
export function runIndicator(
  named: NamedIndicator,
  settings: RunSettings
): Promise<IndicatorOutcome> {
  const controller = new AbortController()
  const { timeoutMs } = settings
  return settleFirst<IndicatorOutcome>(
    () => checkIndicator(named, controller, settings),
    (win) => {
      const timer = setTimeout(() => {
        controller.abort()
        win(timedOut(named.name, timeoutMs))
      }, timeoutMs)
      return () => clearTimeout(timer)
    }
  )
}
