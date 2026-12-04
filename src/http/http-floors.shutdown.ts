/**
 * @fileoverview Keeps one keep-alive connection from holding the process open once the HTTP server
 * has been asked to close. `server.close()` drops the connections idle at that moment, but a
 * request in flight then hands its connection back to keep-alive after the answer, and Node would
 * hold it for the whole `keepAliveTimeout` (and without end while the client keeps sending). Each
 * connection is ended on its own, once the last answer it owes has been written out.
 * @layer Bootstrap
 */

/** The response methods this module reads. */
interface ClosingResponse {
  readonly headersSent: boolean
  setHeader(name: string, value: string): unknown
  removeHeader(name: string): unknown
  once(event: 'finish' | 'close', listener: () => void): unknown
}

/** The connection of a request: the one thing this module ends. */
interface ClosingSocket {
  destroySoon(): unknown
}

/** The parts of the Node HTTP server this module reads or wraps. */
export interface ClosingServer {
  readonly listening: boolean
  close(...args: never[]): unknown
  prependListener(
    event: 'request',
    listener: (request: { readonly socket: ClosingSocket }, response: ClosingResponse) => void
  ): unknown
}

/** The answers one connection still owes, oldest first, and the one marked to end it. */
interface Connection {
  readonly socket: ClosingSocket
  readonly owed: Set<ClosingResponse>
  newest: ClosingResponse
  marked?: ClosingResponse
}

/**
 * Asks the client to end the connection after the newest answer the connection owes. An older mark
 * is withdrawn while its headers are still unsent, because Node drops the answers queued behind a
 * marked one.
 */
function markNewest(connection: Connection): void {
  const { newest } = connection
  if (connection.marked !== undefined && !connection.marked.headersSent) {
    connection.marked.removeHeader('Connection')
  }
  if (!newest.headersSent) {
    newest.setHeader('Connection', 'close')
    connection.marked = newest
  }
}

/**
 * From the moment the server stops listening, every connection ends once the last answer it owes
 * has been written out: that answer says `Connection: close` when its headers are not yet sent, and
 * the connection is ended after it either way. Answers queued behind one another on one connection
 * are all delivered first, and an answer still streaming keeps its connection until it ends;
 * nothing here cuts a response or touches a connection that owes nothing the server could still
 * answer. While the server is listening nothing changes.
 *
 * @param server - The server, before it listens.
 */
export function endConnectionsOnClose(server: ClosingServer): void {
  const sockets = new WeakMap<object, Connection>()
  const open = new Set<Connection>()
  const close = server.close.bind(server)
  server.close = (...args: never[]): unknown => {
    open.forEach(markNewest)
    return close(...args)
  }
  // First in line, so a handler that answers in the same turn still sees the header.
  server.prependListener('request', (request, response) => {
    const connection = sockets.get(request.socket) ?? {
      socket: request.socket,
      owed: new Set(),
      newest: response
    }
    sockets.set(request.socket, connection)
    connection.owed.add(response)
    connection.newest = response
    open.add(connection)
    if (!server.listening) {
      markNewest(connection)
    }
    const settle = (): void => {
      connection.owed.delete(response)
      if (connection.owed.size > 0) {
        return
      }
      open.delete(connection)
      if (!server.listening) {
        connection.socket.destroySoon()
      }
    }
    response.once('finish', settle)
    response.once('close', settle)
  })
}
