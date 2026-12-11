/**
 * Unit tests for `endConnectionsOnClose` against a hand-built server, request and response.
 *
 * Layer: unit.
 * Goal: either way a response can end — `finish` or `close` — settles what its connection owed, and a
 * connection that owes nothing is not marked when the server is asked to close.
 * Mocks: hand-built server, socket and response objects.
 */
import { EventEmitter } from 'node:events'

import { endConnectionsOnClose } from './http-floors.shutdown'
import type { ClosingServer } from './http-floors.shutdown'

type RequestListener = Parameters<ClosingServer['prependListener']>[1]

/** A server that hands its request listener back, with the floors' wrapping applied to it. */
function wrapped(): { server: ClosingServer & { listening: boolean }; arrive: RequestListener } {
  let arrive: RequestListener = () => undefined
  const server = {
    listening: true,
    close: (): void => undefined,
    prependListener: (_event: 'request', listener: RequestListener): void => {
      arrive = listener
    }
  }
  endConnectionsOnClose(server)
  return { server, arrive }
}

/** A request on its own socket, and a response that records the headers set on it. */
function exchange() {
  const socket = { destroySoon: jest.fn() }
  const response = Object.assign(new EventEmitter(), {
    headersSent: false,
    setHeader: jest.fn(),
    removeHeader: jest.fn()
  })
  return { request: { socket }, response, socket }
}

describe('endConnectionsOnClose, on a hand-built server', () => {
  it.each(['finish', 'close'])(
    'ends the connection when the response only emits %s after the server stopped listening',
    (event) => {
      const { server, arrive } = wrapped()
      const { request, response, socket } = exchange()
      arrive(request, response)
      server.listening = false

      response.emit(event)

      expect(socket.destroySoon).toHaveBeenCalledTimes(1)
    }
  )

  it('marks nothing on close for a connection whose answers are all out', () => {
    const { server, arrive } = wrapped()
    const { request, response } = exchange()
    arrive(request, response)
    response.emit('finish')

    server.close()

    expect(response.setHeader).not.toHaveBeenCalled()
  })
})
