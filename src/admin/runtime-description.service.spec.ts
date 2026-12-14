/**
 * Unit tests for the runtime description.
 *
 * Layer: unit.
 * Goal: prove the description holds the application, the process, this package, the libraries sorted
 * by package and the core's switches, and nothing else.
 * Mocks: the collected contributions are plain objects.
 */
import type { BymaxCoreModuleOptions } from '../core.options'
import { normalizeCoreOptions } from '../core.options'
import { OpenApiServedState } from '../openapi/openapi.served-state'
import { RouteCatalogueState } from '../openapi/route-catalogue.state'
import { CORE_VERSION } from '../version'
import { resolveCoreAdminOptions } from './admin.options'
import { RateLimitState } from '../capabilities/rate-limit.state'
import { RuntimeDescriptionService } from './runtime-description.service'
import type { RuntimeLibrary } from './runtime-description.service'

/** A service over `options` and `libraries`. */
function service(
  options: BymaxCoreModuleOptions = {},
  libraries: RuntimeLibrary[] = [],
  openapi = new OpenApiServedState(),
  catalogue = new RouteCatalogueState(),
  rateLimit = new RateLimitState()
): RuntimeDescriptionService {
  return new RuntimeDescriptionService(
    resolveCoreAdminOptions({
      runtime: { service: { name: 'billing', version: '3.1.0' }, instanceId: 'one' }
    }),
    normalizeCoreOptions(options),
    { contributions: () => libraries },
    openapi,
    catalogue,
    rateLimit
  )
}

describe('RuntimeDescriptionService', () => {
  const previous = process.env['NODE_ENV']

  afterEach(() => {
    if (previous === undefined) delete process.env['NODE_ENV']
    else process.env['NODE_ENV'] = previous
  })

  it('describes the application, the process and this package', () => {
    const description = service().describeRuntime()

    expect(Object.keys(description).sort()).toEqual(
      ['core', 'environment', 'features', 'libraries', 'node', 'process', 'service'].sort()
    )
    expect(description.service).toStrictEqual({ name: 'billing', version: '3.1.0' })
    expect(description.node).toStrictEqual({ version: process.version })
    expect(description.process.pid).toBe(process.pid)
    expect(description.process.instanceId).toBe('one')
    expect(new Date(description.process.startedAt).toISOString()).toBe(
      description.process.startedAt
    )
    expect(Number.isInteger(description.process.uptimeSeconds)).toBe(true)
    expect(description.core.package).toBe('@bymax-one/nest-core')
    expect(description.core.version).toBe(CORE_VERSION)
    expect(description.core.capabilities).toHaveLength(5)
    expect(Object.isFrozen(description)).toBe(true)
  })

  it('dates the start of the process, not of the service', () => {
    const before = Date.now() - process.uptime() * 1000
    const startedAt = Date.parse(service().describeRuntime().process.startedAt)

    expect(Math.abs(startedAt - before)).toBeLessThan(1000)
  })

  it('reports whole seconds of uptime, read on each call', () => {
    const subject = service()
    const uptime = jest.spyOn(process, 'uptime').mockReturnValue(12.9)

    expect(subject.describeRuntime().process.uptimeSeconds).toBe(12)
    uptime.mockReturnValue(20.1)
    expect(subject.describeRuntime().process.uptimeSeconds).toBe(20)
    uptime.mockRestore()
  })

  it('sorts the libraries by package and drops what a contribution does not publish', () => {
    const capabilities = [{ name: 'app.one', isEnabled: true, isPublic: false }]
    const rows = [
      { label: 'Z', package: 'zeta', version: '1.0.0', capabilities },
      { label: 'A', package: 'alpha', version: '2.0.0', capabilities }
    ]

    expect(service({}, rows).describeRuntime().libraries).toStrictEqual([
      { package: 'alpha', version: '2.0.0', capabilities },
      { package: 'zeta', version: '1.0.0', capabilities }
    ])
  })

  it.each([
    ['production', undefined, 'production', true],
    ['test', undefined, 'test', false],
    ['', 'development', 'development', false],
    ['', undefined, '', true]
  ])('names the environment from NODE_ENV "%s" and "%s"', (env, declared, name, isProduction) => {
    process.env['NODE_ENV'] = env
    const options = declared === undefined ? {} : { environment: declared }

    expect(service(options).describeRuntime().environment).toStrictEqual({ name, isProduction })
  })

  it('reports every switch off', () => {
    const off = { enabled: false }
    const features = service({ envelope: off, timing: off, health: off }).describeRuntime().features

    expect(Object.values(features)).toEqual(Array.from({ length: 9 }, () => false))
  })

  it.each([
    ['isEnvelopeEnabled', { envelope: { enabled: true } }],
    ['isTimingEnabled', { timing: { enabled: true } }],
    ['isHealthEnabled', { health: { enabled: true } }],
    ['isMetricsEnabled', { metrics: { enabled: true } }],
    ['isTelemetryEnabled', { telemetry: { enabled: true } }],
    ['isHandlerTimeoutEnabled', { handlerTimeout: { enabled: true } }],
    ['isBodyDepthEnabled', { bodyDepth: { enabled: true } }],
    ['isCapabilitiesEnabled', { capabilities: { enabled: true } }]
  ])('turns on %s alone', (feature, options) => {
    const off = { enabled: false }
    const features = service({
      envelope: off,
      timing: off,
      health: off,
      ...options
    }).describeRuntime().features

    expect(Object.entries(features).filter(([, on]) => on)).toEqual([[feature, true]])
  })

  it('reports the document as served only once mounted, enabled and outside production', () => {
    process.env['NODE_ENV'] = 'test'
    const state = new OpenApiServedState()
    const served = (enabled: boolean): boolean =>
      service({ openapi: { enabled } }, [], state).describeRuntime().features.isOpenApiServed

    expect(served(true)).toBe(false)
    state.markServed()
    expect(served(true)).toBe(true)
    expect(served(false)).toBe(false)
  })

  it('reports a mounted document as off once the runtime is production', () => {
    process.env['NODE_ENV'] = 'test'
    const state = new OpenApiServedState()
    state.markServed()
    const subject = service({ openapi: { enabled: true } }, [], state)

    process.env['NODE_ENV'] = 'production'

    expect(subject.describeRuntime().features.isOpenApiServed).toBe(false)
  })
})
