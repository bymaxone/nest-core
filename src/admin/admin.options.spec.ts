/**
 * Unit tests for the administration module options.
 *
 * Layer: unit.
 * Goal: prove valid options resolve frozen with their defaults, and that each malformed option is
 * refused with a message that starts `[BymaxCoreAdminModule]`, names the option and holds no value.
 * Mocks: none.
 */
import { resolveCoreAdminOptions } from './admin.options'

const SERVICE = { name: 'billing', version: '3.1.0' }

describe('resolveCoreAdminOptions', () => {
  it('mints an instance id and is not global by default', () => {
    const resolved = resolveCoreAdminOptions({ runtime: { service: SERVICE } })

    expect(resolved.runtime.service).toStrictEqual(SERVICE)
    expect(resolved.runtime.instanceId).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/)
    expect(resolved.isGlobal).toBe(false)
    expect(Object.isFrozen(resolved)).toBe(true)
    expect(Object.isFrozen(resolved.runtime)).toBe(true)
    expect(Object.isFrozen(resolved.runtime.service)).toBe(true)
  })

  it('keeps what is given', () => {
    const resolved = resolveCoreAdminOptions({
      runtime: { service: SERVICE, instanceId: 'a'.repeat(100) },
      isGlobal: true
    })

    expect(resolved.runtime.instanceId).toBe('a'.repeat(100))
    expect(resolved.isGlobal).toBe(true)
  })

  it.each([
    ['options', undefined],
    ['runtime', {}],
    ['runtime.service', { runtime: {} }],
    ['runtime.service.name', { runtime: { service: { version: '1' } } }],
    ['runtime.service.name', { runtime: { service: { name: '', version: '1' } } }],
    ['runtime.service.name', { runtime: { service: { name: 'a'.repeat(101), version: '1' } } }],
    ['runtime.service.version', { runtime: { service: { name: 'a', version: 'v\u001b[2J' } } }],
    ['runtime.instanceId', { runtime: { service: SERVICE, instanceId: 'a\nb' } }],
    ['runtime.instanceId', { runtime: { service: SERVICE, instanceId: 7 } }],
    ['isGlobal', { runtime: { service: SERVICE }, isGlobal: 'yes' }]
  ])('refuses %s', (name, given) => {
    expect(() => resolveCoreAdminOptions(given)).toThrow(
      new RegExp(`^\\[BymaxCoreAdminModule\\] .*${name.replaceAll('.', '\\.')}`)
    )
  })

  it('refuses an option it does not document', () => {
    expect(() => resolveCoreAdminOptions({ runtime: { service: SERVICE }, extra: 1 })).toThrow(
      /^\[BymaxCoreAdminModule\] /
    )
  })

  it('says what a block and a name have to be', () => {
    expect(() => resolveCoreAdminOptions({})).toThrow(
      '[BymaxCoreAdminModule] runtime must be an object, received undefined'
    )
    expect(() =>
      resolveCoreAdminOptions({ runtime: { service: { name: 7, version: '1' } } })
    ).toThrow(
      '[BymaxCoreAdminModule] runtime.service.name must be 100 or fewer printable characters, ' +
        'and not empty, received 7'
    )
  })

  it('refuses to resolve while Object.prototype has been changed', () => {
    Object.defineProperty(Object.prototype, 'polyfill', { value: 1, configurable: true })
    try {
      expect(() => resolveCoreAdminOptions({ runtime: { service: SERVICE } })).toThrow(
        /^\[BymaxCoreAdminModule\] .*Object\.prototype/
      )
    } finally {
      delete (Object.prototype as Record<string, unknown>)['polyfill']
    }
  })

  it('never writes the refused value', () => {
    const value = `secret-token\u0000`

    expect(() =>
      resolveCoreAdminOptions({ runtime: { service: { name: value, version: '1' } } })
    ).toThrow(expect.objectContaining({ message: expect.not.stringContaining('secret') }))
  })
})

describe('resolveCoreAdminOptions, routeCatalogue', () => {
  const given = (routeCatalogue: unknown): unknown => ({
    runtime: { service: SERVICE },
    routeCatalogue
  })

  it('is disabled and bounded at 2000 routes by default, frozen', () => {
    const { routeCatalogue } = resolveCoreAdminOptions(given(undefined))

    expect(routeCatalogue).toStrictEqual({ enabled: false, maxRoutes: 2000 })
    expect(Object.isFrozen(routeCatalogue)).toBe(true)
  })

  it.each([1, 10_000])('keeps maxRoutes %d and enabled', (maxRoutes) => {
    expect(
      resolveCoreAdminOptions(given({ enabled: true, maxRoutes })).routeCatalogue
    ).toStrictEqual({ enabled: true, maxRoutes })
  })

  it.each([0, 10_001, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '5'])(
    'refuses maxRoutes %p instead of clamping it',
    (maxRoutes) => {
      expect(() => resolveCoreAdminOptions(given({ maxRoutes }))).toThrow(
        /^\[BymaxCoreAdminModule\] routeCatalogue\.maxRoutes must be an integer from 1 to 10000/
      )
    }
  )

  it.each([
    ['routeCatalogue.enabled', { enabled: 'yes' }],
    ['routeCatalogue', 'on'],
    ['routeCatalogue', { extra: true }]
  ])('refuses %s', (name, block) => {
    expect(() => resolveCoreAdminOptions(given(block))).toThrow(
      new RegExp(`^\\[BymaxCoreAdminModule\\] .*${name.replaceAll('.', '\\.')}`)
    )
  })
})
