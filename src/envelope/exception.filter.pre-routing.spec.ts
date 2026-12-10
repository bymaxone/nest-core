/**
 * Integration tests for requests refused before routing.
 *
 * Layer: integration.
 * Goal: the body pipeline's and the router's own messages quote the request (a JSON excerpt, a
 * header value, the path), so none of them may reach the envelope, while statuses stay and a
 * refusal raised once a route matched keeps its message, unless a middleware on that route ran the
 * body parser and the adapter copied its text.
 * Mocks: none; a real Express Nest app is driven with supertest.
 */
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  HttpException,
  Injectable,
  MiddlewareConsumer,
  Module,
  NestMiddleware,
  Param,
  ParseIntPipe,
  Post
} from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { createRequire } from 'node:module'
import request from 'supertest'

import { BymaxCoreModule } from '../core.module'

/** The fields `http-errors` puts on a 400 whose message the client may read. */
const EXPOSED_400 = { status: 400, statusCode: 400, expose: true }

/** Rethrows a failure that carries a `type` as a 400, under the failure's own message. */
function rethrow(fields: { statusCode: number; expose?: boolean }): never {
  const failure = Object.assign(new Error('Your card was declined.'), { type: 'card', ...fields })
  throw new BadRequestException(failure.message, { cause: failure })
}

/** Throws a plain 400 before routing, the way a consumer's tenant middleware would. */
@Injectable()
class PlainMiddleware implements NestMiddleware {
  use(): never {
    throw new BadRequestException('tenant header missing')
  }
}

/** Throws a coded 400 before routing. */
@Injectable()
class CodedMiddleware implements NestMiddleware {
  use(): never {
    throw new HttpException({ code: 'TENANT_REQUIRED', message: 'tenant header missing' }, 400)
  }
}

/** Throws a 415 with no body-pipeline cause before routing. */
@Injectable()
class PlainMediaMiddleware implements NestMiddleware {
  use(): never {
    throw new HttpException('tenant media rule', 415)
  }
}

/** Hands Express an `http-errors` shaped 401 that marks its message as not for the client. */
@Injectable()
class HiddenMiddleware implements NestMiddleware {
  use(_request: unknown, _response: unknown, next: (error: unknown) => void): void {
    const hidden = { status: 401, statusCode: 401, expose: false }
    next(Object.assign(new Error('token table lookup'), hidden))
  }
}

/** Hands Express an exposed `http-errors` shaped 400 carrying the application's own text. */
@Injectable()
class ExposedMiddleware implements NestMiddleware {
  use(_request: unknown, _response: unknown, next: (error: unknown) => void): void {
    next(Object.assign(new Error('Missing tenant header'), EXPOSED_400))
  }
}

/** Hands Express an exposed 400 `SyntaxError`, whose text quotes what it parsed. */
@Injectable()
class ExposedSyntaxMiddleware implements NestMiddleware {
  use(_request: unknown, _response: unknown, next: (error: unknown) => void): void {
    next(Object.assign(new SyntaxError('quoted hunter2'), EXPOSED_400))
  }
}

/** Hands Express an exposed 400 `URIError`, whose text quotes what it decoded. */
@Injectable()
class ExposedUriMiddleware implements NestMiddleware {
  use(_request: unknown, _response: unknown, next: (error: unknown) => void): void {
    next(Object.assign(new URIError('quoted hunter2'), EXPOSED_400))
  }
}

/** Hands Express a `SyntaxError` that carries no status, as server code raises one. */
@Injectable()
class ServerSyntaxMiddleware implements NestMiddleware {
  use(_request: unknown, _response: unknown, next: (error: unknown) => void): void {
    next(new SyntaxError('quoted hunter2'))
  }
}

/** The Express the adapter runs, for its real body parser. */
const express = createRequire(require.resolve('@nestjs/platform-express'))('express') as {
  json(options: { limit: number }): NestMiddleware['use']
}

/** Routes whose own refusals happen after the route matched. */
@Controller('p')
class ProbeController {
  @Post('login')
  login(@Body() body: unknown): unknown {
    return body
  }

  @Get('num/:id')
  num(@Param('id', ParseIntPipe) id: number): number {
    return id
  }

  @Get('rethrown')
  rethrown(): never {
    return rethrow({ statusCode: 400 })
  }

  @Get('rethrown-other-status')
  rethrownOtherStatus(): never {
    return rethrow({ statusCode: 402, expose: true })
  }

  @Get('wrapped')
  wrapped(): never {
    const cause = { type: 'charset.unsupported', message: 'x', expose: true, statusCode: 415 }
    throw new HttpException('handler media rule', 415, { cause })
  }

  @Get('typed')
  typed(): never {
    throw Object.assign(new Error('unsupported charset "OWN"'), {
      status: 415,
      expose: true,
      type: 'charset.unsupported'
    })
  }

  @Get('untyped')
  untyped(): never {
    throw Object.assign(new Error('unsupported charset "OWN"'), { status: 415, expose: true })
  }

  @Get('typed-other')
  typedOther(): never {
    throw Object.assign(new Error('own text'), { status: 422, expose: true, type: 'x.y' })
  }

  @Get('non-string-message')
  nonStringMessage(): never {
    throw new HttpException({ message: 42 }, 409)
  }

  @Get('null-response')
  nullResponse(): never {
    throw new HttpException(null as unknown as string, 409) // deliberately the wrong type: the case exercises the runtime refusal
  }

  @Get('number-response')
  numberResponse(): never {
    throw new HttpException(5 as unknown as string, 409) // deliberately the wrong type: the case exercises the runtime refusal
  }

  @Get('no-message')
  noMessage(): never {
    throw new HttpException({ error: 'Conflict' }, 409)
  }

  @Get('unreadable-cause')
  unreadableCause(): never {
    const cause = {
      get type(): never {
        throw new Error('the cause was read')
      }
    }
    throw new ConflictException('already taken', { cause })
  }

  @Get('bad')
  bad(): never {
    throw new BadRequestException('handler says no')
  }
}

/** Module applying the two middlewares to their own paths. */
@Module({ controllers: [ProbeController] })
class ProbeModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(PlainMiddleware).forRoutes('mw-plain')
    consumer.apply(CodedMiddleware).forRoutes('mw-coded')
    consumer.apply(PlainMediaMiddleware).forRoutes('mw-media')
    consumer.apply(HiddenMiddleware).forRoutes('mw-hidden')
    consumer.apply(ExposedMiddleware).forRoutes('mw-exposed')
    consumer.apply(ExposedSyntaxMiddleware).forRoutes('mw-exposed-syntax')
    consumer.apply(ExposedUriMiddleware).forRoutes('mw-exposed-uri')
    consumer.apply(ServerSyntaxMiddleware).forRoutes('mw-server-syntax')
  }
}

describe('refusals before routing', () => {
  let app: INestApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxCoreModule.forRoot(), ProbeModule]
    }).compile()
    app = moduleRef.createNestApplication()
    await app.init()
  })

  afterAll(async () => {
    await app?.close()
  })

  const post = (type: string, body: string): request.Test =>
    request(app.getHttpServer()).post('/p/login').set('content-type', type).send(body)

  it('returns a fixed message for a bare-string JSON body, whatever the body holds', async () => {
    /* A bare string is not JSON, and V8's parse error quotes it whole. */
    const res = await post('application/json', 'hunter2-secret')
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ code: 'BYMAX_BAD_REQUEST', message: 'Malformed request' })
    expect(JSON.stringify(res.body)).not.toContain('hunter2')
  })

  it('does not echo the tail of a password out of a malformed login body', async () => {
    /* V8 quotes about ten characters around the failure, which here is the end of the password. */
    const res = await post('application/json', '{"email":"a@b.c","password":"Pass!","x":}')
    expect(res.status).toBe(400)
    expect(res.body.message).toBe('Malformed request')
    expect(JSON.stringify(res.body)).not.toContain('ass!')
  })

  it('returns a fixed 415 message for an unsupported charset', async () => {
    /* The parser quotes the charset the client sent. */
    const res = await post('application/json; charset=NOPE', '{}')
    expect(res.status).toBe(415)
    expect(res.body).toMatchObject({
      code: 'BYMAX_UNSUPPORTED_MEDIA_TYPE',
      message: 'Unsupported media type'
    })
    expect(JSON.stringify(res.body)).not.toContain('NOPE')
  })

  it('returns a fixed 415 message for an unsupported content encoding', async () => {
    /* The parser quotes the content-encoding the client sent. */
    const res = await request(app.getHttpServer())
      .post('/p/login')
      .set('content-type', 'application/json')
      .set('content-encoding', 'zzz-enc')
      .send('{}')
    expect(res.status).toBe(415)
    expect(res.body.message).toBe('Unsupported media type')
    expect(JSON.stringify(res.body)).not.toContain('zzz-enc')
  })

  it('returns the fixed 413 message for an oversized body', async () => {
    /* Over the 100 kB default limit. */
    const res = await post('application/json', JSON.stringify({ a: 'x'.repeat(200_000) }))
    expect(res.status).toBe(413)
    expect(res.body.message).toBe('Request entity too large')
  })

  it('returns a fixed 400 message for a form nested past the depth limit', async () => {
    /* A `querystring.parse.rangeError`, a typed error that is not a SyntaxError. */
    const res = await post('application/x-www-form-urlencoded', `a${'[b]'.repeat(300)}=1`)
    expect(res.status).toBe(400)
    expect(res.body.message).toBe('Malformed request')
  })

  it('does not echo an undecodable path parameter', async () => {
    /* The router quotes the parameter, which is part of the path. */
    const res = await request(app.getHttpServer()).get('/p/num/%E0%A4%A')
    expect(res.status).toBe(400)
    expect(res.body.message).toBe('Malformed request')
    expect(JSON.stringify(res.body.message)).not.toContain('%E0')
  })

  it('keeps the message of a refusal raised once a route matched', async () => {
    /* A pipe and a handler run with the route set; their text is the application's own. */
    const pipe = await request(app.getHttpServer()).get('/p/num/abc')
    expect(pipe.status).toBe(400)
    expect(pipe.body.message).toContain('numeric string is expected')
    const handler = await request(app.getHttpServer()).get('/p/bad')
    expect(handler.body.message).toBe('handler says no')
  })

  it('replaces the message of a plain 400 a middleware throws, and keeps its status', async () => {
    /* Indistinguishable from the router's mapped SyntaxError, so it fails closed. */
    const res = await request(app.getHttpServer()).get('/mw-plain')
    expect(res.status).toBe(400)
    expect(res.body.message).toBe('Malformed request')
  })

  it('keeps the message of a coded 400 a middleware throws', async () => {
    /* A `code` marks the message as the application's own. */
    const res = await request(app.getHttpServer()).get('/mw-coded')
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ code: 'TENANT_REQUIRED', message: 'tenant header missing' })
  })

  it('keeps the message of a pre-routing 415 that no body-pipeline error caused', async () => {
    /* No `cause`, so the text is the application's own. */
    const res = await request(app.getHttpServer()).get('/mw-media')
    expect(res.status).toBe(415)
    expect(res.body.message).toBe('tenant media rule')
  })

  it('keeps the message of a typed-cause exception raised once a route matched', async () => {
    /* A handler may wrap a parser error of its own; the route is what tells them apart. */
    const res = await request(app.getHttpServer()).get('/p/wrapped')
    expect(res.status).toBe(415)
    expect(res.body.message).toBe('handler media rule')
  })

  it.each([
    ['carries no `expose` flag', 'rethrown'],
    ['names another status', 'rethrown-other-status']
  ])('keeps the message of a rethrown failure whose cause %s', async (_why, path) => {
    /* A `type` and a copied message alone do not make the application's failure a parser one. */
    const res = await request(app.getHttpServer()).get(`/p/${path}`)
    expect(res.status).toBe(400)
    expect(res.body.message).toBe('Your card was declined.')
  })

  it('keeps the message of an exposed 400 a middleware hands on before routing', async () => {
    /* No `type`, and marked for the client by whoever raised it. */
    const res = await request(app.getHttpServer()).get('/mw-exposed')
    expect(res.status).toBe(400)
    expect(res.body.message).toBe('Missing tenant header')
  })

  it.each(['mw-exposed-syntax', 'mw-exposed-uri'])(
    'replaces the message of the exposed parse error from %s',
    async (path) => {
      /* The text quotes the input, whatever the error says about exposing it. */
      const res = await request(app.getHttpServer()).get(`/${path}`)
      expect(res.status).toBe(400)
      expect(res.body.message).toBe('Malformed request')
    }
  )

  it('answers 500 for a SyntaxError with no status, without its text', async () => {
    /* The adapter leaves it unmapped: it is a server fault, not a refusal of the request. */
    const res = await request(app.getHttpServer()).get('/mw-server-syntax')
    expect(res.status).toBe(500)
    expect(JSON.stringify(res.body)).not.toContain('hunter2')
  })

  it('answers the status text for a 4xx a middleware marked as not exposed', async () => {
    /* The adapter builds the exception from the status, so the error's own text stays private. */
    const res = await request(app.getHttpServer()).get('/mw-hidden')
    expect(res.status).toBe(401)
    expect(res.body.message).toBe('Unauthorized')
    expect(JSON.stringify(res.body)).not.toContain('token table')
  })

  it('keys the fixed message on the body-pipeline type, not on the message text', async () => {
    /* The same error text with and without a `type`: only the typed one is a parser refusal. */
    const typed = await request(app.getHttpServer()).get('/p/typed')
    expect(typed.status).toBe(415)
    expect(typed.body.message).toBe('Unsupported media type')
    const untyped = await request(app.getHttpServer()).get('/p/untyped')
    expect(untyped.status).toBe(415)
    expect(untyped.body.message).toBe('unsupported charset "OWN"')
  })

  it('keeps the message of a typed 4xx whose status has no fixed message', async () => {
    /* The table names 400, 413 and 415, the statuses the body pipeline produces. */
    const res = await request(app.getHttpServer()).get('/p/typed-other')
    expect(res.status).toBe(422)
    expect(res.body.message).toBe('own text')
  })

  it('does not read the cause of a status with no fixed message', async () => {
    /* Reading this cause throws, so inspecting it would cost the client the 409 envelope. */
    const res = await request(app.getHttpServer()).get('/p/unreadable-cause')
    expect(res.status).toBe(409)
    expect(res.body.message).toBe('already taken')
  })

  it('falls back to the exception message when the response carries a non-string message', async () => {
    /* Not a refusal before routing: a matched route, a 409, and a `message` that is no string. */
    const res = await request(app.getHttpServer()).get('/p/non-string-message')
    expect(res.status).toBe(409)
    expect(res.body.message).toBe('Http Exception')
  })

  it('falls back to the exception message for a null response and for one without a message', async () => {
    /* Statuses other than 400 reach the message extraction on every route. */
    const nul = await request(app.getHttpServer()).get('/p/null-response')
    expect(nul.status).toBe(409)
    expect(nul.body.message).toBe('Http Exception')
    const num = await request(app.getHttpServer()).get('/p/number-response')
    expect(num.status).toBe(409)
    expect(num.body.message).toBe('Http Exception')
    const none = await request(app.getHttpServer()).get('/p/no-message')
    expect(none.status).toBe(409)
    expect(none.body.message).toBe('Http Exception')
  })
})

/** A route whose body is parsed by a middleware, so it has matched when the parser refuses. */
@Controller('late')
class LateParserController {
  @Post()
  take(): string {
    return 'taken'
  }
}

/** Parses the body of its own route only, with a limit a short body passes. */
@Module({ controllers: [LateParserController] })
class LateParserModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(express.json({ limit: 16 })).forRoutes(LateParserController)
  }
}

describe('a body parser run by a middleware on a matched route', () => {
  let app: INestApplication

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [BymaxCoreModule.forRoot(), LateParserModule]
    }).compile()
    app = moduleRef.createNestApplication({ bodyParser: false })
    await app.init()
  })

  afterAll(async () => {
    await app?.close()
  })

  it.each([
    ['invalid JSON', 'application/json', 'hunter2', 400, 'Malformed request'],
    [
      'an oversized body',
      'application/json',
      '{"a":"xxxxxxxxxxxxxxxx"}',
      413,
      'Request entity too large'
    ],
    ['an unknown charset', 'application/json; charset=NOPE', '{}', 415, 'Unsupported media type']
  ])('returns the fixed message for %s', async (_what, type, body, status, message) => {
    /* The parser's own text quotes the body or the header the client sent. */
    const res = await request(app.getHttpServer())
      .post('/late')
      .set('content-type', type)
      .send(body)
    expect(res.status).toBe(status)
    expect(res.body.message).toBe(message)
  })
})
