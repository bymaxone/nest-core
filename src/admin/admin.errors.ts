/**
 * @fileoverview What the administration services refuse at run time.
 * @layer Error
 */
import { HttpException } from '@nestjs/common'

import { BYMAX_ADMIN_INVALID_QUERY } from '../envelope/error-codes'

/** A query of an administration read is malformed. Status 400. */
export { BYMAX_ADMIN_INVALID_QUERY }

/**
 * The runtime-integrity guard refused the readiness run, or a refresh was asked while the process
 * drains. Status 503.
 */
export const BYMAX_READINESS_UNAVAILABLE = 'BYMAX_READINESS_UNAVAILABLE'

/** The refusal of a readiness read the guard would not vouch for. */
export function readinessUnavailable(): HttpException {
  return new HttpException(
    {
      code: BYMAX_READINESS_UNAVAILABLE,
      message: 'Readiness cannot be read: a built-in of the runtime was replaced'
    },
    503
  )
}

/** The refusal of a refresh asked while the process drains, when no check runs. */
export function readinessDraining(): HttpException {
  return new HttpException(
    {
      code: BYMAX_READINESS_UNAVAILABLE,
      message: 'Readiness was not refreshed: the process is draining'
    },
    503
  )
}

/** A refusal naming the parameter, never its value. */
export function invalidAdminQuery(parameter: string, reason: string): HttpException {
  return new HttpException(
    {
      code: BYMAX_ADMIN_INVALID_QUERY,
      message: `${parameter} ${reason}`,
      details: { parameter }
    },
    400
  )
}

/** No audit sink is bound, so the action did not run. Status 503. */
export const BYMAX_ADMIN_AUDIT_UNAVAILABLE = 'BYMAX_ADMIN_AUDIT_UNAVAILABLE'

/**
 * The audit sink threw or did not answer in time. On `requested` the action does not run and the call
 * answers 503; on an outcome write the code is only logged.
 */
export const BYMAX_ADMIN_AUDIT_FAILED = 'BYMAX_ADMIN_AUDIT_FAILED'

/** The actor of an action is missing or malformed. Status 400. */
export const BYMAX_ADMIN_INVALID_ACTOR = 'BYMAX_ADMIN_INVALID_ACTOR'

/** The refusal of an action nothing can record. */
export function auditUnavailable(): HttpException {
  return new HttpException(
    {
      code: BYMAX_ADMIN_AUDIT_UNAVAILABLE,
      message: 'No audit sink is bound: the action was not run'
    },
    503
  )
}

/** The refusal of an action whose request could not be recorded. */
export function auditFailed(): HttpException {
  return new HttpException(
    {
      code: BYMAX_ADMIN_AUDIT_FAILED,
      message: 'The action could not be audited: it was not run'
    },
    503
  )
}

/** A refusal naming the actor field, never its value. */
export function invalidActor(field: string): HttpException {
  return new HttpException(
    {
      code: BYMAX_ADMIN_INVALID_ACTOR,
      message: `actor.${field} must be 1 to 200 printable characters, with no space at either end`,
      details: { parameter: `actor.${field}` }
    },
    400
  )
}

/** `unblockClient` was asked while `BymaxRateLimitModule` is not wired. Status 409. */
export const BYMAX_RATE_LIMIT_NOT_CONFIGURED = 'BYMAX_RATE_LIMIT_NOT_CONFIGURED'

/** `unblockClient` named an entry this process does not hold. Status 404. */
export const BYMAX_RATE_LIMIT_ENTRY_NOT_FOUND = 'BYMAX_RATE_LIMIT_ENTRY_NOT_FOUND'

/** The refusal of an unblock asked of an application with no limiter. */
export function rateLimitNotConfigured(): HttpException {
  return new HttpException(
    { code: BYMAX_RATE_LIMIT_NOT_CONFIGURED, message: 'The rate limiter is not configured' },
    409
  )
}

/** The refusal of an unblock naming an entry the record does not hold. */
export function rateLimitEntryNotFound(): HttpException {
  return new HttpException(
    { code: BYMAX_RATE_LIMIT_ENTRY_NOT_FOUND, message: 'No refused client has that entry id' },
    404
  )
}
