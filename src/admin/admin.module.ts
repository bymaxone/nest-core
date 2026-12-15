/**
 * @fileoverview The administration module. It adds no controller and no guard: the application
 * mounts its own route behind its own authorization. It reads the options and the contributions of
 * `BymaxCoreModule`, which has to be registered globally, as it is by default.
 * @layer Module
 */
import { Module } from '@nestjs/common'
import type { DynamicModule, InjectionToken, OptionalFactoryDependency } from '@nestjs/common'
import { DiscoveryModule } from '@nestjs/core'

import { resolveCoreAdminOptions } from './admin.options'
import type { BymaxCoreAdminModuleOptions } from './admin.options'
import { BYMAX_CORE_ADMIN_OPTIONS } from './admin.tokens'
import { HealthAdminService } from './health-admin.service'
import { RateLimitAdminService } from './rate-limit-admin.service'
import { RouteCatalogueService } from './route-catalogue.service'
import { RouteCatalogueStore } from './route-catalogue.store'
import { RuntimeDescriptionService } from './runtime-description.service'

/** Async wiring for {@link BymaxCoreAdminModule.forRootAsync}. */
export interface BymaxCoreAdminModuleAsyncOptions {
  /** Modules exporting whatever the factory injects. */
  readonly imports?: DynamicModule['imports']
  /** Providers injected into the factory. */
  readonly inject?: (InjectionToken | OptionalFactoryDependency)[]
  /** Builds the options. */
  readonly useFactory: (
    ...args: never[]
  ) => BymaxCoreAdminModuleOptions | Promise<BymaxCoreAdminModuleOptions>
  /** Register globally; decided synchronously. Default `false`. */
  readonly isGlobal?: boolean
}

/** What both registrations provide besides the options. */
const SERVICES = [
  RuntimeDescriptionService,
  RouteCatalogueStore,
  RouteCatalogueService,
  HealthAdminService,
  RateLimitAdminService
]

/** What both registrations export. */
const EXPORTS = [
  BYMAX_CORE_ADMIN_OPTIONS,
  RuntimeDescriptionService,
  RouteCatalogueService,
  HealthAdminService,
  RateLimitAdminService
]

/**
 * The administration services. It imports `DiscoveryModule` itself: the route catalogue reads
 * the OpenAPI contributors through `DiscoveryService`, and `BymaxCoreModule.forRoot` imports the
 * module only for a feature of its own that scans, which in production may be none.
 */
@Module({})
export class BymaxCoreAdminModule {
  /**
   * Register with static options, validated now.
   *
   * @throws Error When an option is malformed.
   */
  static forRoot(options: BymaxCoreAdminModuleOptions): DynamicModule {
    const resolved = resolveCoreAdminOptions(options)
    return {
      module: BymaxCoreAdminModule,
      global: resolved.isGlobal,
      imports: [DiscoveryModule],
      providers: [{ provide: BYMAX_CORE_ADMIN_OPTIONS, useValue: resolved }, ...SERVICES],
      exports: [...EXPORTS]
    }
  }

  /** Register with options built asynchronously; the same validation runs inside the factory. */
  static forRootAsync(options: BymaxCoreAdminModuleAsyncOptions): DynamicModule {
    return {
      module: BymaxCoreAdminModule,
      global: options.isGlobal ?? false,
      imports: [DiscoveryModule, ...(options.imports ?? [])],
      providers: [
        {
          provide: BYMAX_CORE_ADMIN_OPTIONS,
          inject: options.inject ?? [],
          useFactory: async (...args: never[]) =>
            resolveCoreAdminOptions(await options.useFactory(...args))
        },
        ...SERVICES
      ],
      exports: [...EXPORTS]
    }
  }
}
