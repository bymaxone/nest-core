/**
 * @fileoverview The `@bymax-one/nest-core/admin` subpath: read-only administration services. No
 * controller, no guard, no authentication.
 * @layer public-api
 */
export { BymaxCoreAdminModule } from './admin.module'
export type { BymaxCoreAdminModuleAsyncOptions } from './admin.module'
export type {
  BymaxCoreAdminModuleOptions,
  CoreAdminHealthOptions,
  CoreAdminRouteCatalogueOptions,
  CoreAdminRuntimeOptions
} from './admin.options'
export { BYMAX_CORE_ADMIN_OPTIONS } from './admin.tokens'
export { RuntimeDescriptionService } from './runtime-description.service'
export type {
  RuntimeDescription,
  RuntimeFeatures,
  RuntimeLibrary
} from './runtime-description.service'
export { BYMAX_ADMIN_INVALID_QUERY, BYMAX_READINESS_UNAVAILABLE } from './admin.errors'
export { HealthAdminService } from './health-admin.service'
export type {
  HealthAdminConfig,
  ReadinessCheckDetail,
  ReadinessDetail,
  ReadinessDownCheck,
  ReadinessUpCheck
} from './health-admin.types'
export type { CheckDetail, DetailValue } from '../health/health.observation'
export { prepareBymaxRouteCatalogue } from './prepare-route-catalogue'
export { RouteCatalogueService } from './route-catalogue.service'
export type {
  RouteAuth,
  RouteAuthScheme,
  RouteCatalogue,
  RouteCatalogueConfig,
  RouteCataloguePreparation,
  RouteCatalogueQuery,
  RouteEntry
} from './route-catalogue.types'
