/**
 * Unit tests for the response merge with the error envelope switched off.
 *
 * Layer: unit.
 * Goal: pin what `mergeResponses` does to a contributed response when this
 * package adds none of its own, so the precedence between the document, the
 * placeholder and a contributor is held by assertions and not by the order of
 * two spreads.
 * Mocks: none; the optional peer is not involved.
 */
import { normalizeCoreOptions } from '../core.options'
import type { ResolvedCoreOptions } from '../core.options'
import type { ResolvedContribution } from './openapi.contribution'
import { augmentDocument } from './openapi.document'
import { generated, health, operation } from './__tests__/document.fixtures'

/** Resolved options with the envelope and both optional features off. */
function envelopeOff(): ResolvedCoreOptions {
  const base = normalizeCoreOptions()
  return {
    ...base,
    envelope: { ...base.envelope, enabled: false },
    health: health({ enabled: false })
  }
}

/** A contribution addressing one operation id, as `collectContributions` resolves it. */
function contributing(responses: Record<string, unknown>): ResolvedContribution {
  return {
    label: 'AuthOpenApi',
    operations: { AuthController_login: { responses } },
    components: {}
  }
}

/** The responses the single `POST /auth/login` operation ends up with. */
function merged(
  existing: Record<string, unknown> | undefined,
  contributed: Record<string, unknown>
): Record<string, Record<string, unknown>> {
  const document = augmentDocument(
    generated({
      '/auth/login': {
        post: {
          operationId: 'AuthController_login',
          ...(existing === undefined ? {} : { responses: existing })
        }
      }
    }),
    envelopeOff(),
    [''],
    [contributing(contributed)]
  ).document
  return operation(document, '/auth/login', 'post')['responses'] as Record<
    string,
    Record<string, unknown>
  >
}

const SHAPE = { 'application/json': { schema: { type: 'object' } } }

describe('augmentDocument — contributed responses with the envelope off', () => {
  /**
   * With the envelope off, nothing but the contribution reaches the responses.
   *
   * No `default` is attached, and a 4xx or 5xx the document left without a
   * shape stays as it was unless a contributor describes it.
   */
  it('adds no default response, and leaves an unmentioned error status as written', () => {
    const responses = merged(
      { 401: { description: 'Unauthorized' } },
      { 200: { description: 'ok' } }
    )

    expect(Object.keys(responses).sort()).toEqual(['200', '401'])
    expect(responses['401']).toEqual({ description: 'Unauthorized' })
  })

  /**
   * A shapeless placeholder takes the contributed response whole.
   *
   * The contributed content and its extension members land, and the placeholder
   * keeps the members the contributor did not set.
   */
  it('fills a placeholder that has no content with the contributed response', () => {
    const responses = merged(
      { 409: { description: '', 'x-kept': 'from the document' } },
      { 409: { description: 'Conflict', content: SHAPE, 'x-added': 'from the contributor' } }
    )

    expect(responses['409']).toEqual({
      description: 'Conflict',
      content: SHAPE,
      'x-kept': 'from the document',
      'x-added': 'from the contributor'
    })
  })

  /**
   * On a member both set, the contributor wins over the placeholder.
   *
   * A placeholder with no content declares nothing, so its other members are
   * not a declaration the contributor has to respect.
   */
  it('lets the contributor override a member the placeholder also carries', () => {
    const responses = merged(
      { 500: { description: '', 'x-shared': 'placeholder' } },
      { 500: { description: 'Failure', content: SHAPE, 'x-shared': 'contributor' } }
    )

    expect(responses['500']?.['x-shared']).toBe('contributor')
  })

  /**
   * A description the document wrote survives; an empty or missing one does not.
   *
   * The three cases are separate statuses of one operation, so the same merge
   * decides all of them.
   */
  it('keeps a written description and replaces an empty or absent one', () => {
    const responses = merged(
      { 400: { description: 'Written' }, 403: { description: '' }, 404: {} },
      {
        400: { description: 'Contributed', content: SHAPE },
        403: { description: 'Contributed', content: SHAPE },
        404: { description: 'Contributed', content: SHAPE }
      }
    )

    expect(responses['400']?.['description']).toBe('Written')
    expect(responses['403']?.['description']).toBe('Contributed')
    expect(responses['404']?.['description']).toBe('Contributed')
  })

  /**
   * A response carrying content is a declaration and is returned as the same object.
   */
  it('returns a response that declares content unchanged', () => {
    const mine = { description: 'mine', content: { 'text/plain': { schema: {} } } }

    const responses = merged({ 422: mine }, { 422: { description: 'theirs', content: SHAPE } })

    expect(responses['422']).toBe(mine)
  })

  /**
   * A bare reference is a declaration, and no sibling key is added beside it.
   */
  it('returns a bare reference unchanged, with no member added beside it', () => {
    const mine = { $ref: '#/components/responses/Mine' }

    const responses = merged({ 429: mine }, { 429: { description: 'theirs', content: SHAPE } })

    expect(responses['429']).toBe(mine)
    expect(Object.keys(responses['429'] ?? {})).toEqual(['$ref'])
  })

  /**
   * A status the document does not have is added from the contribution.
   */
  it('adds a contributed status the operation did not document', () => {
    const responses = merged(undefined, { 503: { description: 'Unavailable', content: SHAPE } })

    expect(responses['503']).toEqual({ description: 'Unavailable', content: SHAPE })
  })
})
