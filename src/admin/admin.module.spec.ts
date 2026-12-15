/**
 * Unit tests for the administration module's registrations.
 *
 * Layer: unit.
 * Goal: prove both registrations provide and export the options and the runtime description, with
 * the documented defaults, and that the async factory's answer goes through the same validation.
 * Mocks: none. The module definitions are read as Nest reads them.
 */
import type { FactoryProvider } from '@nestjs/common'
import { DiscoveryModule } from '@nestjs/core'

import { BymaxCoreAdminModule } from './admin.module'
import { BYMAX_CORE_ADMIN_OPTIONS } from './admin.tokens'
import { HealthAdminService } from './health-admin.service'
import { RateLimitAdminService } from './rate-limit-admin.service'
import { RouteCatalogueService } from './route-catalogue.service'
import { RouteCatalogueStore } from './route-catalogue.store'
import { RuntimeDescriptionService } from './runtime-description.service'

const SERVICE = { name: 'billing', version: '3.1.0' }
const OPTIONS = { runtime: { service: SERVICE, instanceId: 'one' } }
const RESOLVED = {
  ...OPTIONS,
  routeCatalogue: { enabled: false, maxRoutes: 2000 },
  health: { degradedAboveMs: undefined, degradedAboveMsByCheck: {} },
  auditTimeoutMs: 2000,
  isGlobal: false
}
const SERVICES = [
  RuntimeDescriptionService,
  RouteCatalogueStore,
  RouteCatalogueService,
  HealthAdminService,
  RateLimitAdminService
]
const EXPORTED = [
  BYMAX_CORE_ADMIN_OPTIONS,
  RuntimeDescriptionService,
  RouteCatalogueService,
  HealthAdminService,
  RateLimitAdminService
]

describe('BymaxCoreAdminModule', () => {
  it('registers the validated options and the service, not global by default', () => {
    expect(BymaxCoreAdminModule.forRoot(OPTIONS)).toStrictEqual({
      module: BymaxCoreAdminModule,
      global: false,
      imports: [DiscoveryModule],
      providers: [{ provide: BYMAX_CORE_ADMIN_OPTIONS, useValue: RESOLVED }, ...SERVICES],
      exports: EXPORTED
    })
  })

  it('registers asynchronously with only discovery imported and nothing injected by default', async () => {
    const definition = BymaxCoreAdminModule.forRootAsync({ useFactory: () => OPTIONS })
    const [provider, ...services] = definition.providers as [FactoryProvider, ...unknown[]]

    expect(definition).toStrictEqual({
      module: BymaxCoreAdminModule,
      global: false,
      imports: [DiscoveryModule],
      providers: [provider, ...SERVICES],
      exports: EXPORTED
    })
    expect(services).toStrictEqual(SERVICES)
    expect(provider.provide).toBe(BYMAX_CORE_ADMIN_OPTIONS)
    expect(provider.inject).toStrictEqual([])
    await expect(provider.useFactory()).resolves.toStrictEqual(RESOLVED)
  })

  it('keeps what the async registration is given and hands the factory what was injected', async () => {
    class Imported {}
    const definition = BymaxCoreAdminModule.forRootAsync({
      imports: [Imported],
      inject: ['NAME'],
      isGlobal: true,
      useFactory: (name: string) => ({ runtime: { service: { name, version: '1' } } })
    })
    const [provider] = definition.providers as [FactoryProvider]

    expect(definition.global).toBe(true)
    expect(definition.imports).toStrictEqual([DiscoveryModule, Imported])
    expect(provider.inject).toStrictEqual(['NAME'])
    await expect(provider.useFactory('injected')).resolves.toMatchObject({
      runtime: { service: { name: 'injected', version: '1' } }
    })
  })

  it('refuses a malformed answer of the async factory', async () => {
    const definition = BymaxCoreAdminModule.forRootAsync({
      useFactory: () => ({ runtime: { service: { name: '', version: '1' } } })
    })
    const [provider] = definition.providers as [FactoryProvider]

    await expect(provider.useFactory()).rejects.toThrow(
      /^\[BymaxCoreAdminModule\] runtime\.service\.name /
    )
  })
})
