/**
 * @fileoverview The one error the metrics administration services throw. Its message is this
 * package's own text: no store URL, header, response body or caller value is ever in it.
 * @layer Utility
 */
import { HttpException } from '@nestjs/common'

import {
  CORE_INVALID_QUERY,
  CORE_LIMIT_EXCEEDED,
  CORE_NOT_CONFIGURED,
  CORE_STORE_UNAVAILABLE
} from './metrics-admin.codes'

/** The codes {@link MetricsAdminError} carries. */
export type MetricsAdminErrorCode =
  | typeof CORE_STORE_UNAVAILABLE
  | typeof CORE_INVALID_QUERY
  | typeof CORE_LIMIT_EXCEEDED
  | typeof CORE_NOT_CONFIGURED

/** An error of the metrics administration surface. */
export class MetricsAdminError extends HttpException {
  /** The stable machine-readable code. */
  readonly code: MetricsAdminErrorCode
  /** The name of the parameter that failed, when one did. Never its value. */
  readonly parameter: string | undefined

  /**
   * @param code - The stable code.
   * @param status - The HTTP status the envelope answers with.
   * @param message - Library text only.
   * @param parameter - The name of the parameter that failed.
   * @param cause - The error the failure wraps; kept on `cause` and never shown.
   */
  constructor(
    code: MetricsAdminErrorCode,
    status: number,
    message: string,
    parameter?: string,
    cause?: unknown
  ) {
    super(
      { code, message, ...(parameter === undefined ? {} : { details: { parameter } }) },
      status,
      cause === undefined ? undefined : { cause }
    )
    this.code = code
    this.parameter = parameter
  }
}

/** A parameter that failed validation: `400`. */
export function invalidQuery(parameter: string, reason: string): MetricsAdminError {
  return new MetricsAdminError(CORE_INVALID_QUERY, 400, `${parameter} ${reason}`, parameter)
}

/** A request that went past a published bound: `400`. */
export function limitExceeded(parameter: string, reason: string): MetricsAdminError {
  return new MetricsAdminError(CORE_LIMIT_EXCEEDED, 400, `${parameter} ${reason}`, parameter)
}

/** A store that could not be read: `503`. */
export function storeUnavailable(cause: unknown): MetricsAdminError {
  return new MetricsAdminError(
    CORE_STORE_UNAVAILABLE,
    503,
    'the metrics store could not be read',
    undefined,
    cause
  )
}

/** A feature that is not configured: `503`. */
export function notConfigured(what: string): MetricsAdminError {
  return new MetricsAdminError(CORE_NOT_CONFIGURED, 503, `${what} is not configured`)
}

/** The error a refused option throws at registration: its message names the option, never the value. */
export class MetricsAdminConfigError extends Error {
  /** The option that was refused. */
  readonly option: string

  /**
   * @param option - The option name.
   * @param reason - Library text only.
   */
  constructor(option: string, reason: string) {
    super(`metrics-admin option ${option} ${reason}`)
    this.name = 'MetricsAdminConfigError'
    this.option = option
  }
}
