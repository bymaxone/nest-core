/**
 * Unit suite for `endConnectionsOnClose`, over real sockets: a server asked to close must finish
 * closing even when a request was in flight at that moment and the client keeps its connection
 * for a long `keepAliveTimeout` or keeps sending.
 *
 * Layer: unit.
 */
import { createServer, Agent, request } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { connect } from 'node:net'
import type { AddressInfo } from 'node:net'

import { endConnectionsOnClose } from './http-floors.shutdown'

/** Longer than any assertion waits, so a connection that is not closed by the code stays open. */
const LONG_KEEP_ALIVE_MS = 120_000

/** Larger than the socket buffers on both ends, so most of it is still queued when `end()` returns. */
const BIG_BODY_BYTES = 20 * 1024 * 1024

/** How long a close may take before the test calls it hung. */
const CLOSE_DEADLINE_MS = 3_000

interface Gate {
  readonly opened: Promise<void>
  open(): void
}

function gate(): Gate {
  let open = (): void => undefined
  const opened = new Promise<void>((resolve) => {
    open = resolve
  })
  return { opened, open }
}

interface Answer {
  readonly status: number
  readonly body: string
  readonly connection: string | undefined
}

interface Rig {
  readonly server: Server
  readonly port: number
  readonly agent: Agent
  /** Resolves when the request for `/slow` has reached the handler. */
  readonly slowArrived: Promise<void>
  /** Lets `/slow` answer; `/stream` keeps its stream open until it is opened. */
  readonly release: Gate
  /** Lets `/late` answer, apart from the other held answers. */
  readonly late: Gate
  get(path: string): Promise<Answer>
  /** Starts closing and says whether the close finished before the deadline. */
  closeAndWait(): Promise<boolean>
}

function getFrom(port: number, agent: Agent, path: string): Promise<Answer> {
  return new Promise((resolve, reject) => {
    request({ host: '127.0.0.1', port, path, agent }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString(),
          connection: res.headers.connection
        })
      )
    })
      .on('error', reject)
      .end()
  })
}

async function startRig(): Promise<Rig> {
  const release = gate()
  const arrived = gate()
  const late = gate()
  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    if (req.url === '/slow') {
      arrived.open()
      void release.opened.then(() => res.end('x'.repeat(50_000)))
    } else if (req.url === '/stream') {
      arrived.open()
      res.writeHead(200)
      res.write('a')
      void release.opened.then(() => res.end('b'))
    } else if (req.url === '/big') {
      void release.opened.then(() => res.end(Buffer.alloc(BIG_BODY_BYTES, 97)))
    } else if (req.url === '/late') {
      void late.opened.then(() => res.end('late'))
    } else {
      res.end('fast')
    }
  }
  const server = createServer(handler)
  endConnectionsOnClose(server)
  server.keepAliveTimeout = LONG_KEEP_ALIVE_MS
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const agent = new Agent({ keepAlive: true, maxSockets: 1 })
  const get = (path: string): Promise<Answer> => getFrom(port, agent, path)
  const closeAndWait = async (): Promise<boolean> => {
    const closed = new Promise<boolean>((resolve) => server.close(() => resolve(true)))
    let deadline: NodeJS.Timeout | undefined
    const hung = new Promise<boolean>((resolve) => {
      deadline = setTimeout(() => resolve(false), CLOSE_DEADLINE_MS)
    })
    try {
      return await Promise.race([closed, hung])
    } finally {
      clearTimeout(deadline)
    }
  }
  return { server, port, agent, slowArrived: arrived.opened, release, late, get, closeAndWait }
}

describe('endConnectionsOnClose', () => {
  let rig: Rig

  beforeEach(async () => {
    rig = await startRig()
  })

  afterEach(() => {
    rig.release.open()
    rig.late.open()
    rig.agent.destroy()
    rig.server.closeAllConnections()
    rig.server.close()
  })

  it('finishes the close when the in-flight request leaves its connection idle', async () => {
    const answer = rig.get('/slow')
    await rig.slowArrived
    const closing = rig.closeAndWait()
    rig.release.open()
    await answer
    await expect(closing).resolves.toBe(true)
  })

  it('finishes the close while a client keeps sending on its connection', async () => {
    let polling = true
    const poll = (async (): Promise<void> => {
      while (polling) {
        await rig.get('/fast').catch(() => {
          polling = false
        })
      }
    })()
    const answer = rig.get('/slow')
    await rig.slowArrived
    const closing = rig.closeAndWait()
    rig.release.open()
    await answer.catch(() => undefined)
    await expect(closing).resolves.toBe(true)
    polling = false
    await poll
  })

  it('delivers the in-flight answer complete and tells the client the connection ends', async () => {
    const answer = rig.get('/slow')
    await rig.slowArrived
    const closing = rig.closeAndWait()
    rig.release.open()
    const done = await answer
    expect(done.status).toBe(200)
    expect(done.body).toHaveLength(50_000)
    expect(done.connection).toBe('close')
    await closing
  })

  it('does not cut a stream that is open when the close begins', async () => {
    const answer = rig.get('/stream')
    await rig.slowArrived
    const closing = rig.closeAndWait()
    await new Promise((resolve) => setTimeout(resolve, 300))
    await expect(Promise.race([closing, Promise.resolve('pending')])).resolves.toBe('pending')
    rig.release.open()
    const done = await answer
    expect(done.body).toBe('ab')
    await expect(closing).resolves.toBe(true)
  })

  it('keeps the connection alive and open while the server is listening', async () => {
    const connections = new Set<unknown>()
    rig.server.on('connection', (socket) => connections.add(socket))
    const first = await rig.get('/fast')
    const second = await rig.get('/fast')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect([first.connection, second.connection]).toEqual(['keep-alive', 'keep-alive'])
    expect(connections.size).toBe(1)
    expect(rig.server.listening).toBe(true)
    await expect(rig.get('/fast')).resolves.toMatchObject({ body: 'fast' })
  })

  it('answers a request that arrives after the close began, then ends its connection', async () => {
    const socket = connect(rig.port, '127.0.0.1')
    const received: Buffer[] = []
    socket.on('data', (chunk: Buffer) => received.push(chunk))
    const ended = new Promise<void>((resolve) => socket.on('close', () => resolve()))
    socket.write('GET /stream HTTP/1.1\r\nHost: x\r\n\r\n')
    await rig.slowArrived
    const closing = rig.closeAndWait()
    socket.write('GET /fast HTTP/1.1\r\nHost: x\r\n\r\n')
    await new Promise((resolve) => setTimeout(resolve, 100))
    rig.release.open()
    await expect(closing).resolves.toBe(true)
    await ended
    const text = Buffer.concat(received).toString()
    expect(text).toContain('fast')
  })

  it('delivers every answer queued on one connection before ending it', async () => {
    const socket = connect(rig.port, '127.0.0.1')
    const received: Buffer[] = []
    socket.on('data', (chunk: Buffer) => received.push(chunk))
    const ended = new Promise<void>((resolve) => socket.on('close', () => resolve()))
    socket.write('GET /slow HTTP/1.1\r\nHost: x\r\n\r\nGET /late HTTP/1.1\r\nHost: x\r\n\r\n')
    await rig.slowArrived
    await new Promise((resolve) => setTimeout(resolve, 100))
    const closing = rig.closeAndWait()
    rig.release.open()
    await new Promise((resolve) => setTimeout(resolve, 100))
    rig.late.open()
    await expect(closing).resolves.toBe(true)
    await ended
    const text = Buffer.concat(received).toString()
    expect(text).toContain('x'.repeat(50_000))
    expect(text.endsWith('late')).toBe(true)
  })

  it('does not cut a large answer that is still being written when another connection finishes', async () => {
    const reader = connect(rig.port, '127.0.0.1')
    let bytes = 0
    reader.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      reader.pause()
      setTimeout(() => reader.resume(), 1)
    })
    const ended = new Promise<void>((resolve) => reader.on('close', () => resolve()))
    reader.write('GET /big HTTP/1.1\r\nHost: x\r\n\r\n')
    const lateAnswer = rig.get('/late')
    await new Promise((resolve) => setTimeout(resolve, 100))
    const closing = rig.closeAndWait()
    rig.release.open()
    await new Promise((resolve) => setTimeout(resolve, 150))
    rig.late.open()
    await lateAnswer
    await ended
    await closing
    expect(bytes).toBeGreaterThanOrEqual(BIG_BODY_BYTES)
  })

  it('moves the end-of-connection mark to the newest answer when another request queues behind it', async () => {
    const socket = connect(rig.port, '127.0.0.1')
    const received: Buffer[] = []
    socket.on('data', (chunk: Buffer) => received.push(chunk))
    const ended = new Promise<void>((resolve) => socket.on('close', () => resolve()))
    socket.write('GET /slow HTTP/1.1\r\nHost: x\r\n\r\n')
    await rig.slowArrived
    const closing = rig.closeAndWait()
    socket.write('GET /fast HTTP/1.1\r\nHost: x\r\n\r\n')
    await new Promise((resolve) => setTimeout(resolve, 100))
    rig.release.open()
    await expect(closing).resolves.toBe(true)
    await ended
    const text = Buffer.concat(received).toString().toLowerCase()
    expect(text).toContain('x'.repeat(50_000))
    expect(text.endsWith('fast')).toBe(true)
    expect(text.match(/connection: close/g)).toHaveLength(1)
  })

  it('finishes the close when a client keeps its own side open after the last answer', async () => {
    const socket = connect({ port: rig.port, host: '127.0.0.1', allowHalfOpen: true })
    const received: Buffer[] = []
    socket.on('data', (chunk: Buffer) => received.push(chunk))
    const ended = new Promise<void>((resolve) => socket.on('end', () => resolve()))
    socket.write('GET /stream HTTP/1.1\r\nHost: x\r\n\r\n')
    await rig.slowArrived
    const closing = rig.closeAndWait()
    rig.release.open()
    await expect(closing).resolves.toBe(true)
    await ended
    expect(Buffer.concat(received).toString()).toContain('b')
    socket.destroy()
  })
})
