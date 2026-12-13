/**
 * @fileoverview The route catalogue read. It filters what `prepareBymaxRouteCatalogue` built at
 * bootstrap and never builds anything itself. Mount it behind an administrator check.
 * @layer Service
 */
import { Inject, Injectable } from '@nestjs/common'

import { invalidAdminQuery } from './admin.errors'
import { RouteCatalogueStore } from './route-catalogue.store'
import type {
  RouteCatalogue,
  RouteCatalogueConfig,
  RouteCatalogueQuery,
  RouteEntry
} from './route-catalogue.types'

const MAX_TEXT_LENGTH = 100
const METHODS: readonly unknown[] = [
  'GET',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
  'HEAD',
  'OPTIONS',
  'TRACE'
]

/** An optional text filter, or a refusal naming it. */
function textFilter(query: object, name: 'tag' | 'search'): string | undefined {
  const value = Object.hasOwn(query, name) ? (query as RouteCatalogueQuery)[name] : undefined
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length > MAX_TEXT_LENGTH) {
    throw invalidAdminQuery(name, `must be a string of at most ${MAX_TEXT_LENGTH} characters`)
  }
  return value
}

/** The optional method filter, or a refusal. */
function methodFilter(query: object): RouteCatalogueQuery['method'] {
  const value = Object.hasOwn(query, 'method') ? (query as RouteCatalogueQuery).method : undefined
  if (value !== undefined && !METHODS.includes(value)) {
    throw invalidAdminQuery('method', `must be one of ${METHODS.join(', ')}`)
  }
  return value
}

/** The test an entry has to pass, from a validated query. */
function matcher(query: unknown): (entry: RouteEntry) => boolean {
  if (typeof query !== 'object' || query === null || Array.isArray(query)) {
    throw invalidAdminQuery('query', 'must be an object')
  }
  const tag = textFilter(query, 'tag')
  const method = methodFilter(query)
  const search = textFilter(query, 'search')?.toLowerCase()
  return (entry) =>
    (tag === undefined || entry.tags.includes(tag)) &&
    (method === undefined || entry.method === method) &&
    (search === undefined ||
      entry.path.toLowerCase().includes(search) ||
      (entry.summary?.toLowerCase().includes(search) ?? false))
}

/** Lists the documented routes of this deployment, to an administrator. */
@Injectable()
export class RouteCatalogueService {
  /** @param store - What the bootstrap helper built. */
  constructor(@Inject(RouteCatalogueStore) private readonly store: RouteCatalogueStore) {}

  /**
   * The catalogue, filtered in memory.
   *
   * @param query - The filters; each one given has to hold.
   * @returns A frozen catalogue, empty until one is prepared.
   * @throws HttpException With `BYMAX_ADMIN_INVALID_QUERY` when a filter is malformed.
   */
  listRoutes(query: RouteCatalogueQuery = {}): RouteCatalogue {
    const matches = matcher(query)
    const { routes, tags, isComplete } = this.store.catalogue
    return Object.freeze({ routes: Object.freeze(routes.filter(matches)), tags, isComplete })
  }

  /** @returns Whether the catalogue is enabled and held, and its size and bound. */
  describeConfig(): RouteCatalogueConfig {
    const { enabled, maxRoutes } = this.store.settings
    return Object.freeze({
      isEnabled: enabled,
      isPrepared: this.store.isPrepared,
      routeCount: this.store.catalogue.routes.length,
      maxRoutes
    })
  }
}
