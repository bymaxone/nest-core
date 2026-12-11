/**
 * @fileoverview The metrics administration module: the catalogue and series services over an
 * already-configured metrics registry. It adds no controller and no guard.
 *
 * Deliberately not global by default: an administration surface is wired where it is used.
 * @layer Module
 */
import { Module } from '@nestjs/common'
import type { DynamicModule, InjectionToken, OptionalFactoryDependency } from '@nestjs/common'

import { resolveMetricsAdminOptions } from './metrics-admin.options'
import type { MetricsAdminOptions } from './metrics-admin.options'
import { BYMAX_METRICS_ADMIN_OPTIONS } from './metrics-admin.tokens'
import { MetricsCatalogueService } from './metrics-catalogue.service'
import { MetricsSeriesService } from './metrics-series.service'

/** Async wiring for {@link MetricsAdminModule.forRootAsync}. */
export interface MetricsAdminModuleAsyncOptions {
  /** Modules exporting whatever the factory injects. */
  readonly imports?: DynamicModule['imports']
  /** Providers injected into the factory. */
  readonly inject?: (InjectionToken | OptionalFactoryDependency)[]
  /** Builds the options. */
  readonly useFactory: (...args: never[]) => MetricsAdminOptions | Promise<MetricsAdminOptions>
  /** Register globally; decided synchronously. Default `false`. */
  readonly isGlobal?: boolean
}

const SERVICES = [MetricsCatalogueService, MetricsSeriesService]

/** Read-only metric catalogue and series queries. */
@Module({})
export class MetricsAdminModule {
  /**
   * Register with static options, validated now.
   *
   * @throws {MetricsAdminConfigError} When an option is malformed.
   */
  static forRoot(options: MetricsAdminOptions = {}): DynamicModule {
    const resolved = resolveMetricsAdminOptions(options)
    return {
      module: MetricsAdminModule,
      global: resolved.isGlobal,
      providers: [{ provide: BYMAX_METRICS_ADMIN_OPTIONS, useValue: resolved }, ...SERVICES],
      exports: [BYMAX_METRICS_ADMIN_OPTIONS, ...SERVICES]
    }
  }

  /** Register with options built asynchronously; the same validation runs inside the factory. */
  static forRootAsync(options: MetricsAdminModuleAsyncOptions): DynamicModule {
    return {
      module: MetricsAdminModule,
      global: options.isGlobal ?? false,
      imports: options.imports ?? [],
      providers: [
        {
          provide: BYMAX_METRICS_ADMIN_OPTIONS,
          inject: options.inject ?? [],
          useFactory: async (...args: never[]) =>
            resolveMetricsAdminOptions(await options.useFactory(...args))
        },
        ...SERVICES
      ],
      exports: [BYMAX_METRICS_ADMIN_OPTIONS, ...SERVICES]
    }
  }
}
