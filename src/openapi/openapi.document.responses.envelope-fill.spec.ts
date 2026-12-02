/**
 * Unit tests for the error-envelope fill of content-less 4xx and 5xx responses.
 *
 * Layer: unit.
 * Goal: prove that a client error or server error the document lists without a
 * shape is described with the error envelope, that nothing the document or a
 * contributor declared is overwritten, and that the reference written always
 * resolves inside the served document.
 * Mocks: none; the optional peer is not involved.
 */
import type { ResolvedCoreOptions } from '../core.options'
import type { ResolvedContribution } from './openapi.contribution'
import { augmentDocument } from './openapi.document'
import { generated, health, operation, options } from './__tests__/document.fixtures'

const ENVELOPE = {
  'application/json': { schema: { $ref: '#/components/schemas/BymaxErrorEnvelope' } }
}

/** Options with the health feature off, so only the operation under test is described. */
function quiet(overrides: Partial<ResolvedCoreOptions['openapi']> = {}): ResolvedCoreOptions {
  return options(overrides, { health: health({ enabled: false }) })
}

/** The same options with the error envelope switched off. */
function withoutEnvelope(): ResolvedCoreOptions {
  const base = quiet()
  return { ...base, envelope: { ...base.envelope, enabled: false } }
}

/** A contribution addressing `GET /items` by its operation id. */
function contributing(responses: Record<string, unknown>): ResolvedContribution {
  return { label: 'Lib', operations: { Items_list: { responses } }, components: {} }
}

type Responses = Record<string, Record<string, unknown>>

/** The responses `GET /items` ends up with. */
function served(
  responses: unknown,
  resolved: ResolvedCoreOptions = quiet(),
  contributions: readonly ResolvedContribution[] = []
): Responses {
  const document = augmentDocument(
    generated({ '/items': { get: { operationId: 'Items_list', responses } } }),
    resolved,
    [''],
    contributions
  ).document
  return operation(document, '/items')['responses'] as Responses
}

describe('augmentDocument — the error envelope on content-less error responses', () => {
  /**
   * A 4xx the scan wrote without a shape takes the envelope.
   *
   * The description the document wrote and the extension member beside it stay.
   */
  it('fills a scanned client error and keeps its description and extensions', () => {
    const responses = served({
      404: { description: 'Not found', 'x-bymax-error-codes': ['ITEM_NOT_FOUND'] }
    })

    expect(responses['404']).toEqual({
      description: 'Not found',
      'x-bymax-error-codes': ['ITEM_NOT_FOUND'],
      content: ENVELOPE
    })
  })

  /**
   * A 5xx a contributor adds without a shape takes the envelope as well.
   */
  it('fills a contributed server error that carries no content', () => {
    const responses = served({}, quiet(), [contributing({ 503: { description: 'Unavailable' } })])

    expect(responses['503']).toEqual({ description: 'Unavailable', content: ENVELOPE })
  })

  /**
   * A response that declares content or a reference is a declaration.
   */
  it('returns a response that has content or a reference as the same object', () => {
    const withContent = { description: 'Mine', content: { 'text/plain': { schema: {} } } }
    const reference = { $ref: '#/components/responses/Mine' }

    const responses = served({ 400: withContent, 409: reference })

    expect(responses['400']).toBe(withContent)
    expect(responses['409']).toBe(reference)
  })

  /**
   * Only the 4xx and 5xx keys are touched, and both range spellings are.
   *
   * `default` already is the envelope; success and redirect statuses and
   * non-numeric keys describe something else.
   */
  it('fills 400-599 and the 4XX and 5XX ranges, and no other key', () => {
    const bare = { description: 'bare' }
    const responses = served({
      200: bare,
      301: bare,
      399: bare,
      400: bare,
      599: bare,
      600: bare,
      '4XX': bare,
      '5XX': bare,
      '2XX': bare,
      other: bare,
      '40': bare,
      '4000': bare,
      '1400': bare,
      x404: bare
    })

    const filled = Object.entries(responses)
      .filter(([, value]) => value['content'] !== undefined)
      .map(([status]) => status)
      .filter((status) => status !== 'default')
      .sort()
    expect(filled).toEqual(['400', '4XX', '599', '5XX'])
    expect(responses['200']).toBe(bare)
    expect(responses['600']).toBe(bare)
    expect(responses['4000']).toBe(bare)
    expect(responses['1400']).toBe(bare)
    expect(responses['x404']).toBe(bare)
  })

  /**
   * With the envelope filter off, the package documents no envelope at all.
   */
  it('leaves every response alone when the envelope is off', () => {
    const bare = { description: 'Not found' }

    const responses = served({ 404: bare }, withoutEnvelope())

    expect(responses['404']).toBe(bare)
  })

  /**
   * With the core schemas unpublished, the reference would not resolve.
   */
  it('leaves every response alone when the core schemas are not published', () => {
    const bare = { description: 'Not found' }

    const responses = served({ 404: bare }, quiet({ includeCoreSchemas: false }))

    expect(responses['404']).toBe(bare)
    expect(responses).not.toHaveProperty('default')
  })

  /**
   * What a value is not an object is not written over, and nothing throws.
   *
   * A null-prototype record and a frozen one are objects like any other, and
   * the frozen input is never mutated.
   */
  it('copes with a non-object value, a frozen record and a null-prototype record', () => {
    const frozen = Object.freeze({ description: 'Frozen' })
    const bare = Object.assign(Object.create(null) as object, { description: 'Bare' })

    const responses = served({ 400: 'text', 401: null, 402: [], 403: frozen, 404: bare })

    expect(responses['400']).toBe('text')
    expect(responses['401']).toBeNull()
    expect(responses['402']).toEqual([])
    expect(responses['403']).toEqual({ description: 'Frozen', content: ENVELOPE })
    expect(responses['404']).toEqual({ description: 'Bare', content: ENVELOPE })
    expect(frozen).toEqual({ description: 'Frozen' })
  })

  /**
   * Every reference written resolves inside the served document.
   *
   * The pass never publishes the schema itself: it points at the component the
   * catalogue placement already decided, so a host that declared its own
   * `BymaxErrorEnvelope` is the one the reference reaches.
   */
  it('points at a component the served document carries, the host own one when it has one', () => {
    const hostOwn = { type: 'object', description: 'host own' }
    const document = augmentDocument(
      {
        ...generated({ '/items': { get: { responses: { 404: { description: 'Not found' } } } } }),
        components: { schemas: { BymaxErrorEnvelope: hostOwn } }
      },
      quiet()
    ).document

    const filled = (operation(document, '/items')['responses'] as Responses)['404']
    const target = filled?.['content'] as typeof ENVELOPE
    expect(target['application/json'].schema.$ref).toBe('#/components/schemas/BymaxErrorEnvelope')
    expect((document.components['schemas'] as Record<string, unknown>)['BymaxErrorEnvelope']).toBe(
      hostOwn
    )
  })
})
