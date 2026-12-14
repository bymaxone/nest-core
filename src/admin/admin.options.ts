/**
 * @fileoverview The options of the administration module, validated once at registration or when
 * the async factory answers. A refusal names the option and never holds its value.
 * @layer Configuration
 */
import { randomUUID } from 'node:crypto'

import { assertObjectPrototypeClean } from '../object-prototype'
import { booleanOption, checkedBlock, isPlainRecord, refusal } from '../option-validation'
import { MAX_TIMER_DELAY_MS, positiveSafeInteger } from '../positive-integer'
import { PRINTABLE } from '../printable'
import { readOptions } from '../read-options'

/** The longest a service name, a service version or an instance id may be. */
const MAX_IDENTITY_LENGTH = 100

/** The route catalogue bounds. */
const DEFAULT_MAX_ROUTES = 2000
const MAX_ROUTES_CEILING = 10_000

/** How long one audit write may take. */
const DEFAULT_AUDIT_TIMEOUT_MS = 2000
const MAX_AUDIT_TIMEOUT_MS = 60_000

/** The most per-check thresholds held. */
const MAX_CHECK_THRESHOLDS = 100

/** What identifies the application and this process of it. */
export interface CoreAdminRuntimeOptions {
  /** The application's own name and version, 1 to 100 printable characters each. */
  readonly service: { readonly name: string; readonly version: string }
  /** 1 to 100 printable characters. Default: a random UUID minted at boot. */
  readonly instanceId?: string
}

/** The route catalogue block. */
export interface CoreAdminRouteCatalogueOptions {
  /** Allow `prepareBymaxRouteCatalogue` to build the catalogue. Default `false`. */
  readonly enabled?: boolean
  /** The most routes held, 1 to 10000. Default 2000. */
  readonly maxRoutes?: number
}

/** The readiness detail block. */
export interface CoreAdminHealthOptions {
  /**
   * A check that answers more slowly than this is `degraded`: a positive integer below
   * `health.indicatorTimeoutMs`. Default 250, which a lower timeout never reaches.
   */
  readonly degradedAboveMs?: number
  /** The same per check name, at most 100 of them. A name no check has is ignored with a warning. */
  readonly degradedAboveMsByCheck?: Readonly<Record<string, number>>
}

/** What a host passes to `BymaxCoreAdminModule.forRoot`. */
export interface BymaxCoreAdminModuleOptions {
  /** What `RuntimeDescriptionService` reports about the application. */
  readonly runtime: CoreAdminRuntimeOptions
  /** What `RouteCatalogueService` reports. */
  readonly routeCatalogue?: CoreAdminRouteCatalogueOptions
  /** What `HealthAdminService` holds a check to. */
  readonly health?: CoreAdminHealthOptions
  /**
   * How long one write to the audit sink may take before it counts as failed, 1 to 60000.
   * Default 2000.
   */
  readonly auditTimeoutMs?: number
  /** Register globally. Default `false`: an administration surface is wired where it is used. */
  readonly isGlobal?: boolean
}

/** The validated options the services read. */
export interface ResolvedCoreAdminOptions {
  /** The runtime block, with the instance id decided. */
  readonly runtime: {
    readonly service: { readonly name: string; readonly version: string }
    readonly instanceId: string
  }
  /** The route catalogue block, defaults applied. */
  readonly routeCatalogue: { readonly enabled: boolean; readonly maxRoutes: number }
  /** The thresholds the host gave; the default is applied where they are read. */
  readonly health: {
    readonly degradedAboveMs: number | undefined
    readonly degradedAboveMsByCheck: Readonly<Record<string, number>>
  }
  /** How long one audit write may take. */
  readonly auditTimeoutMs: number
  /** Whether the module is global. */
  readonly isGlobal: boolean
}

/** The tables the options are read by. */
const SERVICE_KEYS = { name: 0, version: 0 } as const
const RUNTIME_KEYS = { service: SERVICE_KEYS, instanceId: 0 } as const
const CATALOGUE_KEYS = { enabled: 0, maxRoutes: 0 } as const
const HEALTH_KEYS = { degradedAboveMs: 0, degradedAboveMsByCheck: 0 } as const
const ADMIN_KEYS = {
  runtime: RUNTIME_KEYS,
  routeCatalogue: CATALOGUE_KEYS,
  health: HEALTH_KEYS,
  auditTimeoutMs: 0,
  isGlobal: 0
} as const

/** A printable string of 1 to 100 characters, or a refusal naming the option. */
function identity(name: string, value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_IDENTITY_LENGTH || !PRINTABLE.test(value)) {
    throw refusal(
      name,
      `${MAX_IDENTITY_LENGTH} or fewer printable characters, and not empty`,
      value
    )
  }
  return value
}

/** A block of options that has to be there. */
function required<T extends object>(name: string, value: unknown, keys: object): T {
  const block = checkedBlock<T>(name, value, keys as Record<string, unknown>)
  if (block === undefined) throw refusal(name, 'an object', value)
  return block
}

/** The route catalogue block: out of range is refused, never clamped. */
function routeCatalogueOptions(given: unknown): ResolvedCoreAdminOptions['routeCatalogue'] {
  const block = checkedBlock<CoreAdminRouteCatalogueOptions>(
    'routeCatalogue',
    given,
    CATALOGUE_KEYS
  )
  const maxRoutes = block?.maxRoutes ?? DEFAULT_MAX_ROUTES
  if (!Number.isInteger(maxRoutes) || maxRoutes < 1 || maxRoutes > MAX_ROUTES_CEILING) {
    throw refusal(
      'routeCatalogue.maxRoutes',
      `an integer from 1 to ${MAX_ROUTES_CEILING}`,
      maxRoutes
    )
  }
  return Object.freeze({
    enabled: booleanOption('routeCatalogue.enabled', block?.enabled, false),
    maxRoutes
  })
}

/** The per-check thresholds, copied; too many or an unusable one is refused. */
function checkThresholds(given: unknown): Readonly<Record<string, number>> {
  const name = 'health.degradedAboveMsByCheck'
  if (given === undefined || given === null) return Object.freeze({})
  if (!isPlainRecord(given)) throw refusal(name, 'an object', given)
  const entries = Object.entries(given)
  if (entries.length > MAX_CHECK_THRESHOLDS) {
    throw refusal(name, `an object of at most ${MAX_CHECK_THRESHOLDS} checks`, entries.length)
  }
  const checked = entries.map(([check, value]) => [
    check,
    positiveSafeInteger(`${name} entry`, value, MAX_TIMER_DELAY_MS)
  ])
  return Object.freeze(Object.fromEntries(checked) as Record<string, number>)
}

/** The readiness detail block. Whether a threshold is below the timeout is checked at boot. */
function healthOptions(given: unknown): ResolvedCoreAdminOptions['health'] {
  const block = checkedBlock<CoreAdminHealthOptions>('health', given, HEALTH_KEYS)
  const degradedAboveMs = block?.degradedAboveMs
  return Object.freeze({
    degradedAboveMs:
      degradedAboveMs === undefined
        ? undefined
        : positiveSafeInteger('health.degradedAboveMs', degradedAboveMs, MAX_TIMER_DELAY_MS),
    degradedAboveMsByCheck: checkThresholds(block?.degradedAboveMsByCheck)
  })
}

/** How long one audit write may take: out of range is refused, never clamped. */
function auditTimeout(given: unknown): number {
  if (given === undefined) return DEFAULT_AUDIT_TIMEOUT_MS
  return positiveSafeInteger('auditTimeoutMs', given, MAX_AUDIT_TIMEOUT_MS)
}

/**
 * Validate the module options and give each its default.
 *
 * @param given - What the host passed.
 * @returns The frozen resolved options.
 * @throws Error When an option is missing or malformed; the message starts `[BymaxCoreAdminModule]`.
 */
export function resolveCoreAdminOptions(given: unknown): ResolvedCoreAdminOptions {
  try {
    assertObjectPrototypeClean()
    const raw = required<BymaxCoreAdminModuleOptions>(
      'options',
      readOptions(given, ADMIN_KEYS),
      ADMIN_KEYS
    )
    const runtime = required<CoreAdminRuntimeOptions>('runtime', raw.runtime, RUNTIME_KEYS)
    const service = required<CoreAdminRuntimeOptions['service']>(
      'runtime.service',
      runtime.service,
      SERVICE_KEYS
    )
    const instanceId = runtime.instanceId
    return Object.freeze({
      runtime: Object.freeze({
        service: Object.freeze({
          name: identity('runtime.service.name', service.name),
          version: identity('runtime.service.version', service.version)
        }),
        instanceId:
          instanceId === undefined ? randomUUID() : identity('runtime.instanceId', instanceId)
      }),
      routeCatalogue: routeCatalogueOptions(raw.routeCatalogue),
      health: healthOptions(raw.health),
      auditTimeoutMs: auditTimeout(raw.auditTimeoutMs),
      isGlobal: booleanOption('isGlobal', raw.isGlobal, false)
    })
  } catch (error) {
    const refused = error as Error
    refused.message = `[BymaxCoreAdminModule] ${refused.message}`
    throw refused
  }
}
