/**
 * @fileoverview What one registration of the administration module holds of the catalogue. The
 * bootstrap helper writes it and the service reads it; it is not exported.
 * @layer Service
 */
import { Inject, Injectable } from '@nestjs/common'

import type { ResolvedCoreAdminOptions } from './admin.options'
import { BYMAX_CORE_ADMIN_OPTIONS } from './admin.tokens'
import { sortedUnique } from './route-catalogue.projection'
import type { RouteCatalogue, RouteEntry } from './route-catalogue.types'

const EMPTY: RouteCatalogue = Object.freeze({
  routes: Object.freeze([]),
  tags: Object.freeze([]),
  isComplete: true
})

/** The held catalogue. */
@Injectable()
export class RouteCatalogueStore {
  private held: RouteCatalogue | undefined

  /** @param admin - The administration options. */
  constructor(@Inject(BYMAX_CORE_ADMIN_OPTIONS) private readonly admin: ResolvedCoreAdminOptions) {}

  /** The `routeCatalogue` options. */
  get settings(): ResolvedCoreAdminOptions['routeCatalogue'] {
    return this.admin.routeCatalogue
  }

  /** Whether a catalogue is held. */
  get isPrepared(): boolean {
    return this.held !== undefined
  }

  /** The held catalogue, or the empty one. */
  get catalogue(): RouteCatalogue {
    return this.held ?? EMPTY
  }

  /** Forget the catalogue. */
  clear(): void {
    this.held = undefined
  }

  /**
   * Hold the first `maxRoutes` entries.
   *
   * @param entries - Every entry of the document, sorted.
   */
  hold(entries: readonly RouteEntry[]): void {
    const routes = Object.freeze(entries.slice(0, this.settings.maxRoutes))
    this.held = Object.freeze({
      routes,
      tags: Object.freeze(sortedUnique(routes.flatMap(({ tags }) => tags))),
      isComplete: routes.length === entries.length
    })
  }
}
