/**
 * Tests for the error the services throw, and that the envelope filter passes its dotted code.
 * @layer transport
 */
import { HttpException } from '@nestjs/common'

import {
  invalidQuery,
  limitExceeded,
  MetricsAdminError,
  notConfigured,
  storeUnavailable
} from './metrics-admin.error'

describe('MetricsAdminError', () => {
  it('carries a dotted code, a status and a body the envelope filter reads', () => {
    const error = invalidQuery('groupBy', 'is wrong')
    expect(error).toBeInstanceOf(HttpException)
    expect(error.getStatus()).toBe(400)
    expect(error.getResponse()).toEqual({
      code: 'core.invalid_query',
      message: 'groupBy is wrong',
      details: { parameter: 'groupBy' }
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
      message: 'x is not configured'
    })
  })

  it('keeps the original on cause and never in the message', () => {
    const cause = new Error('connect ECONNREFUSED http://secret.internal:9090')
    const error = storeUnavailable(cause)
    expect(error.getStatus()).toBe(503)
    expect(error.cause).toBe(cause)
    expect(JSON.stringify(error.getResponse())).not.toContain('secret')
    expect(error.message).not.toContain('secret')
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
    const cause = new Error('inner')
    const error = storeUnavailable(cause)
    expect(error.message).toBe('the metrics store could not be read')
    expect(error.cause).toBe(cause)
  })
})
