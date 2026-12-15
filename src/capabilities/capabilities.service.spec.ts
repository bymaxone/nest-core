/**
 * Unit tests for the public capability document and the core's own entries.
 *
 * Layer: unit.
 * Goal: prove only public entries are published, keyed by name in a stable order, that the etag
 * changes with the document and only with it, and that the core reports each of its names.
 * Mocks: the collected contributions are plain objects.
 */
import type { BymaxCoreModuleOptions } from '../core.options'
import { normalizeCoreOptions } from '../core.options'
import { OpenApiServedState } from '../openapi/openapi.served-state'
import { CapabilitiesService } from './capabilities.service'
import type { CapabilityEntry } from './capability.contract'
import { BYMAX_CORE_CAPABILITIES } from './capability.contract'
import { coreCapabilities } from './core-capabilities'
import { RateLimitState } from './rate-limit.state'

/** A service over one contribution holding `entries`. */
function service(
  entries: Required<CapabilityEntry>[] = [],
  options: BymaxCoreModuleOptions = { capabilities: { enabled: true } }
): CapabilitiesService {
  return new CapabilitiesService(
    normalizeCoreOptions(options),
    { contributions: () => [{ capabilities: entries }] },
    new OpenApiServedState(),
    new RateLimitState()
  )
}

const ON = { name: 'app.zeta', isEnabled: true, isPublic: true }
const OFF = { name: 'app.alpha', isEnabled: false, isPublic: true }
const PRIVATE = { name: 'app.secret', isEnabled: true, isPublic: false }

describe('CapabilitiesService', () => {
  it('publishes the public entries only, names sorted', () => {
    const document = service([ON, PRIVATE, OFF]).getPublicDocument()

    expect(document).toStrictEqual({
      contractVersion: 1,
      capabilities: { 'app.alpha': false, 'app.zeta': true, 'core.openapi': false }
    })
    expect(Object.keys(document.capabilities)).toEqual(['app.alpha', 'app.zeta', 'core.openapi'])
    expect(Object.isFrozen(document)).toBe(true)
    expect(Object.isFrozen(document.capabilities)).toBe(true)
  })

  it('orders a name before the longer names that start with it', () => {
    const entries = ['app.ab', 'app.a.b', 'app.a', 'app.aB'].map((name) => ({ ...ON, name }))

    expect(Object.keys(service(entries).getPublicDocument().capabilities)).toEqual([
      'app.a',
      'app.a.b',
      'app.aB',
      'app.ab',
      'core.openapi'
    ])
  })

  it('publishes nothing while capabilities are disabled', () => {
    const subject = new CapabilitiesService(
      normalizeCoreOptions(),
      {
        contributions: () => {
          throw new Error('a disabled feature read the contributions')
        }
      },
      new OpenApiServedState(),
      new RateLimitState()
    )

    expect(subject.getPublicDocument()).toStrictEqual({ contractVersion: 1, capabilities: {} })
  })

  it('computes the document once', () => {
    const contributions = jest.fn(() => [{ capabilities: [ON] }])
    const subject = new CapabilitiesService(
      normalizeCoreOptions({ capabilities: { enabled: true } }),
      { contributions },
      new OpenApiServedState(),
      new RateLimitState()
    )

    subject.onApplicationBootstrap()

    expect(contributions).toHaveBeenCalledTimes(1)
    expect(subject.getPublicDocument()).toBe(subject.getPublicDocument())
    expect(contributions).toHaveBeenCalledTimes(1)
  })

  it('answers the configured max-age and a quoted etag', () => {
    const headers = service([ON], {
      capabilities: { enabled: true, maxAgeSeconds: 60 }
    }).getPublicCacheHeaders()

    expect(headers['cache-control']).toBe('public, max-age=60')
    expect(headers.etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/)
    expect(Object.isFrozen(headers)).toBe(true)
  })

  it('keeps the etag for equal documents, whatever the order or the private entries', () => {
    const etag = service([ON, OFF]).getPublicCacheHeaders().etag

    expect(service([OFF, ON, PRIVATE]).getPublicCacheHeaders().etag).toBe(etag)
  })

  it('changes the etag when the document changes', () => {
    const etag = service([ON]).getPublicCacheHeaders().etag

    expect(service([{ ...ON, isEnabled: false }]).getPublicCacheHeaders().etag).not.toBe(etag)
  })
})

describe('coreCapabilities', () => {
  it('reports every name of the tuple, off where the feature is off', () => {
    const entries = coreCapabilities(
      normalizeCoreOptions({ health: { enabled: false }, metrics: { enabled: false } }),
      false
    )

    expect(entries.map(({ name }) => name)).toEqual([...BYMAX_CORE_CAPABILITIES])
    expect(entries.map(({ isEnabled }) => isEnabled)).toEqual([false, false, false, false, false])
    expect(entries.filter(({ isPublic }) => isPublic).map(({ name }) => name)).toEqual([
      'core.openapi'
    ])
    expect(Object.isFrozen(entries)).toBe(true)
    expect(entries.every((entry) => Object.isFrozen(entry))).toBe(true)
  })

  it('reports the features that are on', () => {
    const entries = coreCapabilities(normalizeCoreOptions({ metrics: { enabled: true } }), true)

    expect(Object.fromEntries(entries.map(({ name, isEnabled }) => [name, isEnabled]))).toEqual({
      'core.openapi': true,
      'core.routeCatalogue': false,
      'core.metrics': true,
      'core.health': true,
      'core.rateLimit': false
    })
  })
})
