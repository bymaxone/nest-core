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
import type {
  RouteAuth,
  RouteAuthScheme,
  RouteEntry,
  RouteProjection
} from './route-catalogue.types'

const MAX_SUMMARY_LENGTH = 200
const MAX_PATH_LENGTH = 2048
const MAX_OPERATION_ID_LENGTH = 200
const MAX_TAG_LENGTH = 100
const MAX_TAGS = 50
const MAX_SCHEME_NAME_LENGTH = 100
const MAX_SCHEME_NAMES = 20
const MAX_HTTP_SCHEME_LENGTH = 50
const MAX_ERROR_CODE_LENGTH = 100
const MAX_ERROR_CODES = 100
const ERROR_STATUS = /^(?:[45]\d\d|[45]XX)$/
const UNPRINTED = /[\p{C}\p{Zl}\p{Zp}]/gu
const SCHEME_TYPES: readonly unknown[] = ['apiKey', 'http', 'oauth2', 'openIdConnect', 'mutualTLS']
const LOCATIONS: readonly unknown[] = ['header', 'query', 'cookie']

/** Whether a string from the document may be shown: printable and no longer than `max`. */
function isShowable(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && PRINTABLE.test(value)
}

/** The strings of a list that may be shown, each no longer than `max`. */
function showable(value: unknown, max: number): string[] {
  return Array.isArray(value) ? value.filter((item) => isShowable(item, max)) : []
}

/** Each string once, in code unit order, so the catalogue does not depend on the locale. */
export function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort()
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
    ...(type === 'http' && isShowable(scheme, MAX_HTTP_SCHEME_LENGTH) && { scheme })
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
  const shown = [...new Set(names.flat())]
    .filter((name) => isShowable(name, MAX_SCHEME_NAME_LENGTH))
    .slice(0, MAX_SCHEME_NAMES)
  if (shown.length === 0) return Object.freeze({ kind: 'unspecified' })
  const schemes = shown.map((name) => schemeOf(name, declared))
  return Object.freeze({ kind: 'required', schemes: Object.freeze(schemes) })
}

/** The codes the error responses document, bounded: they come from other libraries. */
function errorCodesOf(responses: unknown): readonly string[] {
  const codes = Object.entries(asRecord(responses))
    .filter(([status]) => ERROR_STATUS.test(status))
    .flatMap(([, response]) =>
      showable(own(asRecord(response), 'x-bymax-error-codes'), MAX_ERROR_CODE_LENGTH)
    )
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
  const stated = own(operation, 'security')
  const tags = showable(own(operation, 'tags'), MAX_TAG_LENGTH)
  return Object.freeze({
    method: method.toUpperCase() as OpenApiHttpMethod,
    path,
    operationId: isShowable(operationId, MAX_OPERATION_ID_LENGTH) ? operationId : '',
    summary: summaryOf(own(operation, 'summary')),
    tags: Object.freeze(tags.slice(0, MAX_TAGS)),
    isDeprecated: own(operation, 'deprecated') === true,
    // Only an absent key takes the default: a `null` must not read as a public default.
    auth: authOf(stated === undefined ? documentSecurity : stated, declared),
    errorCodes: errorCodesOf(own(operation, 'responses'))
  })
}

/**
 * Every operation of the document, sorted by path then method.
 *
 * @param document - The merged OpenAPI document.
 * @returns Frozen entries, and whether every operation has one. {@link RouteProjection} states what
 *   is left out.
 */
export function projectRoutes(document: OpenApiDocumentLike): RouteProjection {
  const security = own(document, 'security')
  const declared = asRecord(own(asRecord(own(document, 'components')), 'securitySchemes'))
  const paths = asRecord(own(document, 'paths'))
  const all = Object.keys(paths)
  // The default order is code unit order, for paths and then for the methods of each.
  const listed = all.filter((path) => isShowable(path, MAX_PATH_LENGTH)).sort()
  const routes = listed.flatMap((path) => {
    const item = asRecord(own(paths, path))
    const methods = operationsOf(item)
      .map(([method]) => method)
      .sort()
    return methods.map((method) =>
      entryOf(path, method, asRecord(own(item, method)), security, declared)
    )
  })
  return { routes, isWhole: listed.length === all.length }
}
