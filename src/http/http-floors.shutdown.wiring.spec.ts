/**
 * Integration test for the shutdown behaviour `applyHttpFloors` installs: a Nest application
 * closed while a request is in flight must finish closing although its keep-alive timeout is far
 * longer than the test waits. Real Express application, real sockets.
 *
 * Layer: integration.
 */
import { Controller, Get, Module } from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { Agent, request } from 'node:http'
import type { AddressInfo } from 'node:net'

import { BymaxCoreModule } from '../core.module'
import { applyHttpFloors } from './http-floors'

const LONG_KEEP_ALIVE_MS = 120_000
const CLOSE_DEADLINE_MS = 3_000

let arrive = (): void => undefined
let leave = (): void => undefined
const arrived = (): Promise<void> => new Promise((resolve) => (arrive = resolve))
const released = new Promise<void>((resolve) => (leave = resolve))

/** Holds the request open until the test lets it go. */
@Controller('p')
class SlowController {
  @Get('slow')
  async slow(): Promise<string> {
    arrive()
    await released
    return 'done'
  }
}

@Module({ controllers: [SlowController] })
class SlowModule {}

describe('applyHttpFloors, shutdown', () => {
  let app: INestApplication
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })

  afterEach(() => {
    leave()
    agent.destroy()
  })

  it('finishes closing the application while a request is in flight, whatever the keep-alive timeout', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxCoreModule.forRoot(), SlowModule]
    }).compile()
    app = moduleRef.createNestApplication({ forceCloseConnections: false })
    await applyHttpFloors(app, { keepAliveTimeoutMs: LONG_KEEP_ALIVE_MS })
    await app.listen(0, '127.0.0.1')
    const port = (app.getHttpServer().address() as AddressInfo).port
    const inFlight = arrived()
    const answer = new Promise<string>((resolve, reject) => {
      request({ host: '127.0.0.1', port, path: '/p/slow', agent }, (res) => {
        let body = ''
        res.on('data', (chunk: Buffer) => (body += chunk.toString()))
        res.on('end', () => resolve(body))
      })
        .on('error', reject)
        .end()
    })
    await inFlight
    let deadline: NodeJS.Timeout | undefined
    const closing = app.close().then(() => true)
    const hung = new Promise<boolean>((resolve) => {
      deadline = setTimeout(() => resolve(false), CLOSE_DEADLINE_MS)
    })
    /* Nest runs its shutdown hooks before it closes the server; the request must straddle that close. */
    while (app.getHttpServer().listening) {
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    leave()
    await expect(answer).resolves.toBe('done')
    await expect(Promise.race([closing, hung])).resolves.toBe(true)
    clearTimeout(deadline)
  })
})
