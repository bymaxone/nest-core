/**
 * @fileoverview The rate limiting module: the resolved options, the guard bound as `APP_GUARD`, and
 * the lookup of the ports the application binds.
 * @layer Module
 */
import { Module } from '@nestjs/common'
import type { DynamicModule, Provider } from '@nestjs/common'
import { APP_GUARD, DiscoveryModule } from '@nestjs/core'

import { BymaxRateLimitGuard } from './rate-limit.guard'
import { resolveRateLimitOptions } from './rate-limit.options'
import { RateLimitReport } from './rate-limit.report'
import { RateLimitRuntime } from './rate-limit.runtime'
import { BYMAX_RATE_LIMIT_OPTIONS, BYMAX_RATE_LIMIT_REPORT } from './rate-limit.tokens'
import type {
  BymaxRateLimitModuleAsyncOptions,
  BymaxRateLimitModuleOptions
} from './rate-limit.types'

/** The registration around the options provider, the same for both forms. */
function register(options: Provider, imports: DynamicModule['imports'] = []): DynamicModule {
  return {
    module: BymaxRateLimitModule,
    imports: [DiscoveryModule, ...imports],
    providers: [
      options,
      RateLimitRuntime,
      BymaxRateLimitGuard,
      RateLimitReport,
      { provide: BYMAX_RATE_LIMIT_REPORT, useExisting: RateLimitReport },
      { provide: APP_GUARD, useExisting: BymaxRateLimitGuard }
    ],
    exports: [BYMAX_RATE_LIMIT_OPTIONS]
  }
}

/** Rate limiting for every HTTP route of the application. */
@Module({})
export class BymaxRateLimitModule {
  /**
   * Register with static options, validated now.
   *
   * @throws Error When an option is malformed.
   */
  static forRoot(options: BymaxRateLimitModuleOptions): DynamicModule {
    const resolved = resolveRateLimitOptions(options)
    return register({ provide: BYMAX_RATE_LIMIT_OPTIONS, useValue: resolved })
  }

  /** Register with options built asynchronously; the same validation runs inside the factory. */
  static forRootAsync(options: BymaxRateLimitModuleAsyncOptions): DynamicModule {
    return register(
      {
        provide: BYMAX_RATE_LIMIT_OPTIONS,
        inject: options.inject ?? [],
        useFactory: async (...args: never[]) =>
          resolveRateLimitOptions(await options.useFactory(...args))
      },
      options.imports
    )
  }
}
