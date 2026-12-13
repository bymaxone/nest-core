/**
 * @fileoverview What the administration services refuse at run time.
 * @layer Error
 */
import { HttpException } from '@nestjs/common'

/** A query of an administration read is malformed. Status 400. */
export const BYMAX_ADMIN_INVALID_QUERY = 'BYMAX_ADMIN_INVALID_QUERY'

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
