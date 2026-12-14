/**
 * @fileoverview `HealthService`, the readiness aggregator. Runs every
 * registered `IHealthIndicator` concurrently, applies a per-indicator
 * timeout, and converts a rejection or a timeout into a `down` entry, so one
 * failing or slow indicator never hides the results of the others. No
 * dependency on `@nestjs/terminus`: this is a small, fully tested local
 * implementation (a deliberate spec decision, see the technical
 * specification §8.4). Indicators run flat and concurrently, with no
 * dependency ordering between checks.
 *
 * One run of one indicator is `health.run.ts`. This is also where a readiness failure becomes a record: the aggregator holds
 * the last state of every check and reports each *change*, to its own logger and
 * to an `IHealthTransitionSink` when one is bound. Why that rule belongs here
 * rather than in each consuming backend is argued in `health.transition.ts`.
 * @layer Service
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { BeforeApplicationShutdown, OnApplicationBootstrap } from '@nestjs/common'
import { DiscoveryService, Reflector } from '@nestjs/core'

import { containRejection } from '../contain-rejection'
import type { ResolvedCoreOptions } from '../core.options'
import {
  BYMAX_CORE_OPTIONS,
  BYMAX_HEALTH_INDICATORS,
  BYMAX_HEALTH_TRANSITION_SINK
} from '../core.tokens'
import type { ProviderScanner } from '../discovery'
import { asHostError } from '../host-error'
import {
  assertPromiseIntact,
  frozen,
  isGuardRefusal,
  ownIntrinsicConstructor,
  promiseAltered
} from '../object-prototype'
import { ignoreRejection } from '../settle'
import { BYMAX_TIMING_CLOCK, DEFAULT_MONOTONIC_CLOCK } from '../timing/timing.clock'
import type { MonotonicClock } from '../timing/timing.clock'
import { writeLog } from '../write-log'
import { discoverIndicators, mergeIndicators, nameIndicators } from './health.discovery'
import type { NamedIndicator } from './health.discovery'
import type { HealthCheckEntry, HealthResponse, IHealthIndicator } from './health.interfaces'
import type { CheckObservation } from './health.observation'
import type { IHealthReader } from './health.reader'
import { outcomeOf, runIndicator, summarizeRejection } from './health.run'
import type { IndicatorOutcome, RunSettings } from './health.run'
import { BYMAX_HEALTH_STATUS_RECORDER } from './health.status-recorder'
import type { IHealthStatusRecorder } from './health.status-recorder'
import type {
  HealthTransition,
  HealthTransitionCause,
  IHealthTransitionSink
} from './health.transition'

/**
 * The log entry for a check that went down. `message` is this package's own text: what a rejecting
 * indicator said goes as an `Error` under `err`, so the logger treats it as the host's data, and the
 * other fields are closed or numeric.
 *
 * @param name - The check's name.
 * @param cause - Why it is down.
 * @returns The entry to write.
 */
function downEntry(name: string, cause: HealthTransitionCause): HealthLogEntry {
  const down = { event: 'CORE_HEALTH_DOWN', message: 'The health check went down', check: name }
  switch (cause.kind) {
    case 'rejected':
      return { ...down, cause: cause.kind, err: new Error(cause.message) }
    case 'timed-out':
      return { ...down, cause: cause.kind, timeoutMs: cause.timeoutMs }
    case 'reported-down':
      return { ...down, cause: cause.kind }
  }
}

/** What the aggregator writes to the log: an event code, library text, closed fields, and the host's error. */
interface HealthLogEntry {
  readonly event: string
  readonly message: string
  readonly check?: string
  readonly cause?: HealthTransitionCause['kind']
  readonly timeoutMs?: number
  readonly err?: Error
}

/**
 * The readiness aggregator. Injected with the health-indicator multi-token
 * and the resolved core options, from which it reads
 * `health.indicatorTimeoutMs`.
 */
@Injectable()
export class HealthService
  implements OnApplicationBootstrap, BeforeApplicationShutdown, IHealthReader
{
  /**
   * Nest's own logger, scoped to this class. The failure reason of a `down`
   * indicator is written here rather than into the HTTP response, so the
   * diagnostic survives without being served to whoever can reach the probe.
   */
  private readonly logger = new Logger(HealthService.name)

  /**
   * The effective readiness set, computed once. Discovery walks the whole
   * provider graph, and readiness is polled continuously; recomputing per
   * request would put that walk on the probe's path for no benefit, since the
   * container's providers do not change after bootstrap.
   */
  private effectiveIndicators: readonly NamedIndicator[] | undefined

  /**
   * The last state observed per check name, absent until the first observation,
   * tagged with the probe that observed it and with what that run measured. Keyed by name, so one map serves
   * every check and one dependency can neither trigger nor suppress another's
   * line. This is the state that makes the difference between a line per change
   * and a line per probe.
   */
  private readonly lastState = new Map<
    string,
    { readonly isUp: boolean; readonly seq: number; observation: CheckObservation }
  >()

  /** Whether observations keep each indicator's filtered `details`; set by the administration read. */
  private keepsDetails = false

  /**
   * Counts readiness runs, so an outcome can be ordered against what is already
   * recorded. Concurrent probes share one run, but a `checkReadiness` call made
   * by indicator code before that run is shared starts another, which can finish
   * first. Comparing states alone would then let the stale observation win.
   */
  private probeSequence = 0

  /** Set once shutdown begins, after which readiness answers not ready without running anything. */
  private draining = false

  /** The readiness run in progress, shared by every probe that arrives while it lasts. */
  private inflight: Promise<HealthResponse> | undefined

  /** Whether the line for a refused runtime was written and no probe has answered since. */
  private refusing = false

  /** Counts the answers refused over an altered runtime, so a forced run can tell it was one. */
  private refusals = 0

  /**
   * The last finished readiness answer and when it finished, reused for `readinessCacheMs`. The time is
   * monotonic: a wall clock stepped backwards would otherwise keep a stale answer, and make a
   * window of `0` reuse one.
   */
  private cached: { readonly at: number; readonly response: HealthResponse } | undefined

  /**
   * @param indicators - Every explicitly registered indicator; empty when none
   *   resolve. Injected with `@Optional()`: `BymaxCoreModule` binds no local
   *   default for this token, so a consumer's own `BYMAX_HEALTH_INDICATORS`
   *   binding (from their own, globally-visible module) is not shadowed by one;
   *   when nothing is bound, this defaults to an empty array.
   * @param options - Resolved core options; supplies `indicatorTimeoutMs`.
   * @param discovery - Nest's provider-graph reader, present only when
   *   `DiscoveryModule` is imported, which `BymaxCoreModule` does exactly when
   *   discovery can be needed. Optional so this service stays constructible
   *   without it when the feature is off.
   * @param reflector - Nest's metadata reader, used to match the indicator
   *   marker. Optional for the same reason.
   * @param transitionSink - Receives one event per change of readiness state.
   *   `@Optional()` and bound to nothing by default, for the same reason as the
   *   indicator array: a local default here would shadow a consumer's override.
   * @param statusRecorder - Records each check on metrics, when metrics and health are both on.
   * @param clock - What each check is timed with.
   */
  constructor(
    @Optional()
    @Inject(BYMAX_HEALTH_INDICATORS)
    private readonly indicators: readonly IHealthIndicator[] = [],
    @Inject(BYMAX_CORE_OPTIONS) private readonly options: ResolvedCoreOptions,
    // Injected by Nest's token, but typed as the narrow contract this service
    // actually uses: the dependency is "something that lists providers", not the
    // whole discovery service.
    @Optional() @Inject(DiscoveryService) private readonly discovery?: ProviderScanner,
    @Optional() @Inject(Reflector) private readonly reflector?: Reflector,
    @Optional()
    @Inject(BYMAX_HEALTH_TRANSITION_SINK)
    private readonly transitionSink?: IHealthTransitionSink,
    @Optional()
    @Inject(BYMAX_HEALTH_STATUS_RECORDER)
    private readonly statusRecorder?: IHealthStatusRecorder,
    @Optional()
    @Inject(BYMAX_TIMING_CLOCK)
    private readonly clock: MonotonicClock = DEFAULT_MONOTONIC_CLOCK
  ) {}

  /**
   * Report one check's current state, emitting only when it differs from the
   * last state observed for that name.
   *
   * The asymmetry on a first observation is deliberate. A first observation that
   * is FAILING is a transition: a process that boots against a dependency
   * already down would otherwise look healthy in the log forever. A first
   * observation that is HEALTHY is not: that is the expected state, and
   * announcing it would write one line per dependency on every boot — the noise
   * the probe-path exclusion exists to keep out.
   *
   * A cause is recorded at the transition, so a dependency that stays down while
   * its failure mode changes underneath keeps the first one. That is the cost of
   * one line per outage instead of one per probe.
   *
   * @param outcome - The indicator's resolved outcome for this probe.
   * @param seq - The probe that produced it, from {@link probeSequence}.
   */
  private reportTransition(outcome: IndicatorOutcome, seq: number): void {
    const name = outcome.entry.name
    const previous = this.lastState.get(name)
    // An outcome no newer than the one already recorded describes a moment that
    // has since been superseded, so it is dropped rather than reported. Probes
    // share one run, but a `checkReadiness` call made by indicator code before
    // that run is shared starts another, which can finish first.
    //
    // `<=` rather than `<` also settles the one case where two outcomes share a
    // probe: nothing stops a consumer binding two indicators under the same
    // name — `mergeIndicators` dedupes the discovered set against the explicit
    // one, not the explicit one against itself — and the first observation of a
    // name is what the aggregate response reports, so it is what the log follows
    // too. Names that differ are unaffected: their first outcome finds no
    // previous entry at all.
    if (previous !== undefined && seq <= previous.seq) {
      // Two indicators under one name in one probe: the administration read shows the one that is
      // down, as the aggregate answer counts it.
      if (seq === previous.seq && !outcome.isUp && previous.observation.isUp) {
        previous.observation = outcome.observation
      }
      return
    }
    const changed = previous?.isUp !== outcome.isUp
    // Recorded even when the state is unchanged, so the newest probe to observe
    // this check is always what a later-arriving outcome is ordered against.
    this.lastState.set(name, { isUp: outcome.isUp, seq, observation: outcome.observation })
    this.statusRecorder?.record(name, outcome.isUp)
    if (!changed) return
    if (outcome.isUp) {
      if (previous === undefined) {
        return
      }
      this.describe(
        {
          event: 'CORE_HEALTH_RECOVERED',
          message: 'The dependency is reachable again',
          check: name
        },
        false
      )
      this.emit({ name, isUp: true, durationMs: outcome.observation.latencyMs })
      return
    }
    this.describe(downEntry(name, outcome.cause), true)
    const { latencyMs: durationMs } = outcome.observation
    this.emit({ name, isUp: false, cause: outcome.cause, durationMs })
  }

  /**
   * Write a transition to this package's own logger, unless a sink is bound —
   * the reasoning for standing down is on `IHealthTransitionSink`.
   *
   * Down is a warning, not an error: an unreachable dependency is what readiness
   * exists to route around, while `error` is what pages someone.
   *
   * @param message - The line to write.
   * @param isDown - Whether it describes a check going down, which sets the level.
   */
  private describe(message: HealthLogEntry, isDown: boolean): void {
    if (this.transitionSink !== undefined) {
      return
    }
    this.writeLine(message, isDown)
  }

  /**
   * Write one line to this package's logger, absorbing a logger that fails.
   *
   * Nest's logger is replaceable, so what this calls is application code. It can
   * throw — most plausibly for the very reason a transition is being reported at
   * all, when the sink and the logger share a backend that is down. Uncontained
   * that throw leaves the readiness path: synchronously it rejects the probe,
   * and from the asynchronous sink handler it becomes an unhandled rejection.
   * Either way a healthy deployment leaves rotation because its logging broke,
   * which is the outcome this whole seam exists to prevent.
   *
   * The failure is swallowed rather than reported, because a logger is the last
   * place a failure could be reported to. There is nowhere left to go.
   *
   * @param message - The line to write.
   * @param asWarning - Whether to write it at warning level.
   */
  private writeLine(message: HealthLogEntry, asWarning: boolean): void {
    writeLog(this.logger, asWarning ? 'warn' : 'log', message)
  }

  /**
   * Hand a transition to the consumer's sink, if one is bound. A failure is
   * contained: readiness answering `500` because its own logging broke would
   * take a healthy deployment out of rotation over an observability fault.
   *
   * Both ways a sink can fail are caught, for the same reason `runIndicator`
   * defends against an indicator that throws synchronously — a public seam
   * cannot assume the implementation behind it honors its own signature.
   * `record` is declared to return `void`, but TypeScript accepts any return
   * value in a void-returning position, so `async record()` compiles and is the
   * shape a consumer reaches for when the logger it delegates to is async. Its
   * rejection lands a microtask after the `try` block has exited, which is an
   * unhandled rejection rather than the contained failure documented on the
   * contract.
   *
   * Whatever comes back is assimilated with `Promise.resolve`, not tested with
   * `instanceof Promise`: `Promise` is a per-realm binding, so an `async` sink
   * defined in another realm returns a native promise that fails `instanceof`
   * here, and a userland promise library's result is not an instance either.
   * Assimilation is the language's own thenable test, and it is inert for the
   * `undefined` an ordinary synchronous sink returns.
   *
   * @param transition - The event to deliver.
   */
  private emit(transition: HealthTransition): void {
    if (this.transitionSink === undefined) {
      return
    }
    try {
      containRejection(this.transitionSink.record(transition), (error: unknown) => {
        this.reportSinkFailure(error)
      })
    } catch (error: unknown) {
      this.reportSinkFailure(error)
    }
  }

  /**
   * Log a sink failure, without letting it reach the probe.
   *
   * @param error - Whatever the sink threw or rejected with.
   */
  private reportSinkFailure(error: unknown): void {
    const message = summarizeRejection(error)
    // The thrown error would carry the redacted text back into the line as its cause.
    const options = message === '[redacted]' ? undefined : { cause: asHostError(error) }
    this.writeLine(
      {
        event: 'CORE_HEALTH_SINK_FAILED',
        message: 'The transition sink threw and was ignored',
        err: new Error(message, options)
      },
      true
    )
  }

  /**
   * Resolve the readiness set once the whole container is instantiated.
   *
   * Bound to `onApplicationBootstrap`, not `onModuleInit`: module-init hooks run
   * concurrently across modules, so a provider this scan needs may not exist
   * yet. Running here also means a provider marked as an indicator but not
   * implementing the contract fails the boot, instead of failing the first
   * readiness probe in production.
   */
  onApplicationBootstrap(): void {
    this.resolveIndicators()
  }

  /**
   * The effective readiness set, computed on first use and memoized.
   *
   * @returns The explicit indicators, plus the discovered ones when the feature
   *   is enabled.
   * @throws Error When discovery is enabled but Nest's discovery services are
   *   not reachable, which means this service was constructed outside
   *   `BymaxCoreModule`; a silent fallback would leave an operator believing
   *   checks are running that never run.
   */
  private resolveIndicators(): readonly NamedIndicator[] {
    if (this.effectiveIndicators !== undefined) {
      return this.effectiveIndicators
    }
    // Gated on `enabled` as well as `autoDiscover`: the asynchronous path
    // registers this service whatever the options say, and scanning for a
    // feature that is switched off would let a misdeclared indicator fail a boot
    // that never asked for readiness at all.
    if (!this.options.health.enabled) {
      this.effectiveIndicators = []
      return this.effectiveIndicators
    }
    if (!this.options.health.autoDiscover) {
      this.effectiveIndicators = nameIndicators(this.indicators)
      return this.effectiveIndicators
    }
    if (this.discovery === undefined || this.reflector === undefined) {
      throw new Error(
        "[BymaxCoreModule] health.autoDiscover is enabled but Nest's DiscoveryService is not available. " +
          'Register the health feature through BymaxCoreModule, which imports DiscoveryModule for it.'
      )
    }
    this.effectiveIndicators = mergeIndicators(
      this.indicators,
      discoverIndicators(this.discovery, this.reflector)
    )
    return this.effectiveIndicators
  }

  /**
   * Stop reporting ready the moment shutdown begins, so a load balancer stops routing here while
   * the process drains. Nothing cached or in progress is consulted again: every later probe is answered
   * before either is read.
   */
  beforeApplicationShutdown(): void {
    this.draining = true
  }

  /** Keep each indicator's filtered `details` in the observations made from now on. */
  keepDetails(): void {
    this.keepsDetails = true
  }

  /** The registered checks' names, in declared order, each once. */
  checkNames(): readonly string[] {
    return [...new Set(this.resolveIndicators().map((entry) => entry.name))]
  }

  /** Whether shutdown has begun. */
  isDraining(): boolean {
    return this.draining
  }

  /** Whether the checks are recorded on metrics. */
  isMetered(): boolean {
    return this.statusRecorder !== undefined
  }

  /**
   * The last observation of every check. Nothing is run when there is one, so polling it adds no
   * load on a dependency; with none, it shares the run a probe would start.
   *
   * @returns The observations, or `undefined` when the runtime-integrity guard refused.
   */
  async readObservations(): Promise<readonly CheckObservation[] | undefined> {
    if (promiseAltered()) return undefined
    if (this.lastState.size === 0 && !this.draining) {
      const run = this.checkReadiness()
      await ownIntrinsicConstructor(run)
      // A run that left nothing behind, with checks to run, is one the guard refused.
      if (this.lastState.size === 0 && this.resolveIndicators().length > 0) return undefined
    }
    return this.observations()
  }

  /**
   * Run every check now, whatever the cache holds, sharing a run already in progress. Nothing is run
   * while the process drains.
   *
   * @returns The observations, or `undefined` when the runtime-integrity guard refused the run.
   */
  async refreshObservations(): Promise<readonly CheckObservation[] | undefined> {
    if (promiseAltered()) return undefined
    if (!this.draining) {
      const refusals = this.refusals
      await ownIntrinsicConstructor(this.checkReadiness(true))
      if (this.refusals !== refusals) return undefined
    }
    return this.observations()
  }

  /** What is remembered of every check. */
  private observations(): readonly CheckObservation[] {
    return Array.from(this.lastState.values(), (state) => state.observation)
  }

  /**
   * Liveness check: the process is up and able to respond. Runs no
   * indicators, so it never depends on the health of anything else.
   *
   * @returns The documented liveness shape: `{ status: 'ok', checks: [] }`.
   */
  checkLiveness(): HealthResponse {
    return { status: 'ok', checks: [] }
  }

  /**
   * Readiness check: run every indicator in the effective set concurrently and
   * aggregate the results. `status` is `'ok'` only when every indicator
   * reports `up`; an empty indicator list is vacuously `'ok'`.
   *
   * Probes share the work: one that arrives while a run is in progress awaits it, and for
   * `health.readinessCacheMs` after it ends the answer is returned without running anything.
   * The endpoint is usually unauthenticated, so probe volume must not set dependency volume.
   * Once shutdown has begun the answer is always not ready. The returned object is shared between
   * callers and must not be mutated.
   *
   * @param isFresh - Run the checks whatever the cache holds; a run in progress is still shared.
   * @returns The aggregated health response.
   */
  async checkReadiness(isFresh = false): Promise<HealthResponse> {
    if (this.draining) {
      return outcomeOf({ status: 'error', checks: frozen([{ name: 'shutdown', status: 'down' }]) })
    }
    // The clock is read first, so no built-in a host can replace runs between the checks and the `await`.
    const now = performance.now()
    if (promiseAltered()) return this.refused()
    const cached = this.cached
    if (
      !isFresh &&
      cached !== undefined &&
      now - cached.at < this.options.health.readinessCacheMs
    ) {
      this.refusing = false
      return cached.response
    }
    const run = (this.inflight ??= this.runReadiness())
    // Starting a run calls indicator code: the check is made again after it, right before the `await`.
    if (promiseAltered()) {
      ignoreRejection(run)
      return this.refused()
    }
    return await ownIntrinsicConstructor(run)
  }

  /**
   * The answer while what a promise's settling reads is not as at load: not ready, and one line the
   * first time, since a verdict awaited through a replaced constructor could be forged.
   *
   * @returns The not-ready response, on an object that inherits nothing.
   */
  private refused(): HealthResponse {
    this.refusals += 1
    if (!this.refusing) {
      this.refusing = true
      this.writeLine(
        {
          event: 'CORE_HEALTH_RUNTIME_ALTERED',
          message: 'A promise built-in was replaced: readiness answers not ready',
          check: 'runtime'
        },
        true
      )
    }
    return outcomeOf({ status: 'error', checks: frozen([{ name: 'runtime', status: 'down' }]) })
  }

  /**
   * Run every indicator once and record the answer; the run every concurrent probe awaits, forgotten once
   * it ends.
   *
   * @returns The aggregated health response.
   */
  private async runReadiness(): Promise<HealthResponse> {
    try {
      const collecting = this.collect()
      // Its own constructor, so the `await` reads none from the prototype: a swapped one would answer
      // for the run and leave a refusal of `collect` unhandled.
      ownIntrinsicConstructor(collecting)
      return await collecting
    } catch (cause) {
      if (!isGuardRefusal(cause) && !promiseAltered()) throw cause
      return this.refused()
    } finally {
      this.inflight = undefined
    }
  }

  /** What every run of this pass shares. */
  private runSettings(): RunSettings {
    return {
      timeoutMs: this.options.health.indicatorTimeoutMs,
      exposeErrors: this.options.health.exposeIndicatorErrors,
      keepsDetails: this.keepsDetails,
      clock: this.clock
    }
  }

  /**
   * Start every indicator and read each outcome in turn, then record the answer.
   *
   * @returns The aggregated health response.
   */
  private async collect(): Promise<HealthResponse> {
    const settings = this.runSettings()
    // Taken before the probes run, so an outcome is ordered by when its probe
    // started rather than by when it happened to finish.
    const seq = ++this.probeSequence
    const started = this.resolveIndicators().map((entry) => runIndicator(entry, settings))
    // Every check is marked handled before the first `await`: one that rejects while an earlier one is
    // awaited would otherwise be an unhandled rejection.
    const total = started.length
    let marked = 0
    while (marked !== total) {
      ignoreRejection(started[marked] as Promise<unknown>)
      marked += 1
    }
    // Index reads and writes only: an indicator has run by now, and a `push`, `map` or `every` it replaced
    // would otherwise decide the answer.
    const outcomes: IndicatorOutcome[] = []
    for (let at = 0; at < started.length; at += 1) {
      assertPromiseIntact()
      outcomes[at] = await (started[at] as Promise<IndicatorOutcome>)
    }
    assertPromiseIntact()
    return this.publish(outcomes, seq)
  }

  /**
   * Record every outcome of a finished pass and answer from them. It runs after every indicator has
   * settled, not as each one does, so the lines follow the declared indicator order rather than which
   * dependency answered first — otherwise two readings of one outage order their logs differently.
   *
   * @param outcomes - The outcomes, in declared order.
   * @param seq - The probe that produced them.
   * @returns The aggregated health response.
   */
  private publish(outcomes: readonly IndicatorOutcome[], seq: number): HealthResponse {
    const entries: HealthCheckEntry[] = []
    let allUp = true
    for (let at = 0; at < outcomes.length; at += 1) {
      const outcome = outcomes[at] as IndicatorOutcome
      this.reportTransition(outcome, seq)
      // Every executed check is measured, one superseded by a later probe included.
      this.statusRecorder?.observeDuration(outcome.entry.name, outcome.observation.latencyMs / 1000)
      entries[at] = outcome.entry
      if (outcome.entry.status !== 'up') allUp = false
    }
    const checks = frozen(entries)
    const status = allUp ? 'ok' : 'error'
    const response = outcomeOf<HealthResponse>({ status, checks })
    // A run started earlier never replaces the answer of one started later.
    if (seq === this.probeSequence) this.cached = { at: performance.now(), response }
    this.refusing = false
    return response
  }
}
