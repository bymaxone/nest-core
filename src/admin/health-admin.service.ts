/**
 * @fileoverview The detailed readiness read. It reports what the readiness aggregator observed and
 * derives `degraded` from each check's latency; the public probe is not touched. Mount it behind an
 * administrator check.
 * @layer Service
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common'
import type { OnApplicationBootstrap } from '@nestjs/common'

import type { ResolvedCoreOptions } from '../core.options'
import { BYMAX_CORE_OPTIONS } from '../core.tokens'
import type { CheckObservation } from '../health/health.observation'
import { BYMAX_HEALTH_READER } from '../health/health.reader'
import type { IHealthReader } from '../health/health.reader'
import { frozen, isGuardRefusal } from '../object-prototype'
import { refusal } from '../option-validation'
import { settleFirst } from '../settle'
import { writeLog } from '../write-log'
import { readinessUnavailable } from './admin.errors'
import type { ResolvedCoreAdminOptions } from './admin.options'
import { BYMAX_CORE_ADMIN_OPTIONS } from './admin.tokens'
import type { HealthAdminConfig, ReadinessCheckDetail, ReadinessDetail } from './health-admin.types'

/** The threshold of a check the host gave none for. */
const DEFAULT_DEGRADED_ABOVE_MS = 250

/**
 * Refuse a threshold the host gave that no check can exceed: a check is given up on at the timeout.
 *
 * @throws Error Naming the option.
 */
function assertBelowTimeout(name: string, value: number | undefined, timeoutMs: number): void {
  if (value === undefined || value < timeoutMs) return
  const refused = refusal(name, 'below health.indicatorTimeoutMs', value)
  refused.message = `[BymaxCoreAdminModule] ${refused.message}`
  throw refused
}

/** Wait for `work`, or stop waiting when the signal aborts; the work itself goes on. */
function untilAborted<T>(work: () => Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return work()
  signal.throwIfAborted()
  return settleFirst(work, (_win, lose) => {
    const abort = (): void => lose(signal.reason)
    signal.addEventListener('abort', abort)
    return () => signal.removeEventListener('abort', abort)
  })
}

/** The observations, or `undefined` where the runtime-integrity guard refused, the wait included. */
async function observed(
  health: IHealthReader,
  signal: AbortSignal | undefined
): Promise<readonly CheckObservation[] | undefined> {
  try {
    return await untilAborted(() => health.readObservations(), signal)
  } catch (cause) {
    // The caller's own abort reason is theirs, whatever its shape.
    if (cause !== signal?.reason && isGuardRefusal(cause)) return undefined
    throw cause
  }
}

/** One observation as the read reports it. */
function checkDetail(seen: CheckObservation, degradedAboveMs: number): ReadinessCheckDetail {
  const { name, latencyMs, checkedAt, cause, timeoutMs, reason, detail } = seen
  const extra = detail === undefined ? {} : { detail }
  if (seen.isUp) {
    const status = latencyMs > degradedAboveMs ? 'degraded' : 'up'
    return frozen({ name, status, latencyMs, checkedAt, degradedAboveMs, ...extra })
  }
  return frozen({
    name,
    status: 'down' as const,
    checkedAt,
    latencyMs,
    cause: cause as NonNullable<typeof cause>,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(reason === undefined ? {} : { reason }),
    ...extra
  })
}

/** The answer over every check: any down is `error`, else any slow one is `degraded`. */
function overall(checks: readonly ReadinessCheckDetail[]): ReadinessDetail['status'] {
  if (checks.some((check) => check.status === 'down')) return 'error'
  return checks.some((check) => check.status === 'degraded') ? 'degraded' : 'ok'
}

/** The newest instant among the checks, or now when there is none. */
function newest(checks: readonly ReadinessCheckDetail[]): string {
  const instants = checks.map((check) => check.checkedAt).sort()
  return instants.at(-1) ?? new Date().toISOString()
}

/** Reports readiness in detail to an administrator. */
@Injectable()
export class HealthAdminService implements OnApplicationBootstrap {
  private readonly logger = new Logger(HealthAdminService.name)

  /** The aggregator, or nothing with health disabled. */
  private readonly health: IHealthReader | undefined

  /**
   * @param admin - The administration options.
   * @param options - Resolved core options.
   * @param reader - The aggregator's read, absent where health is not registered.
   * @throws Error When a threshold the host gave is not below `health.indicatorTimeoutMs`.
   */
  constructor(
    @Inject(BYMAX_CORE_ADMIN_OPTIONS) private readonly admin: ResolvedCoreAdminOptions,
    @Inject(BYMAX_CORE_OPTIONS) private readonly options: ResolvedCoreOptions,
    @Optional() @Inject(BYMAX_HEALTH_READER) reader?: IHealthReader
  ) {
    // The asynchronous registration provides the aggregator whatever the options say.
    this.health = options.health.enabled ? reader : undefined
    if (this.health === undefined) return
    const { degradedAboveMs, degradedAboveMsByCheck } = admin.health
    const timeoutMs = options.health.indicatorTimeoutMs
    assertBelowTimeout('health.degradedAboveMs', degradedAboveMs, timeoutMs)
    for (const value of Object.values(degradedAboveMsByCheck)) {
      assertBelowTimeout('health.degradedAboveMsByCheck entry', value, timeoutMs)
    }
    this.health.keepDetails()
  }

  /** Warn once about a per-check threshold that names no registered check. */
  onApplicationBootstrap(): void {
    if (this.health === undefined) return
    const names = new Set(this.health.checkNames())
    const unknown = Object.keys(this.admin.health.degradedAboveMsByCheck).filter(
      (name) => !names.has(name)
    )
    if (unknown.length === 0) return
    writeLog(this.logger, 'warn', {
      event: 'CORE_ADMIN_UNKNOWN_CHECK',
      message: 'health.degradedAboveMsByCheck names checks that are not registered; ignored',
      checks: unknown
    })
  }

  /**
   * The last observation of every check. Checks are run only when none has been observed, so a
   * dashboard that polls adds no load on a dependency.
   *
   * @param options - A signal that cancels the wait; a run shared with a probe goes on.
   * @returns A frozen, JSON-serializable detail; status `ok` and no checks with health disabled.
   * @throws HttpException With `BYMAX_READINESS_UNAVAILABLE` when the runtime-integrity guard
   *   refused. The signal's reason when it aborts.
   */
  async readReadiness(options: { readonly signal?: AbortSignal } = {}): Promise<ReadinessDetail> {
    const health = this.health
    const seen = health === undefined ? [] : await observed(health, options.signal)
    if (seen === undefined) throw readinessUnavailable()
    const checks = frozen(seen.map((entry) => checkDetail(entry, this.thresholdOf(entry.name))))
    return frozen({
      status: overall(checks),
      checkedAt: newest(checks),
      isDraining: health?.isDraining() ?? false,
      checks
    })
  }

  /**
   * How readiness is configured. It reports every bound and no secret.
   *
   * @returns A frozen, JSON-serializable configuration.
   */
  describeConfig(): HealthAdminConfig {
    const { enabled, indicatorTimeoutMs, readinessCacheMs } = this.options.health
    const { degradedAboveMs, degradedAboveMsByCheck } = this.admin.health
    const isMetered = this.health?.isMetered() ?? false
    return frozen({
      isHealthEnabled: enabled,
      indicatorTimeoutMs,
      readinessCacheMs,
      degradedAboveMs: degradedAboveMs ?? DEFAULT_DEGRADED_ABOVE_MS,
      degradedAboveMsByCheck,
      checkNames: frozen([...(this.health?.checkNames() ?? [])]),
      isStatusMetricRegistered: isMetered,
      isDurationMetricRegistered: isMetered
    })
  }

  /** The check's own threshold, else the general one. */
  private thresholdOf(name: string): number {
    const { degradedAboveMs, degradedAboveMsByCheck } = this.admin.health
    const own = Object.hasOwn(degradedAboveMsByCheck, name)
      ? degradedAboveMsByCheck[name]
      : undefined
    return own ?? degradedAboveMs ?? DEFAULT_DEGRADED_ABOVE_MS
  }
}
