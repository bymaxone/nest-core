/**
 * Tests for the error the services throw, and that the envelope filter passes its dotted code.
 * @layer transport
 */
import { inspect } from 'node:util'

import { HttpException } from '@nestjs/common'

import {
  invalidQuery,
  limitExceeded,
  MetricsAdminError,
  notConfigured,
  storeUnavailable,
  StoreFault
} from './metrics-admin.error'

describe('MetricsAdminError', () => {
  it('carries a dotted code, a status and a body the envelope filter reads', () => {
    const error = invalidQuery('groupBy', 'is wrong')
    expect(error).toBeInstanceOf(HttpException)
    expect(error.getStatus()).toBe(400)
    expect(error.getResponse()).toEqual({
      code: 'core.invalid_query',
      message: 'groupBy is wrong',
      details: { catalogue: 'BYMAX_ADMIN_INVALID_QUERY', parameter: 'groupBy' }
    })
    expect(error.code).toBe('core.invalid_query')
    expect(error.parameter).toBe('groupBy')
  })

  it('maps each helper to its code and status', () => {
    expect([limitExceeded('a', 'b').code, limitExceeded('a', 'b').getStatus()]).toEqual([
      'core.limit_exceeded',
      400
    ])
    expect([notConfigured('x').code, notConfigured('x').getStatus()]).toEqual([
      'core.not_configured',
      503
    ])
    expect(notConfigured('x').getResponse()).toEqual({
      code: 'core.not_configured',
      message: 'x is not configured',
      details: { catalogue: 'BYMAX_METRICS_ADMIN_NOT_CONFIGURED' }
    })
  })

  it('keeps only the name and code of a foreign failure on cause', () => {
    const inner = Object.assign(new Error('to http://secret.internal'), { code: 'ECONNREFUSED' })
    const error = storeUnavailable(new TypeError('secret header', { cause: inner }))
    expect(error.getStatus()).toBe(503)
    expect(error.cause).toMatchObject({
      name: 'TypeError',
      code: 'ECONNREFUSED',
      message: 'the store request failed'
    })
    expect(inspect(error, { depth: 8 })).not.toContain('secret')
  })

  it('takes the code of the failure before the code of its cause', () => {
    const failure = Object.assign(new Error('x', { cause: { code: 'INNER' } }), { code: 'OUTER' })
    expect(storeUnavailable(failure).cause).toMatchObject({ code: 'OUTER' })
  })

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['a string', 'secret'],
    ['a name and code that are not tokens', { name: 'Bearer secret', code: 'a secret' }],
    ['a name and code too long to be tokens', { name: 's'.repeat(65), code: 's'.repeat(65) }],
    ['a name and code that are not strings', { name: ['secret'], code: 23 }],
    [
      'a name that throws when read',
      {
        get name(): string {
          throw new Error('secret')
        }
      }
    ]
  ])('keeps nothing of %s on cause', (_label, failure) => {
    const cause = storeUnavailable(failure).cause as Error
    expect(cause.name).toBe('Error')
    expect(cause).not.toHaveProperty('code')
    expect(inspect(cause)).not.toContain('secret')
  })

  it.each([
    ['a credential with the shape of an identifier', 's3cr3t', 's3cr3t'],
    ['a mixed-case credential', 'AbC123def', 'AbC123def'],
    ['text before the shape', 'x TypeError', 'x ECONNRESET'],
    ['text after the shape', 'TypeError x', 'ECONNRESET x'],
    ['one character too many', `${'A'.repeat(42)}Error`, 'A'.repeat(65)],
    ['a single character', 'E', 'E']
  ])('drops a name and code that are %s', (_label, name, code) => {
    const cause = storeUnavailable({ name, code }).cause as Error
    expect(cause.name).toBe('Error')
    expect(cause).not.toHaveProperty('code')
  })

  it.each([
    ['Error', 'E1'],
    ['AbortError', 'UND_ERR_SOCKET'],
    [`${'a'.repeat(40).replace('a', 'A')}AError`, 'A'.repeat(64)]
  ])('keeps the name %s and the code %s', (name, code) => {
    expect(storeUnavailable({ name, code }).cause).toMatchObject({ name, code })
  })

  it('keeps a failure this package raised, with its own words', () => {
    const fault = new StoreFault('unexpected response')
    expect(storeUnavailable(fault).cause).toBe(fault)
  })

  it('has no cause when none is given', () => {
    expect(new MetricsAdminError('core.not_configured', 503, 'm').cause).toBeUndefined()
  })
})

describe('the helpers state their reason', () => {
  it('writes the parameter and the reason of a bound exceeded', () => {
    const error = limitExceeded('topN', 'is above maxTopN')
    expect(error.message).toBe('topN is above maxTopN')
    expect(error.parameter).toBe('topN')
    expect(error.getStatus()).toBe(400)
  })

  it('says only that the store could not be read, and keeps the cause', () => {
    const cause = new StoreFault('inner')
    const error = storeUnavailable(cause)
    expect(error.message).toBe('the metrics store could not be read')
    expect(error.cause).toBe(cause)
  })
})
