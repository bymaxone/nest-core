/**
 * Unit tests for the filter an indicator's `details` pass through before they are kept.
 *
 * Layer: unit.
 * Goal: only bounded scalar fields survive, a URL with credentials never does, and a `details` that
 * cannot be read yields nothing.
 * Mocks: none.
 */
import { redactCredentials, snapshotDetail } from './health.observation'

/** Joined at run time, so no line holds a literal credentialed URL. */
const AT = '@'

describe('redactCredentials', () => {
  it.each([
    `redis://user:secret${AT}host:6379`,
    'failed to connect to postgres://admin@db/app',
    'amqp://@broker',
    `http://h/x${AT}y`,
    `postgres://app:aGVsbG8/d29ybGQ${AT}db/x`,
    `postgres://app:12/a?b#c d${AT}db/x`
  ])('replaces the whole of %s', (text) => {
    expect(redactCredentials(text)).toBe('[redacted]')
  })

  it.each([
    'GET /auth?password=hunter2 failed',
    'GET /auth?user=a&token=abc123',
    'Server=db;Pwd=hunter2',
    'host=db API_KEY=abc123',
    'secret=abc123 rejected',
    'https://host/cb?access_token=abc123',
    'client_secret=abc123',
    'x-api-key=abc123',
    'apikey=abc123',
    'GET /cb?accessToken=abc123',
    'PGPASSWORD=hunter2 pg_dump',
    'spring.datasource.password=hunter2',
    'mytoken=1',
    'header Authorization: Basic dXNlcg==',
    '{"authorization":"abc123"}',
    'sent BEARER abc123 upstream',
    'sent Bearer  abc123 upstream',
    'header authorization : abc123',
    'invalid options (host=db,password=hunter2)',
    'user=a,password=b',
    'options {pwd=abc}',
    "dsn 'token=abc'",
    '{"password":"hunter2"}',
    "{ secret: 'abc' }",
    'password: hunter2',
    'password = hunter2',
    'token: abc',
    '(using password: hunter2)',
    'password: YESterday',
    'host=db password=no)Xy9',
    'token=yes)Xy9',
    "Access denied for user 'app'@'db' (using password: YES)"
  ])('replaces the whole of %s, which has no URL userinfo', (text) => {
    expect(redactCredentials(text)).toBe('[redacted]')
  })

  it.each([
    'connection refused',
    'https://host:443/path',
    'mail user@example.com',
    'user@host: see https://docs',
    'password authentication failed for user "app"',
    'token expired',
    'passwords: 3 rejected',
    'expected a bearer',
    'missing password:',
    'GET /auth?password='
  ])('keeps %s', (text) => {
    expect(redactCredentials(text)).toBe(text)
  })
})

describe('snapshotDetail', () => {
  it('keeps strings, finite numbers, booleans and null, frozen', () => {
    const detail = snapshotDetail(() => ({ a: 'x', b: 1.5, c: false, d: null }))

    expect(detail).toStrictEqual({ a: 'x', b: 1.5, c: false, d: null })
    expect(Object.isFrozen(detail)).toBe(true)
  })

  it('drops nested, functional, undefined and non-finite values', () => {
    const detail = snapshotDetail(() => ({
      nested: { a: 1 },
      list: [1],
      call: () => 1,
      missing: undefined,
      nan: Number.NaN,
      infinite: Number.POSITIVE_INFINITY,
      big: 1n,
      kept: 0
    }))

    expect(detail).toStrictEqual({ kept: 0 })
  })

  it('cuts a string to 200 characters', () => {
    expect(snapshotDetail(() => ({ a: 'x'.repeat(201) }))).toStrictEqual({ a: 'x'.repeat(200) })
  })

  it('redacts a credentialed URL before it cuts, so no prefix of one is left', () => {
    const url = `redis://user:${'s'.repeat(300)}@host`

    expect(snapshotDetail(() => ({ url }))).toStrictEqual({ url: '[redacted]' })
  })

  it('drops a key that is over 200 characters or holds a credentialed URL', () => {
    const detail = snapshotDetail(() => ({
      ['k'.repeat(201)]: 1,
      ['k'.repeat(200)]: 2,
      [`redis://u:p${AT}h`]: 3
    }))

    expect(detail).toStrictEqual({ ['k'.repeat(200)]: 2 })
  })

  it('keeps the first 20 qualifying fields', () => {
    const fields = Array.from({ length: 25 }, (_, at): [string, unknown] => [`f${at}`, at])
    const detail = snapshotDetail(() => Object.fromEntries([['skipped', {}], ...fields]))

    expect(Object.keys(detail ?? {})).toStrictEqual(fields.slice(0, 20).map(([key]) => key))
  })

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a string', 'text'],
    ['an array', [1]],
    ['an empty object', {}],
    ['an object with nothing that qualifies', { a: {} }]
  ])('answers undefined for %s', (_name, given) => {
    expect(snapshotDetail(() => given)).toBeUndefined()
  })

  it('answers undefined when reading throws, from the value or from one of its fields', () => {
    const fail = (): never => {
      throw new Error('unreadable')
    }

    expect(snapshotDetail(fail)).toBeUndefined()
    expect(
      snapshotDetail(() => ({
        get a(): never {
          return fail()
        }
      }))
    ).toBeUndefined()
  })
})
