/**
 * Unit tests for collecting the capability contributions.
 *
 * Layer: unit.
 * Goal: prove contributors run once, only while capabilities are enabled, in class-name order, and
 * that two claims of one name or one first segment fail naming both claimants.
 * Mocks: the provider graph is expressed against the structural `ProviderScanner` contract; metadata
 * is read by the real `Reflector`.
 */
import { Reflector } from '@nestjs/core'

import { normalizeCoreOptions } from '../core.options'
import type { ProviderScanner } from '../discovery'
import { BymaxCapabilityContributor } from './capability.contract'
import { CapabilityRegistry, MAX_CAPABILITY_CONTRIBUTORS } from './capability.registry'

const ENABLED = normalizeCoreOptions({ capabilities: { enabled: true } })

/** A marked contributor class named `label` that contributes `names`. */
function contributor(label: string, names: readonly string[]): { new (): unknown } {
  const holder = {
    [label]: class {
      contributeCapabilities(): unknown {
        return {
          contractVersion: 1,
          package: label,
          version: '1.0.0',
          capabilities: names.map((name) => ({ name, isEnabled: true }))
        }
      }
    }
  }
  const type = holder[label] as { new (): unknown }
  BymaxCapabilityContributor(names)(type)
  return type
}

/** A scanner holding one instance of each class. */
function scanner(...types: { new (): unknown }[]): ProviderScanner {
  return {
    getProviders: () =>
      types.map((metatype) => ({
        metatype,
        instance: new metatype(),
        name: metatype.name,
        token: metatype,
        isDependencyTreeStatic: () => true,
        isTransient: false
      }))
  } as unknown as ProviderScanner
}

/** A registry over `types`. */
function registry(...types: { new (): unknown }[]): CapabilityRegistry {
  return new CapabilityRegistry(ENABLED, scanner(...types), new Reflector())
}

/** The error collecting `types` throws. */
function refusalOf(...types: { new (): unknown }[]): Error & Record<string, unknown> {
  try {
    registry(...types).onApplicationBootstrap()
  } catch (error) {
    return error as Error & Record<string, unknown>
  }
  throw new Error('the contributions were accepted')
}

describe('CapabilityRegistry', () => {
  it('collects in class-name order and calls each contributor once', () => {
    const second = contributor('Beta', ['beta.on'])
    const first = contributor('Alpha', ['alpha.on'])
    const spy = jest.spyOn(
      second.prototype as { contributeCapabilities(): unknown },
      'contributeCapabilities'
    )
    const subject = registry(second, first)

    subject.onApplicationBootstrap()

    expect(subject.contributions().map(({ label }) => label)).toEqual(['Alpha', 'Beta'])
    expect(subject.contributions()).toBe(subject.contributions())
    expect(Object.isFrozen(subject.contributions())).toBe(true)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('ignores a provider without the marker', () => {
    class Plain {}

    expect(registry(Plain).contributions()).toEqual([])
  })

  it('runs nothing while capabilities are disabled', () => {
    const getProviders = jest.fn(() => [])
    const subject = new CapabilityRegistry(
      normalizeCoreOptions(),
      { getProviders },
      new Reflector()
    )

    subject.onApplicationBootstrap()

    expect(subject.contributions()).toEqual([])
    expect(getProviders).not.toHaveBeenCalled()
  })

  it.each([
    ['the scanner', undefined, new Reflector()],
    ['the reflector', scanner(), undefined]
  ])('fails when enabled without %s', (_title, discovery, reflector) => {
    const subject = new CapabilityRegistry(ENABLED, discovery, reflector)

    expect(() => subject.contributions()).toThrow(
      "[BymaxCoreModule] capabilities are enabled but Nest's DiscoveryService is not available"
    )
  })

  it('lets any number of contributors share the app segment', () => {
    const subject = registry(contributor('A', ['app.one']), contributor('B', ['app.two', 'app']))

    expect(subject.contributions()).toHaveLength(2)
  })

  it('lets one contributor use its own first segment more than once', () => {
    const subject = registry(contributor('A', ['auth.one', 'auth.two']))

    expect(subject.contributions()).toHaveLength(1)
  })

  it.each([
    ['one capability name', ['app.one'], ['app.one'], 'app.one', ['A', 'B']],
    ['one first segment', ['auth.one'], ['auth.two'], 'auth', ['A', 'B']]
  ])('names both claimants of %s', (what, left, right, claimed, contributors) => {
    const error = refusalOf(contributor('A', left), contributor('B', right))

    expect(error.message).toBe(`[BymaxCoreModule] two capability contributors claim ${what}`)
    expect(error['claimed']).toBe(claimed)
    expect(error['contributors']).toEqual(contributors)
  })

  it('refuses one name twice from one contributor', () => {
    const error = refusalOf(contributor('A', ['app.one', 'app.one']))

    expect(error['contributors']).toEqual(['A', 'A'])
  })

  it('tells apart two contributors of one class name', () => {
    const error = refusalOf(contributor('A', ['auth.one']), contributor('A', ['auth.two']))

    expect(error['contributors']).toEqual(['A', 'A'])
    expect(error['claimed']).toBe('auth')
  })

  it.each([
    ['core.openapi', 'one capability name', 'core.openapi'],
    ['core.mine', 'one first segment', 'core']
  ])('keeps %s for this package', (name, what, claimed) => {
    const error = refusalOf(contributor('A', [name]))

    expect(error.message).toContain(what)
    expect(error['claimed']).toBe(claimed)
    expect(error['contributors']).toEqual(['BymaxCoreModule', 'A'])
  })

  it('accepts the most contributors and refuses one more', () => {
    const types = Array.from({ length: MAX_CAPABILITY_CONTRIBUTORS + 1 }, (_, at) =>
      contributor(`C${at}`, [`app.n${at}`])
    )

    expect(registry(...types.slice(0, -1)).contributions()).toHaveLength(200)
    expect(refusalOf(...types).message).toBe(
      '[BymaxCoreModule] more than 200 capability contributors'
    )
  })
})
