/**
 * Unit tests for reading one capability contribution.
 *
 * Layer: unit.
 * Goal: prove a contribution is read once as frozen plain data, that members the contract does not
 * name are dropped, and that every departure from the contract is refused with the contributor named.
 * Mocks: none. Contributors are plain objects.
 */
import { BymaxCapabilityContributor } from './capability.contract'
import { MAX_CAPABILITY_ENTRIES, readContribution } from './capability.validation'

const NAMES = Object.freeze(['app.one', 'app.two'])

/** A contributor returning `contribution`. */
function returning(contribution: unknown): { contributeCapabilities: () => unknown } {
  return { contributeCapabilities: () => contribution }
}

/** A well-formed contribution with `overrides` applied. */
function contribution(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    contractVersion: 1,
    package: 'my-app',
    version: '2.0.0',
    capabilities: [{ name: 'app.one', isEnabled: true }],
    ...overrides
  }
}

/** The error reading `given` throws. */
function refusalOf(instance: unknown, names: unknown = NAMES): Error & Record<string, unknown> {
  try {
    readContribution(instance, names, 'Contributor')
  } catch (error) {
    return error as Error & Record<string, unknown>
  }
  throw new Error('the contribution was accepted')
}

describe('readContribution', () => {
  it('keeps the contract members only, frozen, with isPublic decided', () => {
    const read = readContribution(
      returning(
        contribution({
          secret: 'x',
          capabilities: [
            { name: 'app.one', isEnabled: true, secret: 'x' },
            { name: 'app.two', isEnabled: false, isPublic: true }
          ]
        })
      ),
      NAMES,
      'Contributor'
    )

    expect(read).toStrictEqual({
      label: 'Contributor',
      package: 'my-app',
      version: '2.0.0',
      capabilities: [
        { name: 'app.one', isEnabled: true, isPublic: false },
        { name: 'app.two', isEnabled: false, isPublic: true }
      ]
    })
    expect(Object.isFrozen(read)).toBe(true)
    expect(Object.isFrozen(read.capabilities)).toBe(true)
    expect(Object.isFrozen(read.capabilities[0])).toBe(true)
  })

  it('marks a contributor under the documented metadata key', () => {
    class Marked {}
    BymaxCapabilityContributor(NAMES)(Marked)

    expect(Reflect.getMetadata('bymax-one:capability-contributor', Marked)).toBe(NAMES)
  })

  it('accepts a list shared with a member whose copy has no prototype', () => {
    const entries = [{ name: 'app.one', isEnabled: true }]
    const given = { security: entries, ...contribution({ capabilities: entries }) }

    expect(readContribution(returning(given), NAMES, 'Contributor').capabilities).toStrictEqual([
      { name: 'app.one', isEnabled: true, isPublic: false }
    ])
  })

  it.each(['package', 'version'])('says an empty %s is not plain data', (member) => {
    const error = refusalOf(returning(contribution({ [member]: '' })))

    expect(error.message).toBe('[BymaxCoreModule] a capability contribution is not plain data')
    expect(error['member']).toBe(member)
  })

  it('accepts a record with no prototype', () => {
    const given = Object.assign(Object.create(null) as object, contribution())

    expect(readContribution(returning(given), NAMES, 'Contributor').package).toBe('my-app')
  })

  it.each([
    ['names that are not a list', 'app.one'],
    ['names behind a proxy', new Proxy(['app.one'], {})]
  ])('refuses %s', (_title, names) => {
    const error = refusalOf(returning(contribution()), names)

    expect(error.message).toBe(
      '[BymaxCoreModule] @BymaxCapabilityContributor() takes the list of capability names'
    )
    expect(error['contributor']).toBe('Contributor')
  })

  it.each([
    ['a provider without the method', {}],
    ['no provider at all', undefined],
    ['a method that is not a function', { contributeCapabilities: 1 }]
  ])('refuses %s', (_title, instance) => {
    expect(refusalOf(instance).message).toBe(
      '[BymaxCoreModule] a capability contributor must expose "contributeCapabilities"'
    )
  })

  it('names the contributor that throws and keeps what it threw', () => {
    const thrown = new Error('host failure')
    const error = refusalOf({
      contributeCapabilities: () => {
        throw thrown
      }
    })

    expect(error.message).toBe('[BymaxCoreModule] a capability contributor failed to contribute')
    expect(error['contributor']).toBe('Contributor')
    expect(error.cause).toBe(thrown)
  })

  it('refuses a promise and handles its rejection', async () => {
    const error = refusalOf({
      contributeCapabilities: () => Promise.reject(new Error('late'))
    })
    // An unhandled rejection would fail this test on the next turn.
    await new Promise((resolve) => setImmediate(resolve))

    expect(error.message).toBe('[BymaxCoreModule] a capability contribution is not plain data')
  })

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a string', 'x'],
    ['a class instance', new (class Contribution {})()],
    ['a proxy', new Proxy(contribution(), {})],
    ['a record holding a proxy', contribution({ extra: new Proxy({}, {}) })]
  ])('refuses %s in place of a contribution', (_title, given) => {
    expect(refusalOf(returning(given)).message).toBe(
      '[BymaxCoreModule] a capability contribution is not plain data'
    )
  })

  it.each([
    [2, '2'],
    ['1', 'string']
  ])('names the class and both versions for contract version %p', (version, shown) => {
    const error = refusalOf(returning(contribution({ contractVersion: version })))

    expect(error.message).toContain(shown)
    expect(error.message).toContain('this package speaks version 1')
    expect(error['contributor']).toBe('Contributor')
  })

  it('still refuses a version that cannot be described', () => {
    class Version {
      get [Symbol.toStringTag](): string {
        throw new Error('no tag')
      }
    }
    const version = new Version()
    const error = refusalOf(returning(contribution({ contractVersion: version })))

    expect(error.message).toContain('contract version a value that cannot be read')
  })

  it.each([
    ['package', ''],
    ['package', 1],
    ['package', 'p'.repeat(215)],
    ['version', ''],
    ['version', undefined],
    ['package', 'my\napp'],
    ['package', '\u001b[2Jmy-app'],
    ['version', '2.0.0\u0000'],
    ['version', '2.0\u202e0']
  ])('refuses the member %s holding %p', (member, value) => {
    const error = refusalOf(returning(contribution({ [member]: value })))

    expect(error['member']).toBe(member)
  })

  it('accepts letters, marks, numbers, punctuation, symbols and spaces', () => {
    const version = 'e\u0301 2.0.0-rc.1+build \u2713'

    expect(
      readContribution(returning(contribution({ version })), NAMES, 'Contributor').version
    ).toBe(version)
  })

  it('accepts a package name of 214 characters', () => {
    const name = 'p'.repeat(214)

    expect(
      readContribution(returning(contribution({ package: name })), NAMES, 'Contributor').package
    ).toBe(name)
  })

  it.each([
    ['capabilities that are not a list', {}],
    ['an entry that is not a record', ['app.one']],
    ['an entry without a name', [{ isEnabled: true }]]
  ])('refuses %s', (_title, capabilities) => {
    const error = refusalOf(returning(contribution({ capabilities })))

    expect(error.message).toBe('[BymaxCoreModule] a capability contribution is not plain data')
    expect(error['member']).toBe('capabilities')
  })

  it('accepts the most entries one contribution may hold and refuses one more', () => {
    const names = Array.from({ length: MAX_CAPABILITY_ENTRIES + 1 }, (_, at) => `app.n${at}`)
    const entries = names.map((name) => ({ name, isEnabled: true }))
    const most = returning(contribution({ capabilities: entries.slice(0, -1) }))

    expect(readContribution(most, names, 'Contributor').capabilities).toHaveLength(50)
    expect(refusalOf(returning(contribution({ capabilities: entries })), names).message).toBe(
      '[BymaxCoreModule] a contribution holds more than 50 capabilities'
    )
  })

  it.each(['App.one', 'app-one', 'app..one', 'app.', '.app', '1app', 'app.One', ''])(
    'refuses the name "%s" even when the decorator lists it',
    (name) => {
      const given = contribution({ capabilities: [{ name, isEnabled: true }] })
      const error = refusalOf(returning(given), [name])

      expect(error.message).toContain('not dotted camelCase')
      expect(error['capability']).toBe(name)
    }
  )

  it('accepts a name of 64 characters and refuses one of 65', () => {
    const longest = 'a'.repeat(64)
    const tooLong = 'a'.repeat(65)
    const of = (name: string): unknown =>
      returning(contribution({ capabilities: [{ name, isEnabled: true }] }))

    expect(readContribution(of(longest), [longest], 'C').capabilities[0]?.name).toBe(longest)
    expect(refusalOf(of(tooLong), [tooLong]).message).toContain('not dotted camelCase')
  })

  it('refuses a name the decorator does not list', () => {
    const given = contribution({ capabilities: [{ name: 'app.other', isEnabled: true }] })
    const error = refusalOf(returning(given))

    expect(error.message).toContain('not in the list given to its decorator')
    expect(error['capability']).toBe('app.other')
  })

  it.each([
    ['isEnabled missing', { name: 'app.one' }],
    ['isEnabled a string', { name: 'app.one', isEnabled: 'true' }],
    ['isPublic a number', { name: 'app.one', isEnabled: true, isPublic: 1 }],
    ['isPublic null', { name: 'app.one', isEnabled: true, isPublic: null }]
  ])('refuses %s', (_title, entry) => {
    const error = refusalOf(returning(contribution({ capabilities: [entry] })))

    expect(error.message).toContain('must be booleans')
    expect(error['capability']).toBe('app.one')
  })
})
