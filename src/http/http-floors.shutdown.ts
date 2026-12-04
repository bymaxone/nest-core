/**
 * @fileoverview Keeps one keep-alive connection from holding the process open once the HTTP server
 * has been asked to close. `server.close()` drops the connections idle at that moment, but a
 * request in flight then hands its connection back to keep-alive after the answer, and Node would
 * hold it for the whole `keepAliveTimeout` (and without end while the client keeps sending).
 * @layer Bootstrap
 */

/** The response methods this module reads. */
interface ClosingResponse {
  readonly headersSent: boolean
  setHeader(name: string, value: string): unknown
  once(event: 'close', listener: () => void): unknown
}

/** The parts of the Node HTTP server this module reads or wraps. */
export interface ClosingServer {
  readonly listening: boolean
  close(...args: never[]): unknown
  closeIdleConnections(): void
  prependListener(
    event: 'request',
    listener: (request: unknown, response: ClosingResponse) => void
  ): unknown
}

/** Asks the client to end the connection after this answer, when the headers can still say so. */
function endAfterAnswer(response: ClosingResponse): void {
  if (!response.headersSent) {
    response.setHeader('Connection', 'close')
  }
}

/**
 * From the moment the server stops listening, every answer ends its connection: an answer whose
 * headers are not yet sent says `Connection: close`, and any connection a finished answer leaves
 * idle is closed on the next turn of the event loop. An answer already streaming keeps its
 * connection until it ends; nothing here cuts a response. While the server is listening nothing
 * changes.
 *
 * @param server - The server, before it listens.
 */
export function endConnectionsOnClose(server: ClosingServer): void {
  const pending = new Set<ClosingResponse>()
  const close = server.close.bind(server)
  server.close = (...args: never[]): unknown => {
    pending.forEach(endAfterAnswer)
    return close(...args)
  }
  // First in line, so a handler that answers in the same turn still sees the header.
  server.prependListener('request', (_request, response) => {
    if (!server.listening) {
      endAfterAnswer(response)
    }
    pending.add(response)
    response.once('close', () => {
      pending.delete(response)
      if (!server.listening) {
        setImmediate(() => {
          server.closeIdleConnections()
        })
      }
    })
  })
}
