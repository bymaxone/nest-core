/**
 * @fileoverview The `@bymax-one/nest-core/admin` subpath: administration services, reads and
 * audited actions. No controller, no guard, no authentication.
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
export { BYMAX_ADMIN_AUDIT_SINK, BYMAX_CORE_ADMIN_OPTIONS } from './admin.tokens'
export type { AdminActor, AdminAuditEvent, IAdminAuditSink } from './admin-audit'
export { RuntimeDescriptionService } from './runtime-description.service'
export type {
  RuntimeDescription,
  RuntimeFeatures,
  RuntimeLibrary
} from './runtime-description.service'
export {
  BYMAX_ADMIN_AUDIT_FAILED,
  BYMAX_ADMIN_AUDIT_UNAVAILABLE,
  BYMAX_ADMIN_INVALID_ACTOR,
  BYMAX_ADMIN_INVALID_QUERY,
  BYMAX_RATE_LIMIT_ENTRY_NOT_FOUND,
  BYMAX_RATE_LIMIT_NOT_CONFIGURED,
  BYMAX_READINESS_UNAVAILABLE
} from './admin.errors'
export { RateLimitAdminService } from './rate-limit-admin.service'
export type {
  RateLimitBucketDescription,
  RateLimitDescription,
  RateLimitRefusedClient,
  RateLimitTopRefused,
  RateLimitTopRefusedQuery,
  RateLimitUnblockResult
} from '../rate-limit/rate-limit.report.types'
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
