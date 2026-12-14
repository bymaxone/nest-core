/**
 * @fileoverview The seam between the readiness aggregator and the administration read: the last
 * observation of every check, without the aggregator's class crossing the bundle boundary. Internal
 * to the package; the token is minted with `Symbol.for` so that the bundles share one identity.
 * @layer Contract
 */
import type { CheckObservation } from './health.observation'

/** What the administration read asks the aggregator. */
export interface IHealthReader {
  /**
   * Keep each indicator's filtered `details` in the observations made from now on. Until this is
   * called, the diagnostics switch alone decides whether `details` is read at all.
   */
  keepDetails(): void
  /** The registered checks' names, in declared order, each once. */
  checkNames(): readonly string[]
  /** Whether shutdown has begun. */
  isDraining(): boolean
  /** Whether the checks are recorded on metrics. */
  isMetered(): boolean
  /**
   * The last observation of every check, running the checks first only when there is none and the
   * process is not draining.
   *
   * @returns The observations, or `undefined` when the runtime-integrity guard refused.
   */
  readObservations(): Promise<readonly CheckObservation[] | undefined>
  /**
   * Run every check now, whatever the cache holds, sharing a run already in progress; nothing is run
   * while the process drains.
   *
   * @returns The observations, or `undefined` when the runtime-integrity guard refused the run.
   */
  refreshObservations(): Promise<readonly CheckObservation[] | undefined>
}

/** Binds an {@link IHealthReader}, which exists only where the health feature is registered. */
export const BYMAX_HEALTH_READER: unique symbol = Symbol.for('@bymax-one/nest-core:health-reader')
