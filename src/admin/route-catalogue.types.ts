/**
 * @fileoverview What the route catalogue reports: one entry per operation in this deployment's OpenAPI document,
 * and nothing of its schemas, examples, servers or credential names.
 * @layer Types
 */
import type { OpenApiHttpMethod } from '../core.options'

/** One security scheme an operation accepts. */
export interface RouteAuthScheme {
  /** The scheme's key in the document, e.g. `authCookie`. */
  readonly name: string
  /** Absent when the document does not declare the scheme. */
  readonly type?: 'apiKey' | 'http' | 'oauth2' | 'openIdConnect' | 'mutualTLS'
  /** For `apiKey`: where it travels, never the cookie or header name. Absent when undeclared. */
  readonly in?: 'header' | 'query' | 'cookie'
  /** For `http`: `bearer`, `basic`. Absent when undeclared. */
  readonly scheme?: string
}

/** The credential an operation expects. */
export type RouteAuth =
  /** No credential required, including optional authentication. */
  | { readonly kind: 'public' }
  /** The document states no readable requirement; not the same as public. */
  | { readonly kind: 'unspecified' }
  /** The alternatives, flattened and de-duplicated. */
  | { readonly kind: 'required'; readonly schemes: readonly RouteAuthScheme[] }

/** One operation. */
export interface RouteEntry {
  /** The HTTP method. */
  readonly method: OpenApiHttpMethod
  /** Path template with the global prefix and version, `{param}` style. */
  readonly path: string
  /** The operation id of the document, or `''` when it has none that is printable and bounded. */
  readonly operationId: string
  /** The summary without control characters, at most 200 characters, or `null`. */
  readonly summary: string | null
  /** The operation's tags. */
  readonly tags: readonly string[]
  /** Whether the operation is deprecated. */
  readonly isDeprecated: boolean
  /** The credential it expects. */
  readonly auth: RouteAuth
  /** The `x-bymax-error-codes` of its error responses, sorted. */
  readonly errorCodes: readonly string[]
}

/**
 * The entries of a document. Every string copied is printable and bounded. A path that is not, or
 * is over 2048 characters, leaves its operations out and clears `isWhole`, since an entry cannot be
 * named without it. Any other value that is not is left out of its entry: the operation id is `''`,
 * a tag, a scheme name or an `http` scheme is absent, and at most 50 tags and 20 scheme names are
 * kept. A requirement with no name that can be shown is `unspecified`.
 */
export interface RouteProjection {
  /** Sorted by path, then method. */
  readonly routes: readonly RouteEntry[]
  /** `false` when an operation was left out for its path. */
  readonly isWhole: boolean
}

/** The answer of `listRoutes`. */
export interface RouteCatalogue {
  /** Sorted by path, then method. */
  readonly routes: readonly RouteEntry[]
  /** Every tag of the catalogue, sorted, whatever the query. */
  readonly tags: readonly string[]
  /** `false` when `maxRoutes` cut the catalogue or an operation was left out for its path. */
  readonly isComplete: boolean
}

/** The filters of `listRoutes`. */
export interface RouteCatalogueQuery {
  /** Only operations carrying this tag, at most 100 characters. */
  readonly tag?: string
  /** Only this method. */
  readonly method?: OpenApiHttpMethod
  /** Case-insensitive substring of the path or the summary, at most 100 characters. */
  readonly search?: string
}

/** The answer of `describeConfig`. */
export interface RouteCatalogueConfig {
  /** `routeCatalogue.enabled`. */
  readonly isEnabled: boolean
  /** Whether a catalogue is held. */
  readonly isPrepared: boolean
  /** How many entries are held. */
  readonly routeCount: number
  /** The most entries held. */
  readonly maxRoutes: number
}

/** What `prepareBymaxRouteCatalogue` did. */
export interface RouteCataloguePreparation {
  /** Whether a catalogue is held now. */
  readonly prepared: boolean
  /** Why not, when `prepared` is `false`. */
  readonly reason?: 'disabled' | 'peer-missing'
  /** How many entries are held, when `prepared`. */
  readonly routeCount?: number
}
