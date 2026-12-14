/**
 * @fileoverview The audit port of the administration actions: what the application binds, what it
 * is handed, and how an action is held to it. `requested` is recorded before the action runs and
 * refuses it when it cannot be; the outcome is recorded after and never changes the answer.
 * @layer Service
 */
import type { Logger } from '@nestjs/common'

import { frozen } from '../object-prototype'
import { PRINTABLE } from '../printable'
import { settleFirst } from '../settle'
import { untilAborted } from '../until-aborted'
import { writeLog } from '../write-log'
import {
  BYMAX_ADMIN_AUDIT_FAILED,
  auditFailed,
  auditUnavailable,
  invalidActor
} from './admin.errors'

/** The longest an actor field may be. */
const MAX_ACTOR_FIELD_LENGTH = 200

/** Who asks for an action, as the application's own guard resolved it, never from a request body. */
export interface AdminActor {
  /** The administrator's stable identifier: 1 to 200 printable characters, no space at either end. */
  readonly id: string
  /** The plane the administrator signed in on, when the application has more than one. */
  readonly plane?: string
  /** The administrator's tenant, when the application has tenants. */
  readonly tenantId?: string
}

/** One record of an action. */
export interface AdminAuditEvent {
  /** A closed name, such as `core.readiness.refresh`. */
  readonly action: string
  /** Who asked: these three fields at most. */
  readonly actor: AdminActor
  /** ISO 8601 instant the action was requested; the same on both records of it. */
  readonly at: string
  /** What it acts on. */
  readonly target: Readonly<Record<string, string>>
  /** `requested` before it runs, then whether it `succeeded` or `failed`. */
  readonly outcome: 'requested' | 'succeeded' | 'failed'
}

/** Where the application records administration actions. */
export interface IAdminAuditSink {
  /**
   * Record one event. A throw, a rejection or no answer within `auditTimeoutMs` is a failed write.
   *
   * @param event - A frozen object of its own, not reused.
   */
  record(event: AdminAuditEvent): void | Promise<void>
}

/** An action to hold to the audit. */
export interface AuditedAction<T> {
  /** The action's name. */
  readonly action: string
  /** Who asks, as the caller passed it. */
  readonly actor: AdminActor
  /** What it acts on. */
  readonly target: Readonly<Record<string, string>>
  /** Cancels the caller's wait. */
  readonly signal: AbortSignal | undefined
  /** The action itself. */
  readonly run: () => Promise<T>
}

/** What the audit is written with. */
export interface AuditSettings {
  /** The application's sink, when it bound one. */
  readonly sink: IAdminAuditSink | undefined
  /** How long one write may take. */
  readonly timeoutMs: number
  /** Where a lost outcome is reported. */
  readonly logger: Logger
}

/** A field of the actor, or a refusal naming it. */
function actorField(field: string, value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > MAX_ACTOR_FIELD_LENGTH ||
    !PRINTABLE.test(value) ||
    value.trim() !== value
  ) {
    throw invalidActor(field)
  }
  return value
}

/** The actor's own three fields, read once, copied and checked. */
function checkedActor(given: unknown): AdminActor {
  const actor = given as Partial<Record<keyof AdminActor, unknown>> | null | undefined
  const id = actorField('id', actor?.id)
  const plane = actor?.plane
  const tenantId = actor?.tenantId
  return {
    id,
    ...(plane === undefined ? {} : { plane: actorField('plane', plane) }),
    ...(tenantId === undefined ? {} : { tenantId: actorField('tenantId', tenantId) })
  }
}

/** Hand one event to the sink, giving up on it after `timeoutMs`. */
function recordWithin(
  sink: IAdminAuditSink,
  event: AdminAuditEvent,
  timeoutMs: number
): Promise<void> {
  return settleFirst<void>(
    () => sink.record(event),
    (_win, lose) => {
      const timer = setTimeout(() => lose(new Error()), timeoutMs)
      return () => clearTimeout(timer)
    }
  )
}

/**
 * Run an action between its two audit records.
 *
 * The signal cancels only the wait: once `requested` is being written, the action and its outcome
 * record follow the run. A signal already aborted writes and runs nothing.
 *
 * @param settings - The sink, its time limit and the logger.
 * @param request - The action.
 * @returns What the action answered, whether or not its outcome could be recorded.
 * @throws HttpException With `BYMAX_ADMIN_INVALID_ACTOR`, then `BYMAX_ADMIN_AUDIT_UNAVAILABLE` with
 *   no sink, or `BYMAX_ADMIN_AUDIT_FAILED` when `requested` could not be written. What the action
 *   threw.
 */
export async function audited<T>(settings: AuditSettings, request: AuditedAction<T>): Promise<T> {
  const { sink, timeoutMs, logger } = settings
  const { action, target, signal, run } = request
  const actor = checkedActor(request.actor)
  if (sink === undefined || sink === null) throw auditUnavailable()

  const at = new Date().toISOString()
  const write = (outcome: AdminAuditEvent['outcome']): Promise<void> => {
    const event = {
      action,
      actor: frozen({ ...actor }),
      at,
      target: frozen({ ...target }),
      outcome
    }
    return recordWithin(sink, frozen(event), timeoutMs)
  }
  const settle = async (outcome: 'succeeded' | 'failed'): Promise<void> => {
    try {
      await write(outcome)
    } catch {
      // No actor and nothing the sink threw: either may carry what a log must not.
      writeLog(logger, 'error', {
        event: 'CORE_ADMIN_AUDIT_FAILED',
        message: 'The outcome of an administration action could not be audited',
        action,
        code: BYMAX_ADMIN_AUDIT_FAILED
      })
    }
  }

  return untilAborted(async () => {
    try {
      await write('requested')
    } catch {
      throw auditFailed()
    }
    let result: T
    try {
      result = await run()
    } catch (cause) {
      await settle('failed')
      throw cause
    }
    await settle('succeeded')
    return result
  }, signal)
}
