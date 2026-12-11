/**
 * Integration test for what a client that goes away leaves running around the handler timeout.
 *
 * Layer: integration.
 * Goal: when the client disconnects before the bound, an interceptor that encloses the handler timeout
 * finalizes, whether the handler returns an Observable or a promise that never settles; an
 * Observable handler is also unsubscribed. A promise cannot be cancelled, so nothing is claimed
 * about it beyond the enclosing interceptor. Nest's router unsubscribes the chain, so no enclosing
 * `finalize` is left waiting.
 * Mocks: none; a real application on a loopback port, with a global interceptor outside the bound.
 */
import { Controller, Module, Post } from '@nestjs/common'
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { Server } from 'node:http'
import { request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { finalize, Observable } from 'rxjs'

import { BymaxCoreModule } from '../core.module'

/** What the interceptor outside the bound and the handler saw end. */
const ended = { enclosing: false, handler: false }

/** Set once a handler is running, which is when a disconnect has something to end. */
let running = false

/** A global interceptor, registered ahead of the handler timeout, that records its own teardown. */
class Enclosing implements NestInterceptor {
  intercept(_context: ExecutionContext, next: CallHandler): Observable<unknown> {
    return next.handle().pipe(
      finalize(() => {
        ended.enclosing = true
      })
    )
  }
}

@Controller('gone')
class GoneController {
  @Post('hang')
  hang(): Observable<unknown> {
    return new Observable(() => {
      running = true
      return () => {
        ended.handler = true
      }
    })
  }
}

@Controller('gone-promise')
class GonePromiseController {
  @Post('hang')
  hang(): Promise<unknown> {
    running = true
    return new Promise(() => undefined)
  }
}

@Module({ controllers: [GoneController, GonePromiseController] })
class GoneModule {}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Waits for a condition, bounded so that one that never holds fails at the assertion after it. */
const until = async (holds: () => boolean): Promise<void> => {
  const limit = Date.now() + 2_000
  while (!holds() && Date.now() < limit) await sleep(10)
}

describe('handler timeout, a client that disconnects before the bound', () => {
  /**
   * The bound is longer than the test may run, so only the disconnect can end either side.
   */
  it('runs the teardown of the handler and the finalize of an interceptor outside the bound', async () => {
    const ref = await Test.createTestingModule({
      imports: [
        BymaxCoreModule.forRoot({ handlerTimeout: { enabled: true, timeoutMs: 60_000 } }),
        GoneModule
      ]
    }).compile()
    const app = ref.createNestApplication()
    app.useGlobalInterceptors(new Enclosing())
    await app.init()
    await app.listen(0, '127.0.0.1')
    try {
      const { port } = (app.getHttpServer() as Server).address() as AddressInfo
      const req = httpRequest({ port, host: '127.0.0.1', path: '/gone/hang', method: 'POST' })
      req.on('error', () => undefined)
      req.end()
      await until(() => running)
      expect(ended).toEqual({ enclosing: false, handler: false })
      req.destroy()
      await until(() => ended.enclosing && ended.handler)
      expect(ended).toEqual({ enclosing: true, handler: true })
    } finally {
      await app.close()
    }
  })

  /**
   * A promise that never settles is released by the disconnect too, under a bound longer than the
   * test may run.
   */
  it('finalizes an interceptor outside the bound when a promise handler that never settles loses its client', async () => {
    ended.enclosing = false
    running = false
    const ref = await Test.createTestingModule({
      imports: [
        BymaxCoreModule.forRoot({ handlerTimeout: { enabled: true, timeoutMs: 60_000 } }),
        GoneModule
      ]
    }).compile()
    const app = ref.createNestApplication()
    app.useGlobalInterceptors(new Enclosing())
    await app.init()
    await app.listen(0, '127.0.0.1')
    try {
      const { port } = (app.getHttpServer() as Server).address() as AddressInfo
      const req = httpRequest({
        port,
        host: '127.0.0.1',
        path: '/gone-promise/hang',
        method: 'POST'
      })
      req.on('error', () => undefined)
      req.end()
      await until(() => running)
      expect(ended.enclosing).toBe(false)
      req.destroy()
      await until(() => ended.enclosing)
      expect(ended.enclosing).toBe(true)
    } finally {
      await app.close()
    }
  })
})
