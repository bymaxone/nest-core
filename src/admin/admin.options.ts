/**
 * @fileoverview The options of the administration module, validated once at registration or when
 * the async factory answers. A refusal names the option and never holds its value.
 * @layer Configuration
 */
import { randomUUID } from 'node:crypto'

import { assertObjectPrototypeClean } from '../object-prototype'
import { booleanOption, checkedBlock, refusal } from '../option-validation'
import { PRINTABLE } from '../printable'
import { readOptions } from '../read-options'

/** The longest a service name, a service version or an instance id may be. */
const MAX_IDENTITY_LENGTH = 100

/** The route catalogue bounds. */
const DEFAULT_MAX_ROUTES = 2000
const MAX_ROUTES_CEILING = 10_000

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

/** What a host passes to `BymaxCoreAdminModule.forRoot`. */
export interface BymaxCoreAdminModuleOptions {
  /** What `RuntimeDescriptionService` reports about the application. */
  readonly runtime: CoreAdminRuntimeOptions
  /** What `RouteCatalogueService` reports. */
  readonly routeCatalogue?: CoreAdminRouteCatalogueOptions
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
  /** Whether the module is global. */
  readonly isGlobal: boolean
}

/** The tables the options are read by. */
const SERVICE_KEYS = { name: 0, version: 0 } as const
const RUNTIME_KEYS = { service: SERVICE_KEYS, instanceId: 0 } as const
const CATALOGUE_KEYS = { enabled: 0, maxRoutes: 0 } as const
const ADMIN_KEYS = { runtime: RUNTIME_KEYS, routeCatalogue: CATALOGUE_KEYS, isGlobal: 0 } as const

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
      isGlobal: booleanOption('isGlobal', raw.isGlobal, false)
    })
  } catch (error) {
    const refused = error as Error
    refused.message = `[BymaxCoreAdminModule] ${refused.message}`
    throw refused
  }
}
