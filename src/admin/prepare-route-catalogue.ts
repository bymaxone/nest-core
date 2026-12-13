/**
 * @fileoverview `prepareBymaxRouteCatalogue`: builds the OpenAPI document in memory, keeps the route
 * entries and discards the document. It mounts no route, in any environment.
 * @layer Bootstrap
 */
import type { INestApplication } from '@nestjs/common'

import { BYMAX_ROUTE_CATALOGUE_STATE } from '../core.tokens'
import { assertObjectPrototypeClean } from '../object-prototype'
import { boundInstances, buildOpenApiDocument, resolveCoreOptions } from '../openapi/openapi.build'
import { loadSwagger } from '../openapi/openapi.loader'
import type { SwaggerModuleSurface } from '../openapi/openapi.loader'
import type { RouteCatalogueState } from '../openapi/route-catalogue.state'
import { isMissingModuleError } from '../optional-peer'
import { projectRoutes } from './route-catalogue.projection'
import { RouteCatalogueStore } from './route-catalogue.store'
import type { RouteCataloguePreparation } from './route-catalogue.types'

const MODULE_MISSING_MESSAGE =
  '[BymaxCoreAdminModule] prepareBymaxRouteCatalogue found no BymaxCoreAdminModule in the ' +
  'application. Register BymaxCoreAdminModule (forRoot or forRootAsync) before calling it.'

/** The peer, or `undefined` when it is not installed. */
async function loadInstalledSwagger(): Promise<SwaggerModuleSurface | undefined> {
  try {
    return await loadSwagger()
  } catch (error) {
    if (!isMissingModuleError((error as Error).cause ?? error)) throw error
    return undefined
  }
}

/** Record on every core registration whether a catalogue is held. */
function record(app: INestApplication, prepared: boolean): void {
  for (const state of boundInstances<RouteCatalogueState>(app, BYMAX_ROUTE_CATALOGUE_STATE)) {
    state.record(prepared)
  }
}

/**
 * Build the route catalogue `RouteCatalogueService` answers from. Call it once, after
 * `NestFactory.create` and before `app.listen()`. It works in production, where the document is
 * never served, and is independent of `openapi.enabled`.
 *
 * @param app - The created Nest application.
 * @returns Whether a catalogue is held, and why not.
 * @throws Error When `BymaxCoreAdminModule` or `BymaxCoreModule` is not registered, or when the
 *   document build fails: a contributor, a stale `openapi.operationSecurity` key or a configured
 *   requirement naming an undeclared scheme. No catalogue is held afterwards.
 * @example
 *   const app = await NestFactory.create(AppModule)
 *   await prepareBymaxRouteCatalogue(app)
 *   await app.listen(3000)
 */
export async function prepareBymaxRouteCatalogue(
  app: INestApplication
): Promise<RouteCataloguePreparation> {
  const stores = boundInstances<RouteCatalogueStore>(app, RouteCatalogueStore)
  if (stores.length === 0) {
    throw new Error(MODULE_MISSING_MESSAGE)
  }
  const resolved = resolveCoreOptions(app, 'prepareBymaxRouteCatalogue')
  stores.forEach((store) => {
    store.clear()
  })
  record(app, false)
  const enabled = stores.filter((store) => store.settings.enabled)
  if (enabled.length === 0) {
    return { prepared: false, reason: 'disabled' }
  }

  assertObjectPrototypeClean()
  const swagger = await loadInstalledSwagger()
  if (swagger === undefined) {
    return { prepared: false, reason: 'peer-missing' }
  }
  // Again, after the last `await`, as the mount does.
  assertObjectPrototypeClean()
  const { routes, isWhole } = projectRoutes(buildOpenApiDocument(swagger, app, resolved).document)
  // The build ran host callbacks, which may have planted a name.
  assertObjectPrototypeClean()
  enabled.forEach((store) => {
    store.hold(routes, isWhole)
  })
  record(app, true)
  return { prepared: true, routeCount: Math.max(...enabled.map((s) => s.catalogue.routes.length)) }
}
