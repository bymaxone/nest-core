/**
 * Unit tests for a contributor fragment that holds a proxy below its top level.
 *
 * Layer: unit.
 * Goal: a proxy anywhere in a fragment, however deep and inside a list or a section kept as given,
 * fails the boot as the contributor's labelled error naming where it was, never what it held; the
 * same fragment written as plain data is served as written.
 * Mocks: the provider graph is expressed as plain objects, which is what `ProviderScanner` exists for.
 */
import { Reflector } from '@nestjs/core'

import {
  BYMAX_OPENAPI_CONTRACT_VERSION,
  BYMAX_OPENAPI_CONTRIBUTOR_METADATA
} from './openapi.contract'
import type { IOpenApiContributor, OpenApiFragment } from './openapi.contract'
import { collectContributions, createHandlerIdMap } from './openapi.contribution'
import type { ResolvedContribution } from './openapi.contribution'

/** A proxy over `target` that lists none of its names. */
function silent<T extends object>(target: T): T {
  return new Proxy(target, { ownKeys: () => [] })
}

/** The contribution of one contributor returning `fragment`, or what collecting it threw. */
function collectOne(fragment: object): {
  thrown?: Error
  contribution?: ResolvedContribution | undefined
} {
  const Odd = {
    Odd: class {
      contributeOpenApi(): OpenApiFragment {
        return { contractVersion: BYMAX_OPENAPI_CONTRACT_VERSION, ...fragment } as OpenApiFragment
      }
    }
  }.Odd as new () => IOpenApiContributor
  Reflect.defineMetadata(BYMAX_OPENAPI_CONTRIBUTOR_METADATA, true, Odd)
  const handlers = createHandlerIdMap()
  handlers.record('Ctl', 'a', undefined, 'Ctl_a')
  try {
    const [contribution] = collectContributions(
      { getProviders: () => [{ metatype: Odd, instance: new Odd() }] },
      new Reflector(),
      handlers
    )
    return { contribution }
  } catch (error) {
    return { thrown: error as Error }
  }
}

/** A section a class holds, which the copy keeps as given and reads only for its entries. */
class Section {
  constructor(entries: Record<string, unknown>) {
    Object.assign(this, entries)
  }
}

describe('collectContributions, a proxy below the top of a fragment', () => {
  const secret = 'SECRET-held'

  /**
   * A proxy that lists fewer names than it holds would be served as what it lists, so each is refused
   * wherever it sits, with the names leading to it as the cause's `path`.
   */
  it.each([
    [
      'an operation tags list',
      { operations: { 'Ctl.a': { tags: silent([secret]) } } },
      ['operations', 'Ctl.a', 'tags']
    ],
    [
      'an operation responses map',
      { operations: { 'Ctl.a': { responses: silent({ '418': { description: secret } }) } } },
      ['operations', 'Ctl.a', 'responses']
    ],
    [
      'an operation responses map that lists its keys',
      { operations: { 'Ctl.a': { responses: new Proxy({ '418': { description: secret } }, {}) } } },
      ['operations', 'Ctl.a', 'responses']
    ],
    [
      'a response entry',
      { operations: { 'Ctl.a': { responses: { '418': silent({ description: secret }) } } } },
      ['operations', 'Ctl.a', 'responses', '418']
    ],
    [
      'a security scheme entry',
      { components: { securitySchemes: { zz: silent({ type: 'http', scheme: secret }) } } },
      ['components', 'securitySchemes', 'zz']
    ],
    [
      'a schema entry',
      { components: { schemas: { S: silent({ type: 'object', description: secret }) } } },
      ['components', 'schemas', 'S']
    ],
    [
      'the components map, listing its keys',
      { components: new Proxy({ securitySchemes: { zz: { type: 'http', scheme: secret } } }, {}) },
      ['components']
    ],
    [
      'a schema three levels down',
      {
        components: {
          schemas: {
            S: { properties: { a: { items: silent({ type: 'string', format: secret }) } } }
          }
        }
      },
      ['components', 'schemas', 'S', 'properties', 'a', 'items']
    ],
    [
      'a list item',
      {
        operations: {
          'Ctl.a': {
            parameters: [{ name: 'q', in: 'query' }, silent({ name: secret, in: 'query' })]
          }
        }
      },
      ['operations', 'Ctl.a', 'parameters', '1']
    ],
    [
      'an entry of a section kept as given',
      {
        components: { schemas: new Section({ S: silent({ type: 'object', description: secret }) }) }
      },
      ['components', 'schemas', 'S']
    ],
    [
      'a section of a components map kept as given, listing no keys',
      {
        components: new Section({ schemas: silent({ S: { type: 'object', description: secret } }) })
      },
      ['components', 'schemas']
    ],
    [
      'a section of a components map kept as given, listing its keys',
      {
        components: new Section({
          schemas: new Proxy({ S: { type: 'object', description: secret } }, {})
        })
      },
      ['components', 'schemas']
    ]
  ])('refuses a proxy as %s, naming where it was', (_where, fragment, path) => {
    const { thrown } = collectOne(fragment)

    expect(thrown).toMatchObject({
      message:
        '[BymaxCoreModule] an OpenAPI contributor failed to contribute to the OpenAPI document',
      contributor: 'Odd',
      cause: { message: 'An OpenAPI fragment must be plain data at every depth', path }
    })
    expect(thrown?.cause).toBeInstanceOf(RangeError)
    expect(JSON.stringify({ ...thrown, cause: { ...(thrown?.cause as object) } })).not.toContain(
      secret
    )
  })

  /** A security requirement behind a proxy stays refused by the copy itself, as before. */
  it.each([
    ['a requirement', { operations: { 'Ctl.a': { security: [silent({ b: [] })] } } }],
    ['a requirement list', { operations: { 'Ctl.a': { security: silent([{ b: [] }]) } } }]
  ])('refuses %s behind a proxy', (_what, fragment) => {
    expect(collectOne(fragment).thrown).toMatchObject({
      contributor: 'Odd',
      cause: { message: 'A requirement cannot be a proxy' }
    })
  })

  /** The same places written as plain data are served as written. */
  it('serves the same fragment written as plain data', () => {
    const { thrown, contribution } = collectOne({
      operations: {
        'Ctl.a': {
          tags: ['t'],
          responses: { '418': { description: 'x' } },
          parameters: [{ name: 'q', in: 'query' }]
        }
      },
      components: {
        securitySchemes: { zz: { type: 'http', scheme: 'basic' } },
        schemas: { S: { properties: { a: { items: { type: 'string' } } } } }
      }
    })

    expect(thrown).toBeUndefined()
    expect(contribution?.operations).toEqual({
      Ctl_a: {
        tags: ['t'],
        responses: { '418': { description: 'x' } },
        parameters: [{ name: 'q', in: 'query' }]
      }
    })
    expect(contribution?.components).toEqual({
      securitySchemes: { zz: { type: 'http', scheme: 'basic' } },
      schemas: { S: { properties: { a: { items: { type: 'string' } } } } }
    })
  })

  /** A section a class holds is still read for its entries, and a plain entry in it is served. */
  it('keeps serving a section held by a class instance', () => {
    const { thrown, contribution } = collectOne({
      components: { schemas: new Section({ S: { type: 'object' } }) }
    })

    expect(thrown).toBeUndefined()
    expect(contribution?.components).toEqual({ schemas: { S: { type: 'object' } } })
  })
})
