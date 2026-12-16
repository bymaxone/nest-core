/**
 * Tests that each metrics administration code answers with its `BYMAX_*` catalogue name beside it,
 * through the real exception filter.
 * @layer transport
 */
import type { ArgumentsHost } from '@nestjs/common'

import { BYMAX_ADMIN_INVALID_QUERY as ADMIN_EXPORT } from '../admin'
import { fakeHttpAdapterHost, fakeHttpArgumentsHost } from '../__tests__/nest-fakes'
import { normalizeCoreOptions } from '../core.options'
import type { ResolvedCoreOptions } from '../core.options'
import {
  BYMAX_ADMIN_INVALID_QUERY,
  BYMAX_METRICS_ADMIN_LIMIT_EXCEEDED,
  BYMAX_METRICS_ADMIN_NOT_CONFIGURED,
  BYMAX_METRICS_ADMIN_STORE_UNAVAILABLE
} from '../envelope/error-codes'
import type { ErrorEnvelope } from '../envelope/error-envelope'
import { BymaxExceptionFilter } from '../envelope/exception.filter'

import {
  CORE_INVALID_QUERY,
  CORE_LIMIT_EXCEEDED,
  CORE_NOT_CONFIGURED,
  CORE_STORE_UNAVAILABLE
} from './metrics-admin.codes'
import { invalidQuery, limitExceeded, notConfigured, storeUnavailable } from './metrics-admin.error'
import type { MetricsAdminError } from './metrics-admin.error'

/** What the filter answered with. */
interface Reply {
  readonly status: number | undefined
  readonly body: ErrorEnvelope
}

/** Run an error through a real filter and return its reply. */
function answer(error: MetricsAdminError, options: ResolvedCoreOptions): Reply {
  const captured: { body?: ErrorEnvelope; status?: number } = {}
  const adapterHost = fakeHttpAdapterHost({
    getRequestUrl: (req: { url: string }): string => req.url,
    getRequestMethod: (req: { method: string }): string => req.method,
    reply: (_response: unknown, body: ErrorEnvelope, status: number): void => {
      captured.body = body
      captured.status = status
    }
  })
  const host: ArgumentsHost = fakeHttpArgumentsHost({ url: '/admin/metrics', method: 'GET' })
  new BymaxExceptionFilter(
    options,
    { getCorrelationId: (): string | undefined => undefined },
    adapterHost
  ).catch(error, host)
  if (captured.body === undefined) throw new Error('the filter did not reply')
  return { status: captured.status, body: captured.body }
}

describe('the catalogue name of a metrics administration error', () => {
  it.each([
    ['invalid query', invalidQuery('a', 'b'), CORE_INVALID_QUERY, BYMAX_ADMIN_INVALID_QUERY],
    [
      'limit exceeded',
      limitExceeded('a', 'b'),
      CORE_LIMIT_EXCEEDED,
      BYMAX_METRICS_ADMIN_LIMIT_EXCEEDED
    ],
    [
      'store unavailable',
      storeUnavailable(undefined),
      CORE_STORE_UNAVAILABLE,
      BYMAX_METRICS_ADMIN_STORE_UNAVAILABLE
    ],
    ['not configured', notConfigured('a'), CORE_NOT_CONFIGURED, BYMAX_METRICS_ADMIN_NOT_CONFIGURED]
  ])(
    'pairs the dotted code of %s with its own catalogue name',
    (_label, error, code, catalogue) => {
      expect([error.code, error.catalogue]).toEqual([code, catalogue])
    }
  )

  it.each([
    ['invalid query', invalidQuery('groupBy', 'is wrong'), CORE_INVALID_QUERY, 'groupBy'],
    ['limit exceeded', limitExceeded('step', 'is too small'), CORE_LIMIT_EXCEEDED, 'step']
  ])(
    'reaches the client in details on a 400 of %s, beside the dotted code',
    (_l, error, code, parameter) => {
      const { status, body } = answer(error, normalizeCoreOptions())
      expect(status).toBe(400)
      expect(body.code).toBe(code)
      expect(body.details).toEqual({ catalogue: error.catalogue, parameter })
    }
  )

  it.each([
    ['store unavailable', storeUnavailable(undefined), CORE_STORE_UNAVAILABLE],
    ['not configured', notConfigured('the store URL'), CORE_NOT_CONFIGURED]
  ])('is withheld from the body of a 503 of %s, which keeps the dotted code', (_l, error, code) => {
    const { status, body } = answer(error, normalizeCoreOptions())
    expect(status).toBe(503)
    expect(body.code).toBe(code)
    expect(body).not.toHaveProperty('details')
  })

  it('reaches the body of a 503 only when internals are exposed', () => {
    const error = notConfigured('the store URL')
    const { body } = answer(error, normalizeCoreOptions({ envelope: { exposeInternals: true } }))
    expect(body.details).toEqual({ catalogue: BYMAX_METRICS_ADMIN_NOT_CONFIGURED })
    expect(Object.keys(body.details as object)).toEqual(['catalogue'])
  })

  it('is the catalogue value that ./admin exports for the invalid query', () => {
    expect(ADMIN_EXPORT).toBe(BYMAX_ADMIN_INVALID_QUERY)
    expect(BYMAX_ADMIN_INVALID_QUERY).toBe('BYMAX_ADMIN_INVALID_QUERY')
  })
})
