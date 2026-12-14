/**
 * @fileoverview What `HealthAdminService` returns.
 * @layer Contract
 */
import type { CheckDetail } from '../health/health.observation'

/** A check that answered healthy. */
export interface ReadinessUpCheck {
  /** The check's name, as the indicator declares it. */
  readonly name: string
  /** `degraded` when it answered more slowly than `degradedAboveMs`. */
  readonly status: 'up' | 'degraded'
  /** Whole milliseconds the check took, on a monotonic clock. */
  readonly latencyMs: number
  /** ISO 8601 instant the check finished. */
  readonly checkedAt: string
  /** The threshold this check is held to. */
  readonly degradedAboveMs: number
  /**
   * The indicator's `details`, filtered to scalar values. Indicator and driver text may carry hosts
   * and ports: serve it only behind an administrator check.
   */
  readonly detail?: CheckDetail
}

/** A check whose dependency is not reachable. */
export interface ReadinessDownCheck {
  /** The check's name, as the indicator declares it. */
  readonly name: string
  /** The dependency is not reachable. */
  readonly status: 'down'
  /** ISO 8601 instant the check finished or was given up on. */
  readonly checkedAt: string
  /** How long the aggregator waited before it had the outcome; the bound for `timed-out`. */
  readonly latencyMs: number
  /** Whether the indicator threw, answered `down`, or never answered. */
  readonly cause: 'rejected' | 'reported-down' | 'timed-out'
  /** The bound that elapsed, for `timed-out`. */
  readonly timeoutMs?: number
  /**
   * For `rejected`: the top-level message, at most 300 characters, or `"[redacted]"` when it may
   * hold a credential. It may carry hosts and ports.
   */
  readonly reason?: string
  /** The indicator's `details`, filtered to scalar values. */
  readonly detail?: CheckDetail
}

/** One check of a {@link ReadinessDetail}. */
export type ReadinessCheckDetail = ReadinessUpCheck | ReadinessDownCheck

/** The last observation of every readiness check. */
export interface ReadinessDetail {
  /** `ok` with no check down or degraded; `degraded` with none down and one slow; else `error`. */
  readonly status: 'ok' | 'degraded' | 'error'
  /** ISO 8601 instant of the newest check in `checks`; the instant of the read when there is none. */
  readonly checkedAt: string
  /** True while the process is draining and the public probe answers not ready. */
  readonly isDraining: boolean
  /** The checks in declared order; empty with health disabled. */
  readonly checks: readonly ReadinessCheckDetail[]
}

/** How readiness is configured in this deployment. */
export interface HealthAdminConfig {
  /** Whether the health feature is on. */
  readonly isHealthEnabled: boolean
  /** `health.indicatorTimeoutMs`. */
  readonly indicatorTimeoutMs: number
  /** `health.readinessCacheMs`. */
  readonly readinessCacheMs: number
  /** The threshold of a check that has none of its own. */
  readonly degradedAboveMs: number
  /** The per-check thresholds, as configured. */
  readonly degradedAboveMsByCheck: Readonly<Record<string, number>>
  /** How long one audit write may take before the sink is given up on. */
  readonly auditTimeoutMs: number
  /** The registered checks' names. */
  readonly checkNames: readonly string[]
  /** Whether `bymax_core_health_status` is registered. */
  readonly isStatusMetricRegistered: boolean
  /** Whether `bymax_core_health_check_duration_seconds` is registered. */
  readonly isDurationMetricRegistered: boolean
}
