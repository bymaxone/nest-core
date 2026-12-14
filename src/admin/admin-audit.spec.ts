/**
 * Unit tests for the audit port.
 *
 * Layer: unit.
 * Goal: nothing runs unless `requested` was written; the outcome is recorded and never changes the
 * answer; an actor field holds printable characters only; a signal cancels the wait alone.
 * Mocks: recording and failing sinks, a hand-built action, Jest timers and a spied logger.
 */
import { HttpException, Logger } from '@nestjs/common'

import { audited } from './admin-audit'
import type { AdminActor, AdminAuditEvent, IAdminAuditSink } from './admin-audit'
import {
  BYMAX_ADMIN_AUDIT_FAILED,
  BYMAX_ADMIN_AUDIT_UNAVAILABLE,
  BYMAX_ADMIN_INVALID_ACTOR
} from './admin.errors'

const NOW = '2026-03-04T05:06:07.000Z'

const ACTOR: AdminActor = { id: 'admin-1' }

/** What a sink does with one write. */
type Behaviour = 'record' | 'throw' | 'reject' | 'hang'

/** A sink that records every event and behaves as told for each outcome. */
class Sink implements IAdminAuditSink {
  readonly events: AdminAuditEvent[] = []

  constructor(private readonly on: Partial<Record<AdminAuditEvent['outcome'], Behaviour>> = {}) {}

  record(event: AdminAuditEvent): Promise<void> | void {
    this.events.push(event)
    const behaviour = this.on[event.outcome] ?? 'record'
    if (behaviour === 'throw') throw new Error('store down for admin-1')
    if (behaviour === 'reject') return Promise.reject(new Error('store down for admin-1'))
    if (behaviour === 'hang') return new Promise<void>(() => undefined)
    return undefined
  }

  outcomes(): string[] {
    return this.events.map((event) => event.outcome)
  }
}

interface Given {
  readonly sink?: IAdminAuditSink | null
  readonly actor?: unknown
  readonly signal?: AbortSignal
  readonly run?: () => Promise<string>
  readonly timeoutMs?: number
}

/** Hold an action to the audit, with whatever the case changes. */
function act(given: Given): Promise<string> {
  return audited(
    {
      sink: given.sink === null ? undefined : given.sink,
      timeoutMs: given.timeoutMs ?? 2000,
      logger: new Logger('spec')
    },
    {
      action: 'core.test.act',
      actor: ('actor' in given ? given.actor : ACTOR) as AdminActor,
      target: { thing: 't1' },
      signal: given.signal,
      run: given.run ?? (() => Promise.resolve('done'))
    }
  )
}

/** The status and body of what `work` rejected with. */
async function refusalOf(work: Promise<unknown>): Promise<unknown> {
  const error = await work.then(
    () => 'resolved',
    (cause: unknown) => cause
  )
  if (!(error instanceof HttpException)) return error
  return [error.getStatus(), error.getResponse()]
}

const AUDIT_FAILED = [
  503,
  {
    code: BYMAX_ADMIN_AUDIT_FAILED,
    message: 'The action could not be audited: it was not run'
  }
]

const LOST_OUTCOME = {
  event: 'CORE_ADMIN_AUDIT_FAILED',
  message: 'The outcome of an administration action could not be audited',
  action: 'core.test.act',
  code: BYMAX_ADMIN_AUDIT_FAILED
}

describe('audited', () => {
  let error: jest.SpyInstance

  beforeEach(() => {
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined)
    jest.useFakeTimers({ now: new Date(NOW), doNotFake: ['performance'] })
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  it('records requested before the action runs and succeeded after it', async () => {
    const sink = new Sink()
    const seen: string[][] = []

    const answer = await act({
      sink,
      run: () => {
        seen.push(sink.outcomes())
        return Promise.resolve('done')
      }
    })

    expect(answer).toBe('done')
    expect(seen).toStrictEqual([['requested']])
    const event = { action: 'core.test.act', actor: ACTOR, at: NOW, target: { thing: 't1' } }
    expect(sink.events).toStrictEqual([
      { ...event, outcome: 'requested' },
      { ...event, outcome: 'succeeded' }
    ])
    expect(error).not.toHaveBeenCalled()
  })

  it('hands the sink a frozen object of its own on every write', async () => {
    const sink = new Sink()

    await act({ sink })

    const [first, second] = sink.events as [AdminAuditEvent, AdminAuditEvent]
    for (const part of ['actor', 'target'] as const) expect(first[part]).not.toBe(second[part])
    for (const event of sink.events) {
      expect([event, event.actor, event.target].map(Object.isFrozen)).toStrictEqual([
        true,
        true,
        true
      ])
    }
  })

  it('records only the three actor fields', async () => {
    const sink = new Sink()

    await act({
      sink,
      actor: { id: 'a', plane: 'platform', tenantId: 'acme', email: 'a@example.test' }
    })

    expect(sink.events[0]?.actor).toStrictEqual({ id: 'a', plane: 'platform', tenantId: 'acme' })
  })

  it('records failed and rethrows what the action threw', async () => {
    const sink = new Sink()
    const cause = new Error('boom')

    await expect(act({ sink, run: () => Promise.reject(cause) })).rejects.toBe(cause)

    expect(sink.outcomes()).toStrictEqual(['requested', 'failed'])
  })

  it.each(['throw', 'reject'] as const)(
    'runs nothing when the requested write does %s',
    async (behaviour) => {
      const sink = new Sink({ requested: behaviour })
      const run = jest.fn(() => Promise.resolve('done'))

      expect(await refusalOf(act({ sink, run }))).toStrictEqual(AUDIT_FAILED)
      expect(run).not.toHaveBeenCalled()
      expect(sink.outcomes()).toStrictEqual(['requested'])
    }
  )

  it('gives the requested write up exactly at its time limit and runs nothing', async () => {
    const sink = new Sink({ requested: 'hang' })
    const run = jest.fn(() => Promise.resolve('done'))
    let answer: unknown
    const work = refusalOf(act({ sink, run, timeoutMs: 500 })).then((value) => (answer = value))

    await jest.advanceTimersByTimeAsync(499)
    expect(answer).toBeUndefined()
    await jest.advanceTimersByTimeAsync(1)
    await work

    expect(answer).toStrictEqual(AUDIT_FAILED)
    expect(run).not.toHaveBeenCalled()
  })

  it('leaves no timer behind a write that answered', async () => {
    await act({ sink: new Sink() })

    expect(jest.getTimerCount()).toBe(0)
  })

  it.each(['throw', 'reject', 'hang'] as const)(
    'answers the result when the succeeded write does %s',
    async (behaviour) => {
      const work = act({ sink: new Sink({ succeeded: behaviour }) })
      await jest.advanceTimersByTimeAsync(2000)

      await expect(work).resolves.toBe('done')
      expect(error.mock.calls).toStrictEqual([[LOST_OUTCOME]])
    }
  )

  it.each(['throw', 'reject', 'hang'] as const)(
    'rethrows what the action threw when the failed write does %s',
    async (behaviour) => {
      const cause = new Error('boom')
      const work = refusalOf(
        act({ sink: new Sink({ failed: behaviour }), run: () => Promise.reject(cause) })
      )
      await jest.advanceTimersByTimeAsync(2000)

      await expect(work).resolves.toBe(cause)
      expect(error.mock.calls).toStrictEqual([[LOST_OUTCOME]])
    }
  )

  it.each([null, undefined])('refuses and runs nothing with a sink of %s', async (sink) => {
    const run = jest.fn(() => Promise.resolve('done'))
    const work = audited(
      { sink: sink as unknown as undefined, timeoutMs: 1, logger: new Logger('spec') },
      { action: 'a', actor: ACTOR, target: {}, signal: undefined, run }
    )

    expect(await refusalOf(work)).toStrictEqual([
      503,
      {
        code: BYMAX_ADMIN_AUDIT_UNAVAILABLE,
        message: 'No audit sink is bound: the action was not run'
      }
    ])
    expect(run).not.toHaveBeenCalled()
  })

  it.each([
    ['no actor', undefined, 'id'],
    ['a null actor', null, 'id'],
    ['no id', {}, 'id'],
    ['an empty id', { id: '' }, 'id'],
    ['an id that is not a string', { id: 7 }, 'id'],
    ['an id of 201 characters', { id: 'a'.repeat(201) }, 'id'],
    ['a C0 control', { id: 'a\nb' }, 'id'],
    ['an escape', { id: 'a\u001bb' }, 'id'],
    ['a C1 control', { id: 'a\u0085b' }, 'id'],
    ['a bidi override', { id: 'a‮b' }, 'id'],
    ['a bidi isolate', { id: 'a⁦b' }, 'id'],
    ['a line separator', { id: 'a b' }, 'id'],
    ['a paragraph separator', { id: 'a b' }, 'id'],
    ['a plane with a control', { id: 'a', plane: 'p\r' }, 'plane'],
    ['a null plane', { id: 'a', plane: null }, 'plane'],
    ['an empty tenant', { id: 'a', tenantId: '' }, 'tenantId'],
    ['a tenant with a bidi mark', { id: 'a', tenantId: 't‏' }, 'tenantId'],
    ['an id of spaces alone', { id: '   ' }, 'id'],
    ['an id with a leading space', { id: ' a' }, 'id'],
    ['an id with a trailing space', { id: 'a ' }, 'id'],
    ['a blank plane', { id: 'a', plane: ' ' }, 'plane'],
    ['a tenant with a trailing space', { id: 'a', tenantId: 't ' }, 'tenantId']
  ])('refuses %s before anything is written or run', async (_name, actor, field) => {
    const sink = new Sink()
    const run = jest.fn(() => Promise.resolve('done'))

    expect(await refusalOf(act({ sink, actor, run }))).toStrictEqual([
      400,
      {
        code: BYMAX_ADMIN_INVALID_ACTOR,
        message: `actor.${field} must be 1 to 200 printable characters, with no space at either end`,
        details: { parameter: `actor.${field}` }
      }
    ])
    expect(sink.events).toHaveLength(0)
    expect(run).not.toHaveBeenCalled()
  })

  it('accepts 200 characters, letters of any script and spaces', async () => {
    const sink = new Sink()

    await act({ sink, actor: { id: 'a'.repeat(200), plane: 'Administração 管理' } })

    expect(sink.outcomes()).toStrictEqual(['requested', 'succeeded'])
  })

  it('publishes each audit code as its own name', () => {
    expect([
      BYMAX_ADMIN_AUDIT_UNAVAILABLE,
      BYMAX_ADMIN_AUDIT_FAILED,
      BYMAX_ADMIN_INVALID_ACTOR
    ]).toStrictEqual([
      'BYMAX_ADMIN_AUDIT_UNAVAILABLE',
      'BYMAX_ADMIN_AUDIT_FAILED',
      'BYMAX_ADMIN_INVALID_ACTOR'
    ])
  })

  it('refuses a bad actor before a missing sink', async () => {
    expect(await refusalOf(act({ sink: null, actor: {} }))).toMatchObject([400, {}])
  })

  it('writes and runs nothing under a signal already aborted', async () => {
    const sink = new Sink()
    const run = jest.fn(() => Promise.resolve('done'))
    const reason = new Error('gone')

    await expect(act({ sink, run, signal: AbortSignal.abort(reason) })).rejects.toBe(reason)

    expect(sink.events).toHaveLength(0)
    expect(run).not.toHaveBeenCalled()
  })

  it('records the outcome of a run its caller stopped waiting for', async () => {
    const sink = new Sink()
    const controller = new AbortController()
    let finish!: (value: string) => void
    const work = act({
      sink,
      signal: controller.signal,
      run: () => new Promise<string>((resolve) => (finish = resolve))
    })
    await jest.advanceTimersByTimeAsync(0)

    controller.abort(new Error('gone'))
    await expect(work).rejects.toThrow('gone')
    finish('done')
    await jest.advanceTimersByTimeAsync(0)

    expect(sink.outcomes()).toStrictEqual(['requested', 'succeeded'])
  })
})
