/**
 * @fileoverview `BymaxExceptionFilter`, the outermost exception filter that
 * formats every error leaving an application into the stable {@link ErrorEnvelope}.
 * It reads the request path and method through the framework-agnostic
 * `HttpAdapter` accessors, so Express and Fastify behave identically, and it
 * targets HTTP execution contexts only: GraphQL and RPC contexts are rethrown
 * untouched (documented HTTP-first limitation).
 *
 * Three mapping rules apply, in order:
 *
 * 1. `HttpException` carrying an explicit `code` passes that domain code and its
 *    message through verbatim, and its details too below status 500 (a 5xx body
 *    carries no details unless `exposeInternals` is on), so the `BYMAX_` prefix stays
 *    reserved for codes this package emits. The fields are read flat off the
 *    response or from a nested `error` object, since both shapes are in use
 *    across the `@bymax-one` libraries.
 * 2. A validation-shaped `HttpException` (response carrying a `message` array,
 *    the form produced by Nest validation pipes) becomes
 *    `BYMAX_VALIDATION_FAILED` with one structured `details` entry per violation.
 * 3. Any other `HttpException` derives its code from the status via the shared
 *    catalog.
 * 4. A value that is not an `HttpException` but carries a 4xx status it marked
 *    exposable — an `http-errors` instance from the body pipeline, such as a
 *    `PayloadTooLargeError` (413) or a malformed-JSON `SyntaxError` (400) — keeps
 *    that status and its safe message. A self-reported 5xx does not: it, and
 *    every other unrecognised throw, collapses to a fixed, production-safe 500
 *    that never leaks internals unless `exposeInternals` is on (development only).
 *
 * A request refused before routing never has its parser text returned, because that
 * text quotes the input: V8's JSON excerpt, a header value, the path. A body-pipeline
 * error carrying a string `type` (rule 4, or as the `cause` of the `HttpException` the
 * adapter wraps it in) and a plain 400 `HttpException` raised while the request matched
 * no route (rule 3) get a fixed message per status; the status is kept. Fastify's own
 * error texts are not covered. A middleware that throws a plain
 * `BadRequestException` before routing loses its message to this; it keeps it by
 * throwing with a `code` (rule 1).
 * @layer Filter
 */
import { Catch, HttpException, Inject, Optional } from '@nestjs/common'
import type { ArgumentsHost, ExceptionFilter, OnModuleDestroy } from '@nestjs/common'
import { HttpAdapterHost } from '@nestjs/core'

import { containRejection } from '../contain-rejection'
import type { ResolvedCoreOptions } from '../core.options'
import {
  BYMAX_CORE_OPTIONS,
  BYMAX_CORRELATION_PROVIDER,
  BYMAX_TRACE_CONTEXT,
  BYMAX_UNEXPECTED_ERROR_SINK
} from '../core.tokens'
import { NoopCorrelationIdProvider } from '../defaults.providers'
import type { ITraceContextProvider } from '../telemetry/trace-context'
import { NoopTraceContextProvider } from '../telemetry/trace-context'
import { UNMATCHED_ROUTE, readRequestInfo } from '../timing/request-info.accessor'
import type { RequestShape } from '../timing/request-info.accessor'
import type { ICorrelationIdProvider } from './correlation.interfaces'
import { BYMAX_INTERNAL_ERROR, BYMAX_VALIDATION_FAILED, codeForStatus } from './error-codes'
import { assembleEnvelope } from './error-envelope'
import type { ErrorDetails, ErrorEnvelope } from './error-envelope'
import { RepeatWindow } from './repeat-window'
import type { IUnexpectedErrorSink, UnexpectedErrorReport } from './unexpected-error.sink'

/** HTTP status used for the production-safe collapse of any unknown error. */
const INTERNAL_ERROR_STATUS = 500

/** Fixed, end-user-safe message for a collapsed unknown error. */
const INTERNAL_ERROR_MESSAGE = 'Internal server error'

/** Fixed, end-user-safe message for a validation failure; specifics live in details. */
const VALIDATION_FAILED_MESSAGE = 'Validation failed'

/** Fixed message for a malformed request refused before routing. */
const MALFORMED_REQUEST_MESSAGE = 'Malformed request'

/**
 * Fixed message per status for a request refused before routing. The parser's own message can
 * quote the input (a JSON excerpt, a header value, the path), so it is never returned.
 */
const PRE_ROUTING_MESSAGES: ReadonlyMap<number, string> = new Map([
  [400, MALFORMED_REQUEST_MESSAGE],
  [413, 'Request entity too large'],
  [415, 'Unsupported media type']
])

/** An absolute-form request target's `scheme "://"` prefix (RFC 3986 §3). */
const ABSOLUTE_FORM_PREFIX = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//

/**
 * The request path: no query, no fragment, and no scheme or authority.
 *
 * Both adapters return the request target as received. An origin-form target
 * carries the query, where reset codes and tokens travel; an absolute-form one
 * (`GET http://<userinfo>@host/p`, as a proxy sends it) also carries the
 * authority, valid or not. The envelope reaches the client and any log that
 * stores it, so it carries the path its contract names and no more.
 *
 * Read by the RFC 3986 grammar rather than a URL parser: the authority ends at
 * the first `/`, `?` or `#`, and everything before that is dropped whether or
 * not it would parse. A parser that rejects a malformed authority leaves
 * nothing to fall back on but the whole target.
 *
 * @param url - The request target the adapter reports.
 * @returns The path; `/` when the target has none, and the asterisk form as
 *   received.
 */
function pathOf(url: unknown): string {
  let target = String(url)
  const prefix = ABSOLUTE_FORM_PREFIX.exec(target)
  if (prefix !== null) {
    const afterScheme = target.slice(prefix[0].length)
    const authorityEnd = afterScheme.search(/[/?#]/)
    target = authorityEnd === -1 ? '' : afterScheme.slice(authorityEnd)
  }
  const pathEnd = target.search(/[?#]/)
  const path = pathEnd === -1 ? target : target.slice(0, pathEnd)
  return path === '' ? '/' : path
}

/**
 * Neutral view of the current request handed to {@link BymaxExceptionFilter}
 * mappers and to the {@link BymaxExceptionFilter.onUnexpectedError} seam. It
 * exposes only the framework-agnostic surface (path, method, correlation id,
 * trace id).
 */
export interface FilterErrorContext {
  /** HTTP method, read through the adapter (Express and Fastify neutral). */
  readonly method: string
  /** Request URL path, read through the adapter (Express and Fastify neutral). */
  readonly path: string
  /** Correlation id for the current request; absent when no provider resolves one. */
  readonly correlationId?: string
  /**
   * Trace the request ran under; absent when telemetry is off or nothing was
   * recording. Present here whatever `telemetry.exposeTraceId` says: the seam
   * feeds a logging pipeline, where the id is exactly what makes an error
   * findable, and only the response body is gated by that option.
   */
  readonly traceId?: string
}

/**
 * Locate the object carrying a domain error's `code`, `message` and `details`.
 *
 * Two shapes are accepted, because both are in use across the `@bymax-one`
 * libraries and a consumer wiring two of them should not have to know which one
 * each throws:
 *
 * - flat, `{ code, message, details }` directly on the response, and
 * - nested, `{ error: { code, message, details } }`, which is what
 *   `@bymax-one/nest-auth`'s `AuthException` builds.
 *
 * Nesting is only followed when the inner object actually carries a string
 * `code`. Without that check, any exception whose body happens to have an
 * `error` key — a passthrough from an upstream service, a hand-built response —
 * would have its `message` read from a place that means something else.
 *
 * @param response - The value returned by `HttpException.getResponse()`.
 * @returns The object to read the domain fields from, or `undefined` when the
 *   response carries no domain error at all.
 */
function resolveErrorCarrier(response: string | object): object | undefined {
  if (typeof response !== 'object' || response === null) {
    return undefined
  }
  if (hasStringCode(response)) {
    return response
  }
  // No `'error' in response` guard: an absent key reads as `undefined`, which the type test
  // below rejects on its own. The extra check only restated it.
  const nested: unknown = (response as { error?: unknown }).error
  if (typeof nested === 'object' && nested !== null && hasStringCode(nested)) {
    return nested
  }
  return undefined
}

/**
 * Whether an object carries a string `code`, which is what marks it as a domain
 * error rather than an arbitrary response body.
 *
 * @param value - The candidate carrier.
 * @returns `true` when a string `code` is present.
 */
function hasStringCode(value: object): boolean {
  return 'code' in value && typeof (value as { code: unknown }).code === 'string'
}

/**
 * Extract an explicit domain `code` from a resolved carrier.
 *
 * @param carrier - The object located by {@link resolveErrorCarrier}.
 * @returns The string `code`.
 */
function extractExplicitCode(carrier: object): string {
  return (carrier as { code: string }).code
}

/**
 * Extract the structured `details` a domain error attached to itself.
 *
 * The value is whatever the throwing library put there, so it is passed through
 * unchanged when it is one of the two shapes the contract admits, and dropped
 * otherwise rather than reshaped into something the caller did not write. A
 * `null` — which `AuthException` uses to mean "no details" — is not details.
 *
 * @param carrier - The object located by {@link resolveErrorCarrier}.
 * @returns The structured context, or `undefined` when there is none.
 */
function extractExplicitDetails(carrier: object): ErrorDetails | undefined {
  const details: unknown = (carrier as { details?: unknown }).details
  // One test admits both shapes the contract allows and rejects everything else. An array is an
  // object, so it needs no branch of its own; an absent key and a scalar both fail the type test;
  // and `null` is excluded explicitly, which is the only one of those that `typeof` would let
  // through.
  return typeof details === 'object' && details !== null ? (details as ErrorDetails) : undefined
}

/** Inclusive lower bound of the HTTP client-error range. */
const CLIENT_ERROR_MIN = 400

/** Exclusive upper bound of the HTTP client-error range, and the first server-error status. */
const CLIENT_ERROR_MAX = 500

/** One server failure held for the summary that closes its window. */
interface ServerErrorOccurrence {
  /** The exception, whose cause a sink can write. */
  readonly exception: HttpException
  /** The request context it was raised under. */
  readonly context: FilterErrorContext
  /** The route template it was raised on. */
  readonly route: string
}

/** The client-error status and safe message read off an exposed non-`HttpException` error. */
interface ExposedClientError {
  /** The 4xx status the error reported. */
  readonly status: number
  /** The error's own message, which `expose: true` marks safe to return. */
  readonly message: string
}

/**
 * Recognize a thrown value that is not a Nest `HttpException` but still carries a client-error
 * HTTP status it has marked safe to surface.
 *
 * The concrete case is the framework's own body pipeline: Express's `body-parser` throws
 * `http-errors` instances — `PayloadTooLargeError` (413), a malformed-JSON `SyntaxError` (400),
 * an unsupported media type (415) — before any Nest handler runs. Each is a plain `Error` with a
 * numeric `status`/`statusCode` and `expose: true`, the `http-errors` flag meaning "this status
 * and message describe the client's request, not our internals." Without this, every one of them
 * collapses to a generic `500`: a client that sent a 2 MB body, or malformed JSON, is told the
 * server failed, and a monitor counts a server error for a request that never reached the app.
 *
 * Deliberately restricted to the 4xx range even when `expose` is set. A 5xx is a server failure
 * whatever a library flagged it, and the whole point of the generic collapse is that a server
 * failure never surfaces its own account of itself — so a self-reported 5xx stays a `500`.
 *
 * @param exception - The thrown value.
 * @returns The status and safe message when the error is an exposed client error, else `undefined`.
 */
function resolveExposedClientError(exception: unknown): ExposedClientError | undefined {
  if (typeof exception !== 'object' || exception === null) {
    return undefined
  }
  const candidate = exception as {
    expose?: unknown
    status?: unknown
    statusCode?: unknown
    type?: unknown
  }
  if (candidate.expose !== true) {
    return undefined
  }
  // Prefer `status`, fall back to `statusCode` — `http-errors` sets both, other libraries set one.
  const status = Number.isInteger(candidate.status) ? candidate.status : candidate.statusCode
  // `Number.isInteger` rather than `typeof === 'number'`: the latter admits `NaN` and a
  // non-integer, and `NaN` slips past both range comparisons (`NaN < 400` and `NaN >= 500` are
  // each false), which would carry an invalid `statusCode` into the envelope and on to
  // `httpAdapter.reply`. Only a whole number in the 4xx range is a status this honours. The
  // `typeof` narrows `unknown` to `number`; `Number.isInteger` then rejects `NaN` and a fraction.
  if (
    typeof status !== 'number' ||
    !Number.isInteger(status) ||
    status < CLIENT_ERROR_MIN ||
    status >= CLIENT_ERROR_MAX
  ) {
    return undefined
  }
  // A string `type` is how the body pipeline names its refusals (`entity.parse.failed`,
  // `charset.unsupported`, ...), and their messages quote the request. Read off the marker, never
  // the message text.
  const fixed = typeof candidate.type === 'string' ? PRE_ROUTING_MESSAGES.get(status) : undefined
  const message = exception instanceof Error ? exception.message : ''
  return { status, message: fixed ?? (message === '' ? INTERNAL_ERROR_MESSAGE : message) }
}

/**
 * The fixed message for an `HttpException` an adapter built from a refusal of the request.
 *
 * The adapter copies the original's message, which quotes the request. A parser's `cause` is
 * exposed, typed and of the same status: replaced on any route, as middleware may parse after
 * routing. Before routing any 400 is replaced, unless the application exposed an untyped error
 * that is no parse error.
 *
 * @param exception - The HTTP exception being formatted.
 * @param status - Its status.
 * @param request - The platform request.
 * @returns The fixed message, or `undefined` when the exception keeps its own.
 */
function preRoutingMessage(
  exception: HttpException,
  status: number,
  request: unknown
): string | undefined {
  const fixed = PRE_ROUTING_MESSAGES.get(status)
  if (fixed === undefined) {
    return undefined
  }
  const cause = exception.cause as
    { type?: unknown; message?: unknown; expose?: unknown; statusCode?: unknown } | null | undefined
  const parsed = typeof cause?.type === 'string'
  const exposed = cause?.expose === true
  if (parsed && exposed && cause.statusCode === status && cause.message === exception.message) {
    return fixed
  }
  const parseError = cause instanceof SyntaxError || cause instanceof URIError
  if (!parsed && (status !== 400 || (exposed && !parseError))) {
    return undefined
  }
  return readRequestInfo(request as RequestShape).route === UNMATCHED_ROUTE ? fixed : undefined
}

/**
 * Detect the validation shape: an `HttpException` response object whose
 * `message` is an array, the form Nest validation pipes produce.
 *
 * @param response - The value returned by `HttpException.getResponse()`.
 * @returns `true` when the response carries an array of violations.
 */
function isValidationResponse(
  response: string | object
): response is { message: readonly unknown[] } {
  return (
    typeof response === 'object' &&
    response !== null &&
    'message' in response &&
    Array.isArray((response as { message: unknown }).message)
  )
}

/**
 * Translate a violation array into structured detail entries: a plain string
 * violation becomes `{ issue }`; an already-structured object is kept verbatim.
 *
 * @param violations - The array of constraint messages or objects.
 * @returns One structured detail entry per violation.
 */
function toValidationDetails(violations: readonly unknown[]): ErrorDetails {
  return violations.map((violation) =>
    typeof violation === 'string' ? { issue: violation } : violation
  )
}

/**
 * Extract the human-readable message from an `HttpException`.
 *
 * @param response - The value returned by `HttpException.getResponse()`.
 * @param exception - The exception, used as the fallback message source.
 * @returns The string message from the response, or the exception's own message.
 */
function extractHttpMessage(
  response: string | object,
  exception: HttpException,
  carrier?: object
): string {
  if (typeof response === 'string') {
    return response
  }
  // The carrier is preferred when one was resolved, because a domain error that
  // nests its fields also carries the message that belongs to its code. Reading
  // the response's own `message` there would answer with the framework's
  // summary of the exception — `"Auth Exception"` for every distinct failure —
  // while the message naming the actual one sits one level down.
  const source = carrier ?? response
  if (typeof source === 'object' && source !== null && 'message' in source) {
    const message: unknown = (source as { message: unknown }).message
    if (typeof message === 'string') {
      return message
    }
  }
  return exception.message
}

/** Internals message for a thrown value that cannot be read or stringified. */
const UNREPRESENTABLE_MESSAGE = 'Unrepresentable thrown value'

/**
 * Build the development-only internals dump for a collapsed unknown error: the
 * original message, and the stack when present.
 *
 * Total, because it runs on whatever was thrown: a value with no prototype has
 * no `toString`, and a getter on `stack` or `message` can throw. Failing here
 * would cost the response and the hooks, so the dump degrades instead.
 *
 * @param exception - The original thrown value.
 * @returns The `{ message, stack? }` object surfaced only when `exposeInternals` is on.
 */
function buildInternalDetails(exception: unknown): ErrorDetails {
  try {
    if (exception instanceof Error) {
      return exception.stack !== undefined
        ? { message: exception.message, stack: exception.stack }
        : { message: exception.message }
    }
    return { message: String(exception) }
  } catch {
    return { message: UNREPRESENTABLE_MESSAGE }
  }
}

/** Whether the response was answered already, on Express (the response itself) or on Fastify (its `raw`). */
function isAnswered(response: unknown): boolean {
  const held = response as { headersSent?: boolean; writableEnded?: boolean; raw?: object }
  const answering = held.raw ?? held
  const raw = answering as { headersSent?: boolean; writableEnded?: boolean }
  return (
    held.headersSent === true ||
    held.writableEnded === true ||
    raw.headersSent === true ||
    raw.writableEnded === true
  )
}

/**
 * Global exception filter emitting the stable error envelope. Registered as the
 * outermost `APP_FILTER` when the envelope feature is enabled, so it formats
 * every error that escapes a handler, including those thrown by other filters.
 */
@Catch()
export class BymaxExceptionFilter implements ExceptionFilter, OnModuleDestroy {
  /** Clock used to stamp the envelope timestamp; overridable in tests via fake timers. */
  private readonly now: () => Date = (): Date => new Date()

  /** The resolved correlation provider, or the no-op fallback when none is bound. */
  private readonly correlation: ICorrelationIdProvider

  /** The resolved trace-context provider, or the no-op fallback when none is bound. */
  private readonly traceContext: ITraceContextProvider

  /** Bounds how often the same server failure is reported; see {@link reportServerError}. */
  private readonly serverErrors: RepeatWindow<ServerErrorOccurrence>

  /**
   * @param options - Resolved core options; drives the `exposeInternals` switch.
   * @param correlation - Provider resolving the current request's correlation id.
   *   Injected with `@Optional()`: `BymaxCoreModule` binds no local default for
   *   this token, so a consumer's own `BYMAX_CORRELATION_PROVIDER` binding
   *   (from their own, globally-visible module) is not shadowed by one; when
   *   nothing is bound, this falls back to a no-op that omits `correlationId`.
   * @param adapterHost - Host of the live HTTP adapter, resolved lazily per catch.
   * @param traceContext - Reader for the active trace; a no-op when unbound.
   * @param unexpectedErrorSink - Receives every unexpected error; unbound by default.
   */
  constructor(
    @Inject(BYMAX_CORE_OPTIONS) private readonly options: ResolvedCoreOptions,
    @Optional() @Inject(BYMAX_CORRELATION_PROVIDER) correlation: ICorrelationIdProvider | undefined,
    @Inject(HttpAdapterHost) private readonly adapterHost: HttpAdapterHost,
    @Optional() @Inject(BYMAX_TRACE_CONTEXT) traceContext?: ITraceContextProvider,
    @Optional()
    @Inject(BYMAX_UNEXPECTED_ERROR_SINK)
    private readonly unexpectedErrorSink?: IUnexpectedErrorSink
  ) {
    this.correlation = correlation ?? new NoopCorrelationIdProvider()
    this.traceContext = traceContext ?? new NoopTraceContextProvider()
    this.serverErrors = new RepeatWindow(
      options.envelope.serverErrorWindowMs,
      (latest, repeated) => {
        this.notify(latest.exception, latest.context, latest.route, repeated)
      }
    )
  }

  /** Report the summaries still due. */
  onModuleDestroy(): void {
    this.serverErrors.flush()
  }

  /**
   * Format the exception into the stable envelope and reply with it.
   *
   * Non-HTTP execution contexts (GraphQL, RPC) are out of scope and are
   * rethrown untouched so their own error handling applies.
   *
   * @param exception - The error that escaped the handler.
   * @param host - The arguments host for the current execution context.
   */
  /**
   * Resolve one optional annotation for the envelope, treating any failure as
   * "absent".
   *
   * Both annotations this filter attaches — the correlation id and the trace id
   * — come from providers it does not own: one is supplied by the consumer, the
   * other reads a third-party API. Their contracts say they do not throw, but
   * this filter is the last thing standing between an error and the client, and
   * a guarantee that depends on someone else's good behavior is not one. A
   * failed lookup costs an optional field; an unguarded one would cost the whole
   * response.
   *
   * The failure is deliberately silent, and the same reasoning applies as for
   * the {@link BymaxExceptionFilter.onUnexpectedError} seam a few lines below:
   * this runs while an error is already being formatted, so reporting a
   * telemetry failure here would replace the failure the caller actually needs
   * to see.
   *
   * @param read - The lookup to attempt.
   * @returns The resolved value, or `undefined` when absent or on failure.
   */
  private readAnnotation(read: () => string | undefined): string | undefined {
    try {
      return read()
    } catch {
      return undefined
    }
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== 'http') {
      throw exception
    }
    const { httpAdapter } = this.adapterHost
    const ctx = host.switchToHttp()
    const request = ctx.getRequest<unknown>()
    const response = ctx.getResponse<unknown>()
    const correlationId = this.readAnnotation(() => this.correlation.getCorrelationId())
    const traceId = this.readAnnotation(() => this.traceContext.getTraceContext()?.traceId)
    const context: FilterErrorContext = {
      method: String(httpAdapter.getRequestMethod(request)),
      path: pathOf(httpAdapter.getRequestUrl(request)),
      ...(correlationId !== undefined ? { correlationId } : {}),
      ...(traceId !== undefined ? { traceId } : {})
    }
    const envelope = this.buildEnvelope(exception, context, request)
    // A response that was answered before this ran (a deadline, a handler that wrote) is not replied to
    // again: a second write raises `ERR_HTTP_HEADERS_SENT` and could append a second body.
    if (isAnswered(response)) return
    httpAdapter.reply(response, envelope, envelope.statusCode)
  }

  /**
   * Select the mapping rule for the exception and build its envelope. An
   * unknown error is handed to the observability seam once its envelope is
   * built, so an integration can record the original error with the context.
   *
   * @param exception - The error that escaped the handler.
   * @param context - The neutral request context.
   * @param request - The framework request, read only for the sink's route template.
   * @returns The formatted envelope.
   */
  private buildEnvelope(
    exception: unknown,
    context: FilterErrorContext,
    request: unknown
  ): ErrorEnvelope {
    if (exception instanceof HttpException) {
      const mapped = this.mapHttpException(exception, context, request)
      this.reportServerError(exception, mapped, context, request)
      return mapped
    }
    const exposed = resolveExposedClientError(exception)
    if (exposed !== undefined) {
      // A client error the framework's body pipeline raised before any handler ran — it carries
      // its own 4xx status and a message it marked safe. It is not routed through
      // `onUnexpectedError`, because it is not unexpected: nothing in the application failed.
      return this.toEnvelope(
        exposed.status,
        codeForStatus(exposed.status),
        exposed.message,
        context
      )
    }
    // Built first: the hooks below receive the original, mutable value, and
    // with `exposeInternals` on the envelope reads its message and stack — so a
    // hook that redacts or enriches the error in place must find the response
    // already formed.
    const envelope = this.mapUnknown(exception, context)
    this.notify(exception, context, readRequestInfo(request as RequestShape).route)
    return envelope
  }

  /** Report a 5xx `HttpException` once per status and code in each window; see `RepeatWindow`. */
  private reportServerError(
    exception: HttpException,
    mapped: ErrorEnvelope,
    context: FilterErrorContext,
    request: unknown
  ): void {
    if (mapped.statusCode < CLIENT_ERROR_MAX) {
      return
    }
    const route = readRequestInfo(request as RequestShape).route
    const admitted = this.serverErrors.admit(`${mapped.statusCode} ${mapped.code}`, {
      exception,
      context,
      route
    })
    if (admitted) {
      this.notify(exception, context, route)
    }
  }

  /** Hand an error to the hook, then the sink; neither can change the response. */
  private notify(
    error: unknown,
    context: FilterErrorContext,
    route: string,
    repeated?: number
  ): void {
    try {
      this.onUnexpectedError(error, context, repeated)
    } catch {
      // The observability hook must never break error formatting; a throwing
      // override is swallowed so the envelope is still delivered.
    }
    this.reportUnexpected(error, context, route, repeated)
  }

  /**
   * Hand an unexpected error to the bound sink, if any. Whatever the sink does
   * — throw, or return a promise that rejects — is absorbed: the response must
   * not depend on it. See `IUnexpectedErrorSink` for the contract.
   *
   * @param error - The original thrown value.
   * @param context - The neutral request context.
   * @param route - The route template, or `UNMATCHED_ROUTE`.
   * @param repeated - On a summary, how many occurrences were withheld.
   */
  private reportUnexpected(
    error: unknown,
    context: FilterErrorContext,
    route: string,
    repeated?: number
  ): void {
    const sink = this.unexpectedErrorSink
    if (sink === undefined) {
      return
    }
    try {
      const report: UnexpectedErrorReport = {
        error,
        method: context.method,
        route,
        ...(context.correlationId !== undefined ? { correlationId: context.correlationId } : {}),
        ...(context.traceId !== undefined ? { traceId: context.traceId } : {}),
        ...(repeated !== undefined ? { repeated } : {})
      }
      containRejection(sink.record(report), () => undefined)
    } catch {
      // Same rule as the seam above: a failing sink costs its own record, never the response.
    }
  }

  /**
   * Map an `HttpException` to the envelope. A domain error passes its own code,
   * message and details through (a 5xx's details are withheld by default in
   * `toEnvelope`), whether it wrote them flat on the response or nested under
   * `error`; the validation shape becomes `BYMAX_VALIDATION_FAILED` with
   * structured details; everything else derives its code from the status.
   *
   * @param exception - The HTTP exception to format.
   * @param context - The neutral request context.
   * @returns The formatted envelope.
   */
  private mapHttpException(
    exception: HttpException,
    context: FilterErrorContext,
    request: unknown
  ): ErrorEnvelope {
    const status = exception.getStatus()
    const response = exception.getResponse()
    const carrier = resolveErrorCarrier(response)
    if (carrier !== undefined) {
      return this.toEnvelope(
        status,
        extractExplicitCode(carrier),
        extractHttpMessage(response, exception, carrier),
        context,
        extractExplicitDetails(carrier)
      )
    }
    if (isValidationResponse(response)) {
      return this.toEnvelope(
        status,
        BYMAX_VALIDATION_FAILED,
        VALIDATION_FAILED_MESSAGE,
        context,
        toValidationDetails(response.message)
      )
    }
    const refusal = preRoutingMessage(exception, status, request)
    if (refusal !== undefined) {
      return this.toEnvelope(status, codeForStatus(status), refusal, context)
    }
    const message = extractHttpMessage(response, exception)
    const rawUrl = String(this.adapterHost.httpAdapter.getRequestUrl(request))
    return this.toEnvelope(
      status,
      codeForStatus(status),
      message === `Cannot ${context.method} ${rawUrl}`
        ? `Cannot ${context.method} ${context.path}`
        : message,
      context
    )
  }

  /**
   * Collapse an unknown error to the fixed, production-safe 500. The original
   * error is never serialized unless `exposeInternals` is on, in which case its
   * message and stack are attached to `details` (development only).
   *
   * @param exception - The original thrown value.
   * @param context - The neutral request context.
   * @returns The generic internal-error envelope.
   */
  private mapUnknown(exception: unknown, context: FilterErrorContext): ErrorEnvelope {
    const details = this.options.envelope.exposeInternals
      ? buildInternalDetails(exception)
      : undefined
    return this.toEnvelope(
      INTERNAL_ERROR_STATUS,
      BYMAX_INTERNAL_ERROR,
      INTERNAL_ERROR_MESSAGE,
      context,
      details
    )
  }

  /**
   * Assemble the envelope through the pure builder, threading the shared clock
   * and omitting absent optional details. A server-error status carries none
   * unless `exposeInternals` is on, whichever mapping rule produced them.
   *
   * @param statusCode - HTTP status for the envelope.
   * @param code - Stable machine-readable code.
   * @param message - Human-readable, end-user-safe message.
   * @param context - The neutral request context.
   * @param details - Optional structured context; omitted when absent.
   * @returns The formatted envelope.
   */
  private toEnvelope(
    statusCode: number,
    code: string,
    message: string,
    context: FilterErrorContext,
    details?: ErrorDetails
  ): ErrorEnvelope {
    const withheld = statusCode >= CLIENT_ERROR_MAX && !this.options.envelope.exposeInternals
    return assembleEnvelope({
      statusCode,
      code,
      message,
      path: context.path,
      now: this.now,
      ...(details !== undefined && !withheld ? { details } : {}),
      correlationId: context.correlationId,
      // Gated separately from the context above: the trace id reaches the
      // observability seam either way, and the response body only when the
      // operator opted into publishing it.
      traceId: this.options.telemetry.exposeTraceId ? context.traceId : undefined
    })
  }

  /**
   * Observability seam invoked for every unexpected (non-`HttpException`) error
   * collapsed to the generic 500, and for a 5xx `HttpException` (see `UnexpectedErrorReport`).
   * The base implementation is a no-op:
   * this library owns no logger. An integration (for example
   * `@bymax-one/nest-logger`) subclasses the filter and overrides this to record
   * the original error with the current request context and correlation id.
   * Overrides must never throw and must never write to the response.
   *
   * @param error - The original thrown value.
   * @param context - The neutral request context.
   * @param repeated - On a summary, how many occurrences were withheld.
   */
  protected onUnexpectedError(error: unknown, context: FilterErrorContext, repeated?: number): void
  protected onUnexpectedError(): void {
    // Intentionally empty: the base filter emits no logs. Subclasses override
    // this to forward the original error to a correlation-aware logging pipeline.
  }
}
