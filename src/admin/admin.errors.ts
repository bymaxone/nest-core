/**
 * @fileoverview What the administration services refuse at run time.
 * @layer Error
 */
import { HttpException } from '@nestjs/common'

/** A query of an administration read is malformed. Status 400. */
export const BYMAX_ADMIN_INVALID_QUERY = 'BYMAX_ADMIN_INVALID_QUERY'

/** The runtime-integrity guard refused the readiness run. Status 503. */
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
