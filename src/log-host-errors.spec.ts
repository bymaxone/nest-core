/**
 * Unit tests for what the log events carry of an error the host threw.
 *
 * Layer: unit.
 * Goal: `message` is library text only and never holds the text of an error a health indicator, a
 * transition sink or a handler threw: that text goes as an `Error` under `err`, for the logger to
 * treat as the host's data, and the fields besides it are closed.
 * Mocks: spies on the Nest logger and fake timers; the service and the interceptor are real.
 */
import { Logger } from '@nestjs/common'
import type { CallHandler, ExecutionContext } from '@nestjs/common'
import { Reflector } from '@nestjs/core'
import { Subject } from 'rxjs'

import { normalizeCoreOptions } from './core.options'
import { BymaxHandlerTimeoutInterceptor } from './handler-timeout/handler-timeout.interceptor'
import { NonErrorThrownError } from './host-error'
import { HealthService } from './health/health.service'
import type { HealthIndicatorResult, IHealthIndicator } from './health/health.interfaces'
import type { IHealthTransitionSink } from './health/health.transition'

/** What a host-thrown error carries, and the log event's text must never. */
const SECRET = 'SECRET-host-7f3a'

/** The first argument of every call a spy received. */
function entries(spy: jest.SpyInstance): Array<Record<string, unknown>> {
  return spy.mock.calls.map((call) => call[0] as Record<string, unknown>)
}

/** The entry's fields other than `err`, as the text a log line would carry. */
function textOf(entry: Record<string, unknown> | undefined): string {
  const rest = { ...entry }
  delete rest.err
  return JSON.stringify(rest)
}

describe('the log events keep the text of a host error out of `message`', () => {
  afterEach(() => jest.restoreAllMocks())

  it('CORE_HEALTH_DOWN carries a rejection as err, and only closed fields besides', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const indicator: IHealthIndicator = {
      name: 'database',
      check: (): Promise<HealthIndicatorResult> => Promise.reject(new Error(SECRET))
    }
    await new HealthService([indicator], normalizeCoreOptions()).checkReadiness()
    const [entry] = entries(warn)
    expect(entry).toEqual({
      event: 'CORE_HEALTH_DOWN',
      message: 'The health check went down',
      check: 'database',
      cause: 'rejected',
      err: expect.objectContaining({ message: SECRET })
    })
    expect((entry as { err: unknown }).err).toBeInstanceOf(Error)
    expect(textOf(entry)).not.toContain(SECRET)
  })

  it('CORE_HEALTH_SINK_FAILED carries the sink error as err', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const sink: IHealthTransitionSink = {
      record: (): void => {
        throw new Error(SECRET)
      }
    }
    const down: IHealthIndicator = {
      name: 'redis',
      check: (): Promise<HealthIndicatorResult> => Promise.resolve({ status: 'down' })
    }
    await new HealthService(
      [down],
      normalizeCoreOptions({ health: { readinessCacheMs: 0 } }),
      undefined,
      undefined,
      sink
    ).checkReadiness()
    const failed = entries(warn).find((entry) => entry['event'] === 'CORE_HEALTH_SINK_FAILED')
    expect(failed).toEqual({
      event: 'CORE_HEALTH_SINK_FAILED',
      message: 'The transition sink threw and was ignored',
      err: expect.objectContaining({ message: SECRET })
    })
    expect(failed?.['err']).toBeInstanceOf(Error)
    expect(textOf(failed)).not.toContain(SECRET)
  })

  it('CORE_HANDLER_LATE_ERROR carries the handler error as err', () => {
    jest.useFakeTimers()
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const handled = new Subject<string>()
    const context = {
      getType: () => 'http',
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({ url: '/p' }),
        getResponse: () => ({
          headersSent: false,
          writableEnded: false,
          once: () => undefined,
          off: () => undefined,
          destroy: () => undefined
        })
      })
    } as unknown as ExecutionContext // a double carrying only the members the code under test reads
    new BymaxHandlerTimeoutInterceptor(
      normalizeCoreOptions({ handlerTimeout: { enabled: true, timeoutMs: 1_000 } }),
      new Reflector()
    )
      .intercept(context, { handle: () => handled } as CallHandler)
      .subscribe({ error: () => undefined })
    jest.advanceTimersByTime(1_000)
    handled.error(new Error(SECRET))
    const [entry] = entries(error)
    expect(entry).toEqual({
      event: 'CORE_HANDLER_LATE_ERROR',
      message: 'A handler threw after its request was answered 504',
      err: expect.objectContaining({ message: SECRET })
    })
    expect((entry as { err: unknown }).err).toBeInstanceOf(Error)
    expect(textOf(entry)).not.toContain(SECRET)
    jest.useRealTimers()
  })
})

describe('what a host threw is kept as the cause', () => {
  afterEach(() => jest.restoreAllMocks())

  /** A sink that throws `thrown`, and the `err` of the line the service then writes. */
  async function sinkFailure(thrown: unknown): Promise<Error> {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined)
    const sink: IHealthTransitionSink = {
      record: (): void => {
        throw thrown as Error
      }
    }
    const down: IHealthIndicator = {
      name: 'redis',
      check: (): Promise<HealthIndicatorResult> => Promise.resolve({ status: 'down' })
    }
    await new HealthService(
      [down],
      normalizeCoreOptions({ health: { readinessCacheMs: 0 } }),
      undefined,
      undefined,
      sink
    ).checkReadiness()
    const failed = entries(warn).find((entry) => entry['event'] === 'CORE_HEALTH_SINK_FAILED')
    return failed?.['err'] as Error
  }

  it('keeps the sink error itself as the cause of err, with its name and code', async () => {
    const original = Object.assign(new TypeError(SECRET), { code: 'E_SINK' })
    const err = await sinkFailure(original)
    expect(err.cause).toBe(original)
  })

  it('wraps a string a sink threw, holding it as the cause', async () => {
    const err = await sinkFailure(SECRET)
    expect(err.cause).toBeInstanceOf(NonErrorThrownError)
    expect((err.cause as Error).cause).toBe(SECRET)
  })

  it('contains a sink that threw an object whose type tag throws when read', async () => {
    const hostile = {
      get [Symbol.toStringTag](): string {
        throw new Error('tag')
      }
    }
    const err = await sinkFailure(hostile)
    expect((err.cause as Error).cause).toBe(hostile)
  })

  it('logs a handler that threw a string as a NonErrorThrownError holding it', () => {
    jest.useFakeTimers()
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    const handled = new Subject<string>()
    const context = {
      getType: () => 'http',
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({ url: '/p' }),
        getResponse: () => ({
          headersSent: false,
          writableEnded: false,
          once: () => undefined,
          off: () => undefined,
          destroy: () => undefined
        })
      })
    } as unknown as ExecutionContext // a double carrying only the members the code under test reads
    new BymaxHandlerTimeoutInterceptor(
      normalizeCoreOptions({ handlerTimeout: { enabled: true, timeoutMs: 1_000 } }),
      new Reflector()
    )
      .intercept(context, { handle: () => handled } as CallHandler)
      .subscribe({ error: () => undefined })
    jest.advanceTimersByTime(1_000)
    handled.error(SECRET)
    const [entry] = entries(error)
    expect(entry?.['err']).toBeInstanceOf(NonErrorThrownError)
    expect((entry?.['err'] as Error).cause).toBe(SECRET)
    expect(textOf(entry)).not.toContain(SECRET)
    jest.useRealTimers()
  })

  it('drops a failure of the logger itself when a handler errors after the 504', () => {
    jest.useFakeTimers()
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {
      throw new Error('logger down')
    })
    const handled = new Subject<string>()
    const context = {
      getType: () => 'http',
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({ url: '/p' }),
        getResponse: () => ({
          headersSent: false,
          writableEnded: false,
          once: () => undefined,
          off: () => undefined,
          destroy: () => undefined
        })
      })
    } as unknown as ExecutionContext // a double carrying only the members the code under test reads
    new BymaxHandlerTimeoutInterceptor(
      normalizeCoreOptions({ handlerTimeout: { enabled: true, timeoutMs: 1_000 } }),
      new Reflector()
    )
      .intercept(context, { handle: () => handled } as CallHandler)
      .subscribe({ error: () => undefined })
    jest.advanceTimersByTime(1_000)
    expect(() => {
      handled.error(new Error(SECRET))
      jest.runOnlyPendingTimers()
    }).not.toThrow()
    jest.useRealTimers()
  })
})
