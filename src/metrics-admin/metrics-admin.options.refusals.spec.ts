/**
 * Tests for the text of each option refusal and for each bound at its exact limit: a refusal names
 * the option and states the rule, and a value on the limit is accepted while the next is not.
 * @layer configuration
 */
import { MetricsAdminConfigError } from './metrics-admin.error'
import { resolveMetricsAdminOptions } from './metrics-admin.options'

const PREFIX = 'metrics-admin option '
const PARTIAL = `${PREFIX}selector must be a plain object whose every member is an own enumerable value`
const CONTROL = `${PREFIX}selector has a value with a control character`

/** A selector whose label is read by a getter on its class. */
class GetterScope {
  get tenant(): string {
    return 'acme'
  }
}
const NOT_A_HEADER = `${PREFIX}authorization must be a valid HTTP header value`
const REFUSALS: readonly [string, unknown, string][] = [
  ['an authorization with an inner newline', { authorization: 'Bearer s3\nt' }, NOT_A_HEADER],
  ['an authorization with an inner return', { authorization: 'Bearer s3\rt' }, NOT_A_HEADER],
  ['an authorization with a NUL', { authorization: 'Bearer s3\u0000t' }, NOT_A_HEADER],
  ['an authorization outside Latin-1', { authorization: 'Bearer s3\u2603' }, NOT_A_HEADER],
  [
    'a store URL that is not absolute',
    { storeUrl: 'not a url' },
    `${PREFIX}storeUrl must be an absolute URL`
  ],
  [
    'a store URL on another protocol',
    { storeUrl: 'ftp://h' },
    `${PREFIX}storeUrl must use http or https`
  ],
  [
    'a store URL with a user name',
    { storeUrl: 'http://u@h' },
    `${PREFIX}storeUrl must not carry credentials: use authorization`
  ],
  [
    'a store URL with a password',
    { storeUrl: 'http://:p@h' },
    `${PREFIX}storeUrl must not carry credentials: use authorization`
  ],
  [
    'a store URL with a query',
    { storeUrl: 'http://h/?a=1' },
    `${PREFIX}storeUrl must not carry a query or a fragment`
  ],
  [
    'a store URL with an empty query',
    { storeUrl: 'http://h/?' },
    `${PREFIX}storeUrl must not carry a query or a fragment`
  ],
  [
    'a store URL with a fragment',
    { storeUrl: 'http://h/#a' },
    `${PREFIX}storeUrl must not carry a query or a fragment`
  ],
  [
    'a store URL with an empty fragment',
    { storeUrl: 'http://h/#' },
    `${PREFIX}storeUrl must not carry a query or a fragment`
  ],
  ['a selector that inherits its label', { selector: Object.create({ tenant: 'acme' }) }, PARTIAL],
  [
    'a selector written as a literal __proto__',
    { selector: { __proto__: { tenant: 'acme' } } },
    PARTIAL
  ],
  ['a selector that is a class instance', { selector: new GetterScope() }, PARTIAL],
  [
    'a selector with a getter of its own',
    {
      selector: {
        get tenant(): string {
          return 'acme'
        }
      }
    },
    PARTIAL
  ],
  [
    'a selector with a label that is not enumerable',
    { selector: Object.defineProperty({}, 'tenant', { value: 'acme' }) },
    PARTIAL
  ],
  ['a selector with a symbol key', { selector: { [Symbol('tenant')]: 'acme' } }, PARTIAL],
  [
    'a selector with an own __proto__ key',
    { selector: JSON.parse('{"__proto__":"acme"}') },
    `${PREFIX}selector has a name that is not a label name`
  ],
  [
    'a selector given as a Map',
    { selector: new Map([['tenant', 'acme']]) },
    `${PREFIX}selector must be an object, received a Map`
  ],
  ['a selector value with a control character', { selector: { job: 'a\u0001b' } }, CONTROL],
  ['a selector value with a delete character', { selector: { job: 'a\u007fb' } }, CONTROL],
  [
    'a selector with a bad label name',
    { selector: { 'bad-name': 'v' } },
    `${PREFIX}selector has a name that is not a label name`
  ],
  [
    'a selector with an empty value',
    { selector: { a: '' } },
    `${PREFIX}selector has a value that is not a string of 1 to 256 characters`
  ],
  [
    'a selector with a value past the limit',
    { selector: { a: 'x'.repeat(257) } },
    `${PREFIX}selector has a value that is not a string of 1 to 256 characters`
  ],
  ['an unknown option', { stray: 1 }, `${PREFIX}options has an unknown option`],
  [
    'an empty authorization',
    { authorization: '' },
    `${PREFIX}authorization must be a non-empty string`
  ],
  ['a fetch that is not a function', { fetch: 'x' }, `${PREFIX}fetch must be a function`],
  [
    'an isGlobal that is not a boolean',
    { isGlobal: 'yes' },
    `${PREFIX}isGlobal must be true or false`
  ],
  ['a topN above maxTopN', { topN: 10, maxTopN: 5 }, `${PREFIX}topN must not exceed maxTopN`]
]
const RECEIVED: readonly [string, unknown, RegExp][] = [
  [
    'options that are not an object',
    5,
    /^metrics-admin option options must be an object, received /
  ],
  [
    'a store URL that is not a string',
    { storeUrl: 5 },
    /^metrics-admin option storeUrl must be a string, received /
  ],
  [
    'a selector that is not an object',
    { selector: 'x' },
    /^metrics-admin option selector must be an object, received /
  ],
  [
    'a bound that is zero',
    { topN: 0 },
    /^metrics-admin option topN must be an integer from 1 to \d+, received /
  ]
]

describe('resolveMetricsAdminOptions: what each refusal says', () => {
  it.each(REFUSALS)('refuses %s with its rule', (_title, given, message) => {
    expect(() => resolveMetricsAdminOptions(given)).toThrow(MetricsAdminConfigError)
    expect(() => resolveMetricsAdminOptions(given)).toThrow(message)
  })

  it.each(RECEIVED)('refuses %s and says what it received', (_title, given, pattern) => {
    expect(() => resolveMetricsAdminOptions(given)).toThrow(pattern)
  })

  it('keeps a selector with a null prototype, and the whitespace controls a query can escape', () => {
    const selector = Object.assign(Object.create(null) as Record<string, string>, {
      job: 'a\tb\nc\rd'
    })
    expect(resolveMetricsAdminOptions({ selector }).selector).toEqual([['job', 'a\tb\nc\rd']])
  })

  it('reads a null topN, storeUrl and selector as unset', () => {
    const resolved = resolveMetricsAdminOptions({ topN: null, storeUrl: null, selector: null })
    expect(resolved).toMatchObject({ topN: 8, storeUrl: undefined, selector: [] })
  })
})

describe('resolveMetricsAdminOptions: a bound holds exactly at its limit', () => {
  it.each([
    ['topN', 1, 0],
    ['maxTopN', 50, 51],
    ['scrapeIntervalSeconds', 3600, 3601],
    ['maxPoints', 11_000, 11_001],
    ['maxResponseBytes', 256 * 1024 * 1024, 256 * 1024 * 1024 + 1],
    ['retentionHours', 24 * 365 * 10, 24 * 365 * 10 + 1],
    ['maxWindowMs', 365 * 24 * 3_600_000, 365 * 24 * 3_600_000 + 1],
    ['timeoutMs', 2 ** 31 - 1, 2 ** 31]
  ])('accepts %s of %d and refuses %d', (option, accepted, refused) => {
    expect(resolveMetricsAdminOptions({ [option]: accepted })).toMatchObject({ [option]: accepted })
    expect(() => resolveMetricsAdminOptions({ [option]: refused })).toThrow(
      `${PREFIX}${option} must be an integer`
    )
  })

  it('accepts a selector value of exactly 256 characters', () => {
    const resolved = resolveMetricsAdminOptions({ selector: { a: 'x'.repeat(256) } })
    expect(resolved.selector).toEqual([['a', 'x'.repeat(256)]])
  })
})

describe('an authorization the transport accepts', () => {
  it('keeps a value that ends in a newline, which `Headers` trims', () => {
    expect(resolveMetricsAdminOptions({ authorization: 'Bearer t\n' }).authorization).toBe(
      'Bearer t\n'
    )
  })
})
