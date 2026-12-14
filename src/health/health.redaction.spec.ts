/**
 * Unit tests for what a rejection's message looks like once it leaves the readiness run.
 *
 * Layer: unit.
 * Goal: a message that may hold a credential reaches neither the transition sink nor the logged
 * line, while the response's own diagnostics keep what was thrown.
 * Mocks: Nest's `Logger.warn`.
 */
import { inspect } from 'node:util'
import { Logger } from '@nestjs/common'
import { normalizeCoreOptions } from '../core.options'
import type { IHealthIndicator } from './health.interfaces'
import { HealthService } from './health.service'
import type { HealthTransition } from './health.transition'

/** An indicator that rejects with an `Error` carrying `message`. */
function rejecting(message: string): IHealthIndicator {
  return { name: 'database', check: () => Promise.reject(new Error(message)) }
}

describe('HealthService rejection messages', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('hands the sink a redacted message and leaves the exposed response detail as thrown', async () => {
    const transitions: HealthTransition[] = []
    const service = new HealthService(
      [rejecting('401 from /v1?token=abc123')],
      normalizeCoreOptions({ health: { readinessCacheMs: 0, exposeIndicatorErrors: true } }),
      undefined,
      undefined,
      { record: (transition) => void transitions.push(transition) }
    )

    const response = await service.checkReadiness()

    expect(transitions.map((t) => (t.isUp ? undefined : t.cause))).toStrictEqual([
      { kind: 'rejected', message: '[redacted]' }
    ])
    expect(response.checks[0]?.details).toStrictEqual({ error: '401 from /v1?token=abc123' })
  })

  it('logs a redacted error when no sink is bound', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const service = new HealthService(
      [rejecting('Server=db;Password=hunter2')],
      normalizeCoreOptions({ health: { readinessCacheMs: 0 } })
    )

    await service.checkReadiness()

    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ check: 'database', err: new Error('[redacted]') })
    )
    expect(JSON.stringify(warn.mock.calls)).not.toContain('hunter2')
    expect(inspect(warn.mock.calls, { depth: 10 })).not.toContain('hunter2')
  })

  it('logs a sink failure with neither its credential nor the error that carries it', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const service = new HealthService(
      [rejecting('connection refused')],
      normalizeCoreOptions({ health: { readinessCacheMs: 0 } }),
      undefined,
      undefined,
      {
        record: (): never => {
          throw new Error('log store refused password=hunter2')
        }
      }
    )

    await service.checkReadiness()

    expect(warn).toHaveBeenCalledWith({
      event: 'CORE_HEALTH_SINK_FAILED',
      message: 'The transition sink threw and was ignored',
      err: new Error('[redacted]')
    })
    expect(inspect(warn.mock.calls, { depth: 10 })).not.toContain('hunter2')
  })
})
