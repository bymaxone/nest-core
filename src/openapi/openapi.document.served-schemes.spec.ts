/**
 * Unit tests for the served document's security references.
 *
 * Layer: unit.
 * Goal: prove a requirement naming a scheme the document does not define fails the build whichever
 * way it got into the document — a route decorator, a contributed fragment, the document's own
 * default — and that a requirement an override replaced, or a scheme a fragment defines, does not.
 * Mocks: none; the optional peer is not involved, which is the point of keeping this module pure.
 */
import type { ResolvedContribution } from './openapi.contribution'
import { augmentDocument } from './openapi.document'
import { generated, options, SCHEMES } from './__tests__/document.fixtures'

/** A contribution as `collectContributions` would have resolved it. */
function contribution(
  operations: Record<string, Record<string, unknown>> = {},
  components: Record<string, Record<string, Record<string, unknown>>> = {}
): ResolvedContribution {
  return { label: 'AuthOpenApi', operations, components }
}

/** The error a build throws, or the failure of there being none. */
function failure(build: () => unknown): Error & Record<string, unknown> {
  try {
    build()
  } catch (error) {
    return error as Error & Record<string, unknown>
  }
  throw new Error('the build did not throw')
}

describe('augmentDocument — security references the served document cannot resolve', () => {
  /** A route decorator writes its requirement into the generated operation, bypassing the options. */
  it('throws for a scheme named only by a route decorator', () => {
    const error = failure(() =>
      augmentDocument(generated({ '/x': { get: { security: [{ cookieAuth: [] }] } } }), options())
    )

    expect(error.message).toMatch(/references 1 security scheme\(s\) it does not define/)
    expect(error.message).toMatch(
      /Declare them in openapi\.securitySchemes, or remove the decorator or the fragment naming them; operations lists where they are named\./
    )
    expect(error['schemes']).toStrictEqual(['cookieAuth'])
    expect(error['operations']).toStrictEqual(['GET /x'])
    expect(error['declaredSchemes']).toStrictEqual([])
  })

  /** A contributed fragment's requirement reaches the operation after the options were read. */
  it('throws for a scheme named only by a contributed fragment', () => {
    const error = failure(() =>
      augmentDocument(
        generated({ '/auth/login': { post: { operationId: 'AuthController_login' } } }),
        options({ securitySchemes: SCHEMES }),
        [''],
        [contribution({ AuthController_login: { security: [{ bearerAuth: [] }] } })]
      )
    )

    expect(error['schemes']).toStrictEqual(['bearerAuth'])
    expect(error['operations']).toStrictEqual(['POST /auth/login'])
    expect(error['declaredSchemes']).toStrictEqual(['cookieAuth', 'refreshCookie'])
  })

  /** A document-level default the document already carries is not read from the options. */
  it('throws for a scheme named only by the document own default', () => {
    const error = failure(() =>
      augmentDocument({ ...generated({ '/x': { get: {} } }), security: [{ ghost: [] }] }, options())
    )

    expect(error['schemes']).toStrictEqual(['ghost'])
    expect(error['operations']).toStrictEqual(['the document default'])
  })

  /** An undeclared name is reported once with everything that names it, not one boot per typo. */
  it('reports every undeclared scheme and every operation naming it, in one throw', () => {
    const error = failure(() =>
      augmentDocument(
        generated({
          '/a': {
            get: { security: [{ one: [] }] },
            post: { security: [{ one: [] }, { two: [] }] }
          },
          '/b': { get: { security: [{ two: [] }] } }
        }),
        options()
      )
    )

    expect(error.message).toMatch(/references 2 security scheme\(s\)/)
    expect(error['schemes']).toStrictEqual(['one', 'two'])
    expect(error['operations']).toStrictEqual(['GET /a', 'POST /a', 'GET /b'])
  })

  /** The listed operations are capped, with the count of the rest, so a large API stays readable. */
  it('caps the operations it lists and says how many more there are', () => {
    const paths = Object.fromEntries(
      Array.from({ length: 12 }, (_unused, index) => [
        `/r${index}`,
        { get: { security: [{ ghost: [] }] } }
      ])
    )

    const error = failure(() => augmentDocument(generated(paths), options()))

    expect(error['operations']).toStrictEqual([
      ...Array.from({ length: 10 }, (_unused, index) => `GET /r${index}`),
      'and 2 more'
    ])
  })

  /** A scope is a consumer's own vocabulary and is never echoed into an error. */
  it('does not carry a requirement scope into the error', () => {
    const error = failure(() =>
      augmentDocument(
        generated({ '/x': { get: { security: [{ ghost: ['admin:secret-scope'] }] } } }),
        options()
      )
    )

    expect(JSON.stringify({ ...error, message: error.message })).not.toContain('admin:secret-scope')
  })

  /** Names that are members of every object are not definitions, and are named as missing. */
  it.each(['constructor', 'toString', '__proto__'])(
    'does not read %s as a defined scheme',
    (name) => {
      const requirement = JSON.parse(`{ ${JSON.stringify(name)}: [] }`) as Record<string, unknown>

      const error = failure(() =>
        augmentDocument(generated({ '/x': { get: { security: [requirement] } } }), options())
      )

      expect(error['schemes']).toStrictEqual([name])
    }
  )

  /** The requirement that wins is the one the client reads, so a replaced fragment name is not an error. */
  it('accepts a fragment requirement that an operationSecurity override replaced', () => {
    const build = () =>
      augmentDocument(
        generated({ '/x': { get: { operationId: 'C_x' } } }),
        options({
          securitySchemes: SCHEMES,
          operationSecurity: { 'GET /x': [{ cookieAuth: [] }] }
        }),
        [''],
        [contribution({ C_x: { security: [{ ghost: [] }] } })]
      )

    expect(build).not.toThrow()
  })

  /** A fragment that defines the scheme its own operations name is the arrangement the lane exists for. */
  it('accepts a scheme a contributed fragment defines', () => {
    const build = () =>
      augmentDocument(
        generated({ '/x': { get: { operationId: 'C_x', security: [{ libAuth: [] }] } } }),
        options(),
        [''],
        [contribution({}, { securitySchemes: { libAuth: { type: 'http', scheme: 'bearer' } } })]
      )

    expect(build).not.toThrow()
  })

  /** Public operations and anonymous alternatives name no scheme, so nothing dangles. */
  it('accepts an empty requirement, an empty list and a member that is not a list', () => {
    const build = () =>
      augmentDocument(
        generated({
          '/a': { get: { security: [] } },
          '/b': { get: { security: [{}] } },
          '/c': { get: { security: 'none' } },
          '/d': { get: {} }
        }),
        options()
      )

    expect(build).not.toThrow()
  })
})
