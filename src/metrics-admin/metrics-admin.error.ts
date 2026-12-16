/**
 * @fileoverview The one error the metrics administration services throw. Its message is this
 * package's own text: no store URL, header, response body or caller value is ever in it.
 * @layer Utility
 */
import { HttpException } from '@nestjs/common'

import {
  catalogueOf,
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

/** The `BYMAX_*` catalogue names {@link MetricsAdminError.catalogue} holds. */
export type MetricsAdminCatalogueCode = ReturnType<typeof catalogueOf>

/** An error of the metrics administration surface. */
export class MetricsAdminError extends HttpException {
  /** The stable machine-readable code. */
  readonly code: MetricsAdminErrorCode
  /** The catalogue name of the condition: in `details.catalogue` below 500, or with `exposeInternals`. */
  readonly catalogue: MetricsAdminCatalogueCode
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
    const catalogue = catalogueOf(code)
    super(
      {
        code,
        message,
        details: { catalogue, ...(parameter === undefined ? {} : { parameter }) }
      },
      status,
      { cause }
    )
    this.code = code
    this.catalogue = catalogue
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

/** A failure this package raised itself: its message is library text, so it is kept on `cause`. */
export class StoreFault extends Error {}

/** The fields of a foreign failure worth keeping. */
interface ForeignFailure {
  readonly name: unknown
  readonly code: unknown
  readonly cause: { readonly code: unknown }
}

/** An error class name, and a system or library error code: the shapes worth keeping. */
const ERROR_NAME = /^[A-Z][A-Za-z]{0,40}Error$/
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,63}$/

/** A field when it has the given shape, so that a header or a URL written into it is dropped. */
function shaped(shape: RegExp, read: () => unknown): string | undefined {
  try {
    const value = read()
    return typeof value === 'string' && shape.test(value) ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * What `cause` may hold. A transport or parser error quotes its input, a header or a response body
 * included, so only its name and code survive.
 */
function sanitised(failure: unknown): Error {
  if (failure instanceof StoreFault) return failure
  const foreign = failure as ForeignFailure
  const cause = new Error('the store request failed')
  cause.name = shaped(ERROR_NAME, () => foreign.name) ?? 'Error'
  const code =
    shaped(ERROR_CODE, () => foreign.code) ?? shaped(ERROR_CODE, () => foreign.cause.code)
  return code === undefined ? cause : Object.assign(cause, { code })
}

/** A store that could not be read: `503`. */
export function storeUnavailable(cause: unknown): MetricsAdminError {
  return new MetricsAdminError(
    CORE_STORE_UNAVAILABLE,
    503,
    'the metrics store could not be read',
    undefined,
    sanitised(cause)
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
