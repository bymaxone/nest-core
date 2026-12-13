/**
 * @fileoverview The document reduced to route entries. Only what an entry names is copied, so a
 * schema, an example, a server or a credential's cookie or header name cannot pass through.
 * @layer Utility
 */
import type { OpenApiHttpMethod } from '../core.options'
import type { OpenApiDocumentLike } from '../openapi/openapi.shape'
import { asRecord, operationsOf, own } from '../openapi/openapi.shape'
import { isPlainRecord } from '../option-validation'
import { PRINTABLE } from '../printable'
import type { RouteAuth, RouteAuthScheme, RouteEntry } from './route-catalogue.types'

const MAX_SUMMARY_LENGTH = 200
const MAX_ERROR_CODE_LENGTH = 100
const MAX_ERROR_CODES = 100
const ERROR_STATUS = /^(?:[45]\d\d|[45]XX)$/
const UNPRINTED = /[\p{C}\p{Zl}\p{Zp}]/gu
const SCHEME_TYPES: readonly unknown[] = ['apiKey', 'http', 'oauth2', 'openIdConnect', 'mutualTLS']
const LOCATIONS: readonly unknown[] = ['header', 'query', 'cookie']

/** The strings of a value that should be a list of them. */
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
}

/** Code unit order, so the catalogue does not depend on the locale of the process. */
function ordered(left: string, right: string): number {
  return Number(left > right) - Number(left < right)
}

/** Each string once, in order. */
export function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(ordered)
}

/** The summary as it may be shown, or `null` when nothing is left of it. */
function summaryOf(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const shown = Array.from(value.replace(UNPRINTED, '')).slice(0, MAX_SUMMARY_LENGTH).join('')
  return shown === '' ? null : shown
}

/** One scheme by its key, with what the document declares of it. */
function schemeOf(name: string, declared: Readonly<Record<string, unknown>>): RouteAuthScheme {
  const definition = asRecord(own(declared, name))
  const type = own(definition, 'type')
  const location = own(definition, 'in')
  const scheme = own(definition, 'scheme')
  return Object.freeze({
    name,
    ...(SCHEME_TYPES.includes(type) && { type: type as NonNullable<RouteAuthScheme['type']> }),
    ...(type === 'apiKey' &&
      LOCATIONS.includes(location) && { in: location as NonNullable<RouteAuthScheme['in']> }),
    ...(type === 'http' && typeof scheme === 'string' && { scheme })
  })
}

/** The effective requirement, as the catalogue states it. */
function authOf(security: unknown, declared: Readonly<Record<string, unknown>>): RouteAuth {
  if (!Array.isArray(security)) return Object.freeze({ kind: 'unspecified' })
  // A contributed requirement is not shape-checked: a member that is not a record says nothing.
  const names = security.filter(isPlainRecord).map((requirement) => Object.keys(requirement))
  // An empty list, or any alternative that asks for nothing.
  if (security.length === 0 || names.some((keys) => keys.length === 0)) {
    return Object.freeze({ kind: 'public' })
  }
  if (names.length === 0) return Object.freeze({ kind: 'unspecified' })
  const schemes = [...new Set(names.flat())].map((name) => schemeOf(name, declared))
  return Object.freeze({ kind: 'required', schemes: Object.freeze(schemes) })
}

/** The codes the error responses document, bounded: they come from other libraries. */
function errorCodesOf(responses: unknown): readonly string[] {
  const codes = Object.entries(asRecord(responses))
    .filter(([status]) => ERROR_STATUS.test(status))
    .flatMap(([, response]) => strings(own(asRecord(response), 'x-bymax-error-codes')))
    .filter((code) => code.length <= MAX_ERROR_CODE_LENGTH && PRINTABLE.test(code))
  return Object.freeze(sortedUnique(codes).slice(0, MAX_ERROR_CODES))
}

/** One operation as an entry. */
function entryOf(
  path: string,
  method: string,
  operation: Readonly<Record<string, unknown>>,
  documentSecurity: unknown,
  declared: Readonly<Record<string, unknown>>
): RouteEntry {
  const operationId = own(operation, 'operationId')
  return Object.freeze({
    method: method.toUpperCase() as OpenApiHttpMethod,
    path,
    operationId: typeof operationId === 'string' ? operationId : '',
    summary: summaryOf(own(operation, 'summary')),
    tags: Object.freeze(strings(own(operation, 'tags'))),
    isDeprecated: own(operation, 'deprecated') === true,
    auth: authOf(own(operation, 'security') ?? documentSecurity, declared),
    errorCodes: errorCodesOf(own(operation, 'responses'))
  })
}

/**
 * Every operation of the document, sorted by path then method.
 *
 * @param document - The merged OpenAPI document.
 * @returns Frozen entries.
 */
export function projectRoutes(document: OpenApiDocumentLike): RouteEntry[] {
  const security = own(document, 'security')
  const declared = asRecord(own(asRecord(own(document, 'components')), 'securitySchemes'))
  return Object.entries(asRecord(own(document, 'paths')))
    .flatMap(([path, item]) =>
      operationsOf(item).map(([method, operation]) =>
        entryOf(path, method, asRecord(operation), security, declared)
      )
    )
    .sort((a, b) => ordered(a.path, b.path) || ordered(a.method, b.method))
}
