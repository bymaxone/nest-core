/**
 * Unit tests for the administration module options.
 *
 * Layer: unit.
 * Goal: prove valid options resolve frozen with their defaults, and that each malformed option is
 * refused with a message that starts `[BymaxCoreAdminModule]`, names the option and holds no value.
 * Mocks: none.
 */
import { resolveCoreAdminOptions } from './admin.options'
import type { BymaxCoreAdminModuleOptions } from './admin.options'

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

describe('resolveCoreAdminOptions, health', () => {
  /** Options carrying the given health block. */
  function given(health: unknown): BymaxCoreAdminModuleOptions {
    return { runtime: { service: SERVICE }, health } as BymaxCoreAdminModuleOptions
  }

  it.each([undefined, null, {}, { degradedAboveMsByCheck: null }])(
    'gives no threshold for %j',
    (block) => {
      const { health } = resolveCoreAdminOptions(given(block))

      expect(health).toStrictEqual({ degradedAboveMs: undefined, degradedAboveMsByCheck: {} })
      expect(Object.isFrozen(health)).toBe(true)
      expect(Object.isFrozen(health.degradedAboveMsByCheck)).toBe(true)
    }
  )

  it('keeps a copy of the thresholds it is given', () => {
    const byCheck = { db: 5 }
    const { health } = resolveCoreAdminOptions(
      given({ degradedAboveMs: 1, degradedAboveMsByCheck: byCheck })
    )
    byCheck.db = 9

    expect(health).toStrictEqual({ degradedAboveMs: 1, degradedAboveMsByCheck: { db: 5 } })
    expect(Object.isFrozen(health.degradedAboveMsByCheck)).toBe(true)
  })

  it('takes 100 per-check thresholds and refuses 101', () => {
    const checks = (count: number): Record<string, number> =>
      Object.fromEntries(Array.from({ length: count }, (_, at) => [`c${at}`, 1]))

    expect(() =>
      resolveCoreAdminOptions(given({ degradedAboveMsByCheck: checks(100) }))
    ).not.toThrow()
    expect(() => resolveCoreAdminOptions(given({ degradedAboveMsByCheck: checks(101) }))).toThrow(
      'health.degradedAboveMsByCheck must be an object of at most 100 checks'
    )
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648, '5', null])(
    'refuses the threshold %p, general or per check',
    (value) => {
      expect(() => resolveCoreAdminOptions(given({ degradedAboveMs: value }))).toThrow(
        '[BymaxCoreAdminModule] health.degradedAboveMs must be'
      )
      expect(() =>
        resolveCoreAdminOptions(given({ degradedAboveMsByCheck: { db: value } }))
      ).toThrow('[BymaxCoreAdminModule] health.degradedAboveMsByCheck entry must be')
    }
  )

  it.each([[[1]], ['x'], [new Map([['db', 1]])]])('refuses %p as the per-check map', (value) => {
    expect(() => resolveCoreAdminOptions(given({ degradedAboveMsByCheck: value }))).toThrow(
      'health.degradedAboveMsByCheck must be an object'
    )
  })

  it('refuses a key the block does not have', () => {
    expect(() => resolveCoreAdminOptions(given({ degradedAbove: 1 }))).toThrow('health')
  })
})
