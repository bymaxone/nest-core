/**
 * @fileoverview The runtime description: which application this process is, what it runs on, which
 * libraries describe themselves and what the core module has switched on. Administrator material:
 * versions and the pid help fingerprint a deployment.
 * @layer Service
 */
import { Inject, Injectable } from '@nestjs/common'

import type { CapabilityEntry } from '../capabilities/capability.contract'
import { coreCapabilities } from '../capabilities/core-capabilities'
import type { RateLimitState } from '../capabilities/rate-limit.state'
import type { ResolvedCoreOptions } from '../core.options'
import {
  BYMAX_CAPABILITY_REGISTRY,
  BYMAX_CORE_OPTIONS,
  BYMAX_OPENAPI_SERVED_STATE,
  BYMAX_ROUTE_CATALOGUE_STATE,
  BYMAX_RATE_LIMIT_STATE
} from '../core.tokens'
import type { OpenApiServedState } from '../openapi/openapi.served-state'
import type { RouteCatalogueState } from '../openapi/route-catalogue.state'
import { isProductionRuntime, runtimeEnvironmentName } from '../runtime.environment'
import { CORE_VERSION } from '../version'
import type { ResolvedCoreAdminOptions } from './admin.options'
import { BYMAX_CORE_ADMIN_OPTIONS } from './admin.tokens'

/** One library, as its contribution described it. */
export interface RuntimeLibrary {
  /** The npm package. */
  readonly package: string
  /** Its version. */
  readonly version: string
  /** What it has, on or off, public or not. */
  readonly capabilities: readonly Required<CapabilityEntry>[]
}

/** What the core module itself has switched on. */
export interface RuntimeFeatures {
  /** The error envelope. */
  readonly isEnvelopeEnabled: boolean
  /** Request timing. */
  readonly isTimingEnabled: boolean
  /** The health routes. */
  readonly isHealthEnabled: boolean
  /** The metrics endpoint and registry. */
  readonly isMetricsEnabled: boolean
  /** The OpenAPI option is on, `applyBymaxOpenApi` mounted the document and this is not production. */
  readonly isOpenApiServed: boolean
  /** Trace correlation. */
  readonly isTelemetryEnabled: boolean
  /** The per-handler timeout. */
  readonly isHandlerTimeoutEnabled: boolean
  /** The request body depth floor. */
  readonly isBodyDepthEnabled: boolean
  /** Capability contributions; while off, `libraries` is empty. */
  readonly isCapabilitiesEnabled: boolean
}

/** What this deployment is made of. */
export interface RuntimeDescription {
  /** The application, as the module options name it. */
  readonly service: { readonly name: string; readonly version: string }
  /**
   * `NODE_ENV`, else the declared `environment`, else empty; and whether the library treats it as
   * production.
   */
  readonly environment: { readonly name: string; readonly isProduction: boolean }
  /** The Node.js the process runs on. */
  readonly node: { readonly version: string }
  /** This process. */
  readonly process: {
    /** The operating system process id. */
    readonly pid: number
    /** `runtime.instanceId`, or a UUID minted at boot. */
    readonly instanceId: string
    /** When the process started, ISO 8601. */
    readonly startedAt: string
    /** Whole seconds since then, read on each call. */
    readonly uptimeSeconds: number
  }
  /** This package, its version and its own capabilities. */
  readonly core: {
    readonly package: '@bymax-one/nest-core'
    readonly version: string
    readonly capabilities: readonly Required<CapabilityEntry>[]
  }
  /** One row per contribution, sorted by package name. */
  readonly libraries: readonly RuntimeLibrary[]
  /** The core module's switches. */
  readonly features: RuntimeFeatures
}

/** What this service reads of the collected contributions. */
interface ContributionSource {
  contributions(): readonly RuntimeLibrary[]
}

/** The switches of the resolved core options. */
function featuresOf(options: ResolvedCoreOptions, isOpenApiServed: boolean): RuntimeFeatures {
  return Object.freeze({
    isEnvelopeEnabled: options.envelope.enabled,
    isTimingEnabled: options.timing.enabled,
    isHealthEnabled: options.health.enabled,
    isMetricsEnabled: options.metrics.enabled,
    isOpenApiServed,
    isTelemetryEnabled: options.telemetry.enabled,
    isHandlerTimeoutEnabled: options.handlerTimeout.enabled,
    isBodyDepthEnabled: options.bodyDepth.enabled,
    isCapabilitiesEnabled: options.capabilities.enabled
  })
}

/** Describes the running deployment to an administrator. */
@Injectable()
export class RuntimeDescriptionService {
  private readonly startedAt = new Date(Date.now() - process.uptime() * 1000).toISOString()

  /**
   * @param admin - The administration options.
   * @param options - Resolved core options.
   * @param registry - What the contributors said.
   * @param openapi - Whether the OpenAPI document was mounted.
   * @param catalogue - Whether the route catalogue was prepared.
   * @param rateLimit - Whether a rate limiter is counting.
   */
  constructor(
    @Inject(BYMAX_CORE_ADMIN_OPTIONS) private readonly admin: ResolvedCoreAdminOptions,
    @Inject(BYMAX_CORE_OPTIONS) private readonly options: ResolvedCoreOptions,
    @Inject(BYMAX_CAPABILITY_REGISTRY) private readonly registry: ContributionSource,
    @Inject(BYMAX_OPENAPI_SERVED_STATE) private readonly openapi: OpenApiServedState,
    @Inject(BYMAX_ROUTE_CATALOGUE_STATE) private readonly catalogue: RouteCatalogueState,
    @Inject(BYMAX_RATE_LIMIT_STATE) private readonly rateLimit: RateLimitState
  ) {}

  /**
   * Describe the deployment. It reads no file and no environment variable other than `NODE_ENV`.
   *
   * @returns A frozen, JSON-serializable description.
   */
  describeRuntime(): RuntimeDescription {
    const name = runtimeEnvironmentName(this.options.environment)
    const isOpenApiServed = this.openapi.isServed(this.options)
    const libraries = [...this.registry.contributions()]
      .sort((left, right) => left.package.localeCompare(right.package))
      .map(({ package: packageName, version, capabilities }) =>
        Object.freeze({ package: packageName, version, capabilities })
      )
    return Object.freeze({
      service: this.admin.runtime.service,
      environment: Object.freeze({ name: name ?? '', isProduction: isProductionRuntime(name) }),
      node: Object.freeze({ version: process.version }),
      process: Object.freeze({
        pid: process.pid,
        instanceId: this.admin.runtime.instanceId,
        startedAt: this.startedAt,
        uptimeSeconds: Math.floor(process.uptime())
      }),
      core: Object.freeze({
        package: '@bymax-one/nest-core' as const,
        version: CORE_VERSION,
        capabilities: coreCapabilities(
          this.options,
          isOpenApiServed,
          this.catalogue.isPrepared(),
          this.rateLimit.isEnabled()
        )
      }),
      libraries: Object.freeze(libraries),
      features: featuresOf(this.options, isOpenApiServed)
    })
  }
}
