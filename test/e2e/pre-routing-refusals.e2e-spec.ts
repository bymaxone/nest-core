/**
 * End-to-end suite: the envelope of a request the adapter refuses.
 *
 * Layer: e2e.
 * Goal: invalid JSON, an oversized body, an unknown charset and an undecodable path each keep their
 * status and answer a fixed message, with nothing of what the client sent in it, whether the body
 * is parsed before routing or by a middleware on the matched route.
 * Mocks: none; real Express Nest applications are driven with supertest.
 */
import { Controller, Get, Module, Post } from '@nestjs/common'
import type { INestApplication, MiddlewareConsumer, NestMiddleware } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { createRequire } from 'node:module'
import request from 'supertest'

import { BymaxCoreModule } from '@bymax-one/nest-core'

/** The Express the adapter runs, for its real body parser. */
const express = createRequire(require.resolve('@nestjs/platform-express'))('express') as {
  json(): NestMiddleware['use']
}

/** The routes the refused requests address. */
@Controller('p')
class RefusedController {
  @Post()
  take(): string {
    return 'taken'
  }

  /** The parameter is what the router fails to decode; nothing reads it. */
  @Get(':id')
  one(): string {
    return 'taken'
  }
}

@Module({ controllers: [RefusedController] })
class DefaultParserModule {}

/** Parses the body on the matched route; the application's own parser is switched off. */
@Module({ controllers: [RefusedController] })
class MiddlewareParserModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(express.json()).forRoutes(RefusedController)
  }
}

const REFUSED_BODIES = [
  ['invalid JSON', 'application/json', 'hunter2', 400, 'BYMAX_BAD_REQUEST', 'Malformed request'],
  [
    'an oversized body',
    'application/json',
    JSON.stringify({ a: 'x'.repeat(200_000) }),
    413,
    'BYMAX_PAYLOAD_TOO_LARGE',
    'Request entity too large'
  ],
  [
    'an unknown charset',
    'application/json; charset=hunter2',
    '{}',
    415,
    'BYMAX_UNSUPPORTED_MEDIA_TYPE',
    'Unsupported media type'
  ]
] as const

describe.each([
  ['the application parser', DefaultParserModule, true],
  ['a middleware parser', MiddlewareParserModule, false]
])('a request refused by %s', (_where, module, bodyParser) => {
  let app: INestApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxCoreModule.forRoot(), module]
    }).compile()
    app = moduleRef.createNestApplication({ bodyParser })
    await app.init()
  })

  afterAll(async () => {
    await app?.close()
  })

  it.each(REFUSED_BODIES)(
    'answers the envelope with a fixed message for %s',
    async (_what, type, body, status, code, message) => {
      /* The parser's own text quotes the body or the header. */
      const res = await request(app.getHttpServer()).post('/p').set('content-type', type).send(body)
      expect(res.status).toBe(status)
      expect(res.body).toMatchObject({ statusCode: status, code, message, path: '/p' })
      expect(JSON.stringify(res.body)).not.toContain('hunter2')
    }
  )

  it('answers an undecodable path with a fixed 400 message', async () => {
    /* The router's own text quotes the path parameter. */
    const res = await request(app.getHttpServer()).get('/p/%E0%A4%A')
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ code: 'BYMAX_BAD_REQUEST', message: 'Malformed request' })
    expect(res.body.message).not.toContain('%E0')
  })
})
