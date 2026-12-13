/**
 * Unit tests for the route projection.
 *
 * Layer: unit.
 * Goal: prove what an entry says of an operation's credential, summary and error codes, the order
 * of the entries, and that nothing else of the document passes through.
 * Mocks: none. Documents are plain objects.
 */
import { projectRoutes } from './route-catalogue.projection'
import type { RouteEntry } from './route-catalogue.types'

/** A document with one `GET /a` carrying `operation`. */
function one(operation: object, rest: object = {}): RouteEntry {
  const [entry] = projectRoutes({ paths: { '/a': { get: operation } }, ...rest }).routes
  return entry as RouteEntry
}

const SCHEMES = {
  components: {
    securitySchemes: {
      cookie: { type: 'apiKey', in: 'cookie', name: 'secret_cookie_name' },
      bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
      oauth: { type: 'oauth2', flows: {}, in: 'header', scheme: 'x' },
      odd: { type: 'nope', in: 'nowhere', scheme: 7 },
      keyless: { type: 'apiKey', in: 'body' },
      typeless: { type: 'http', scheme: 7 }
    }
  }
}

describe('projectRoutes, entry', () => {
  it('copies what an entry names and nothing else', () => {
    const entry = one({
      operationId: 'A_get',
      summary: 'Read',
      description: 'long',
      tags: ['b', 'a', 7],
      deprecated: true,
      requestBody: {},
      parameters: [],
      responses: {}
    })

    expect(entry).toStrictEqual({
      method: 'GET',
      path: '/a',
      operationId: 'A_get',
      summary: 'Read',
      tags: ['b', 'a'],
      isDeprecated: true,
      auth: { kind: 'unspecified' },
      errorCodes: []
    })
    expect(Object.isFrozen(entry)).toBe(true)
    expect(Object.isFrozen(entry.tags)).toBe(true)
    expect(Object.isFrozen(entry.auth)).toBe(true)
    expect(Object.isFrozen(entry.errorCodes)).toBe(true)
  })

  it('answers an operation that states nothing', () => {
    expect(one({ operationId: 7, deprecated: 'yes', tags: 'x' })).toMatchObject({
      operationId: '',
      summary: null,
      tags: [],
      isDeprecated: false
    })
  })

  it('sorts by path, then method, by code unit', () => {
    const routes = projectRoutes({
      paths: { '/b': { get: {} }, '/a': { post: {}, get: {}, parameters: [] }, '/B': { get: {} } }
    })

    expect(routes.routes.map(({ method, path }) => `${method} ${path}`)).toEqual([
      'GET /B',
      'GET /a',
      'POST /a',
      'GET /b'
    ])
  })

  it.each([{}, { paths: null }, { paths: { '/a': null } }])('holds nothing for %p', (document) => {
    expect(projectRoutes(document)).toStrictEqual({ routes: [], isWhole: true })
  })
})

describe('projectRoutes, auth', () => {
  it.each([[[]], [[{}]], [[{ bearer: [] }, {}]], [[null, {}]]])('is public for %j', (security) => {
    expect(one({ security }, SCHEMES).auth).toStrictEqual({ kind: 'public' })
  })

  /* A member that is not an object asks for nothing readable, which is not the same as asking for
     nothing: reading it as public would show a protected route as open. */
  it.each([[[null]], [['bearer']], [[['bearer']]]])('is unspecified for %j', (security) => {
    expect(one({ security }, SCHEMES).auth).toStrictEqual({ kind: 'unspecified' })
  })

  it('ignores an unreadable member beside a readable requirement', () => {
    expect(one({ security: ['cookie', { bearer: [] }] }, SCHEMES).auth).toStrictEqual({
      kind: 'required',
      schemes: [{ name: 'bearer', type: 'http', scheme: 'bearer' }]
    })
  })

  it('lets an operation requiring nothing override the document default', () => {
    expect(one({ security: [] }, { security: [{ bearer: [] }] }).auth).toStrictEqual({
      kind: 'public'
    })
  })

  it.each([null, false, 0, '', 'bearer', {}])(
    'does not take a public document default for an operation stating %j',
    (security) => {
      expect(one({ security }, { security: [] }).auth).toStrictEqual({ kind: 'unspecified' })
    }
  )

  it('takes the document default for an operation that states nothing', () => {
    expect(one({}, { ...SCHEMES, security: [{ bearer: [] }] }).auth).toStrictEqual({
      kind: 'required',
      schemes: [{ name: 'bearer', type: 'http', scheme: 'bearer' }]
    })
  })

  it('flattens the alternatives, once each, and never says a cookie or header name', () => {
    const security = [{ cookie: [], bearer: ['read'] }, { cookie: [] }, { oauth: [] }]
    const { auth } = one({ security }, SCHEMES)

    expect(auth).toStrictEqual({
      kind: 'required',
      schemes: [
        { name: 'cookie', type: 'apiKey', in: 'cookie' },
        { name: 'bearer', type: 'http', scheme: 'bearer' },
        { name: 'oauth', type: 'oauth2' }
      ]
    })
    expect(JSON.stringify(auth)).not.toContain('secret_cookie_name')
    const { schemes } = auth as { schemes: readonly object[] }
    expect(Object.isFrozen(schemes)).toBe(true)
    expect(Object.isFrozen(schemes[0])).toBe(true)
  })

  it.each([
    ['ghost', { name: 'ghost' }],
    ['constructor', { name: 'constructor' }],
    ['odd', { name: 'odd' }],
    ['keyless', { name: 'keyless', type: 'apiKey' }],
    ['typeless', { name: 'typeless', type: 'http' }]
  ])('says only what the document declares of %s', (name, scheme) => {
    expect(one({ security: [{ [name]: [] }] }, SCHEMES).auth).toStrictEqual({
      kind: 'required',
      schemes: [scheme]
    })
  })
})

describe('projectRoutes, summary', () => {
  it('drops control and format characters and cuts at 200 characters', () => {
    const summary = `a\u001b\u202e\u2028\n${'\u{1F600}'.repeat(300)}`
    const shown = one({ summary }).summary as string

    expect(Array.from(shown)).toHaveLength(200)
    expect(shown).toBe(`a${'\u{1F600}'.repeat(199)}`)
  })

  it.each([7, '', '\n\t'])('is null for %p', (summary) => {
    expect(one({ summary }).summary).toBeNull()
  })
})

describe('projectRoutes, errorCodes', () => {
  const codes = (responses: object): readonly string[] => one({ responses }).errorCodes
  const listed = (...values: unknown[]): object => ({ 'x-bymax-error-codes': values })

  it('unites the 4xx and 5xx responses, once each, sorted', () => {
    expect(
      codes({
        '200': listed('OK_CODE'),
        '302': listed('MOVED'),
        default: listed('DEFAULT'),
        '4000': listed('LONG_STATUS'),
        '404': listed('B_CODE', 'A_CODE'),
        '4XX': listed('C_CODE'),
        '500': listed('A_CODE'),
        '5XX': listed('D_CODE')
      })
    ).toEqual(['A_CODE', 'B_CODE', 'C_CODE', 'D_CODE'])
  })

  it.each([
    ['a number', 7],
    ['an empty string', ''],
    ['a control character', 'A\nB'],
    ['a format character', 'A\u202eB'],
    ['101 characters', 'a'.repeat(101)]
  ])('drops %s', (_name, code) => {
    expect(codes({ '400': listed(code, 'KEPT') })).toEqual(['KEPT'])
  })

  it('keeps a code of 100 characters', () => {
    expect(codes({ '400': listed('a'.repeat(100)) })).toEqual(['a'.repeat(100)])
  })

  it('keeps at most 100 codes', () => {
    const many = Array.from({ length: 101 }, (_, index) => `C${String(index).padStart(3, '0')}`)

    expect(codes({ '400': listed(...many) })).toEqual(many.slice(0, 100))
  })

  it.each([null, { '400': null }, { '400': { 'x-bymax-error-codes': 'ONE' } }])(
    'reads nothing from %p',
    (responses) => {
      expect(one({ responses }).errorCodes).toEqual([])
    }
  )
})

describe('projectRoutes, bounds', () => {
  const paths = (...names: string[]): ReturnType<typeof projectRoutes> =>
    projectRoutes({ paths: Object.fromEntries(names.map((name) => [name, { get: {} }])) })

  it.each([
    ['an empty path', ''],
    ['a path with a control character', '/a\nb'],
    ['a path of 2049 characters', `/${'a'.repeat(2048)}`]
  ])('leaves out the operations of %s and says so', (_name, path) => {
    const projection = paths(path, '/kept')

    expect(projection.routes.map((route) => route.path)).toEqual(['/kept'])
    expect(projection.isWhole).toBe(false)
  })

  it('keeps a path of 2048 characters, braces included', () => {
    const path = `/{id}/${'a'.repeat(2042)}`

    expect(paths(path)).toMatchObject({ routes: [{ path }], isWhole: true })
  })

  it.each([
    ['a control character', 'a\u001bb'],
    ['201 characters', 'a'.repeat(201)]
  ])('empties an operation id of %s', (_name, operationId) => {
    expect(one({ operationId }).operationId).toBe('')
  })

  it('keeps an operation id of 200 characters', () => {
    expect(one({ operationId: 'a'.repeat(200) }).operationId).toHaveLength(200)
  })

  it('drops unprintable and long tags and keeps at most 50', () => {
    const many = Array.from({ length: 51 }, (_, index) => `t${index}`)
    const tags = ['', 'a\u202eb', 'a'.repeat(101), 'b'.repeat(100), ...many]

    expect(one({ tags }).tags).toEqual(['b'.repeat(100), ...many.slice(0, 49)])
  })

  it('drops unprintable and long scheme names and keeps at most 20', () => {
    const many = Array.from({ length: 21 }, (_, index) => `s${index}`)
    const names = ['a\nb', 'a'.repeat(101), 'b'.repeat(100), ...many]
    const security = names.map((name) => ({ [name]: [] }))
    const kept = ['b'.repeat(100), ...many.slice(0, 19)]

    expect(one({ security }).auth).toStrictEqual({
      kind: 'required',
      schemes: kept.map((name) => ({ name }))
    })
  })

  it('is unspecified, not public, when no scheme name can be shown', () => {
    expect(one({ security: [{ 'a\nb': [] }] }).auth).toStrictEqual({ kind: 'unspecified' })
  })

  it.each([
    ['a control character', 'a\nb'],
    ['51 characters', 'a'.repeat(51)]
  ])('leaves out an http scheme of %s', (_name, scheme) => {
    const securitySchemes = { x: { type: 'http', scheme } }
    const entry = one({ security: [{ x: [] }] }, { components: { securitySchemes } })

    expect(entry.auth).toStrictEqual({ kind: 'required', schemes: [{ name: 'x', type: 'http' }] })
  })

  it('keeps an http scheme of 50 characters', () => {
    const securitySchemes = { x: { type: 'http', scheme: 'a'.repeat(50) } }
    const entry = one({ security: [{ x: [] }] }, { components: { securitySchemes } })

    expect(entry.auth).toMatchObject({ schemes: [{ scheme: 'a'.repeat(50) }] })
  })
})

describe('projectRoutes, declared values', () => {
  const described = (definition: object): RouteEntry['auth'] =>
    one({ security: [{ x: [] }] }, { components: { securitySchemes: { x: definition } } }).auth

  it.each(['apiKey', 'http', 'oauth2', 'openIdConnect', 'mutualTLS'])(
    'states the type %s',
    (type) => {
      expect(described({ type })).toStrictEqual({
        kind: 'required',
        schemes: [{ name: 'x', type }]
      })
    }
  )

  it.each(['header', 'query', 'cookie'])('states an api key in the %s', (location) => {
    expect(described({ type: 'apiKey', in: location })).toStrictEqual({
      kind: 'required',
      schemes: [{ name: 'x', type: 'apiKey', in: location }]
    })
  })

  it('reads no codes from a status that only ends like an error one', () => {
    const responses = { '2400': { 'x-bymax-error-codes': ['LONGER'] } }

    expect(one({ responses }).errorCodes).toEqual([])
  })
})
