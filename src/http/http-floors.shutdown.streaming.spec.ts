/**
 * Integration test for the shutdown behaviour `applyHttpFloors` installs, for an answer that is
 * already streaming when the application is closed: its headers are out, so the platform cannot
 * ask the client to end the connection, and the connection would go back to keep-alive for the
 * whole keep-alive timeout. A Nest release that shortens the server's keep-alive timeout while the
 * application closes bounds that wait, except under `return503OnClosing`, where it does not; a
 * release without that step leaves the wait in every configuration. Each case runs with the
 * options that decide this, so a connection ends after the answer whichever of them applies.
 * Real Express application, real sockets.
 *
 * Layer: integration.
 */
import { Controller, Get, Module, Res } from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import type { Response } from 'express'
import { Agent, request } from 'node:http'
import type { AddressInfo } from 'node:net'

import { BymaxCoreModule } from '../core.module'
import { applyHttpFloors } from './http-floors'

const LONG_KEEP_ALIVE_MS = 120_000
const CLOSE_DEADLINE_MS = 3_000

let arrive = (): void => undefined
let leave = (): void => undefined

/** Sends its headers and a first chunk, then holds the rest until the test lets it go. */
@Controller('p')
class StreamingController {
  @Get('stream')
  async stream(@Res() res: Response): Promise<void> {
    res.write('first,')
    arrive()
    await new Promise<void>((resolve) => (leave = resolve))
    res.end('last')
  }
}

@Module({ controllers: [StreamingController] })
class StreamingModule {}

describe('applyHttpFloors, shutdown of an answer already streaming', () => {
  let app: INestApplication
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })

  afterEach(() => {
    leave()
    agent.destroy()
  })

  it.each([
    ['forceCloseConnections: false', { forceCloseConnections: false }],
    [
      'forceCloseConnections: false, return503OnClosing: true',
      { forceCloseConnections: false, return503OnClosing: true }
    ]
  ])(
    'finishes closing the application once the streaming answer ends, whatever the keep-alive timeout, with %s',
    async (_options, applicationOptions) => {
      const moduleRef = await Test.createTestingModule({
        imports: [BymaxCoreModule.forRoot(), StreamingModule]
      }).compile()
      app = moduleRef.createNestApplication(applicationOptions)
      await applyHttpFloors(app, { keepAliveTimeoutMs: LONG_KEEP_ALIVE_MS })
      await app.listen(0, '127.0.0.1')
      const port = (app.getHttpServer().address() as AddressInfo).port
      const inFlight = new Promise<void>((resolve) => (arrive = resolve))
      const answer = new Promise<string>((resolve, reject) => {
        request({ host: '127.0.0.1', port, path: '/p/stream', agent }, (res) => {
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
      /* Nest runs its shutdown hooks before it closes the server; the answer must straddle that close. */
      while (app.getHttpServer().listening) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      leave()
      await expect(answer).resolves.toBe('first,last')
      await expect(Promise.race([closing, hung])).resolves.toBe(true)
      clearTimeout(deadline)
    }
  )
})
