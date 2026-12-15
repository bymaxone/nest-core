/**
 * Unit tests for `handlersByBucket`.
 *
 * Layer: unit.
 * Goal: a bucket lists the counted handlers that name it, once each, sorted and bounded.
 * Mocks: a discovery service that answers the controllers a test gives it.
 */
import type { DiscoveryService } from '@nestjs/core'

import { RateLimit } from './rate-limit.decorators'
import { handlersByBucket } from './rate-limit.discovery'
import { RATE_LIMIT_SKIP_METADATA } from './rate-limit.skip'

/** A discovery service over these controller classes. */
function discoveryOf(...controllers: Function[]): DiscoveryService {
  const wrappers = controllers.map((metatype) => ({ metatype }))
  return { getControllers: () => wrappers } as object as DiscoveryService
}

/** A controller class with `count` route handlers, all in the bucket `wide`. */
function controllerWith(count: number): Function {
  class Wide {}
  for (let index = 0; index < count; index += 1) {
    const handler = { [`h${index}`]: (): void => undefined }[`h${index}`]!
    Reflect.defineMetadata('method', 0, handler)
    Object.defineProperty(Wide.prototype, `h${index}`, { value: handler })
  }
  RateLimit('wide')(Wide)
  return Wide
}

/** A route handler named `name`, set on the prototype of `owner`. */
function routeOn(owner: Function, name: string): Function {
  const handler = { [name]: (): void => undefined }[name]!
  Reflect.defineMetadata('method', 0, handler)
  Object.defineProperty(owner.prototype, name, { value: handler })
  return handler
}

describe('handlersByBucket', () => {
  it('lists a controller registered twice once', () => {
    const controller = controllerWith(1)
    expect(handlersByBucket(discoveryOf(controller, controller)).get('wide')).toStrictEqual([
      'Wide.h0'
    ])
  })

  it('lists at most 500 handlers of a bucket, the first in order', () => {
    const listed = handlersByBucket(discoveryOf(controllerWith(501))).get('wide')
    expect(listed).toHaveLength(500)
    expect(listed?.[0]).toBe('Wide.h0')
    expect(listed).toContain('Wide.h98')
    expect(listed).not.toContain('Wide.h99')
    expect([...(listed ?? [])]).toStrictEqual([...(listed ?? [])].sort())
    expect(Object.isFrozen(listed)).toBe(true)
  })

  it('names only buckets some counted handler names', () => {
    class Mixed {}
    routeOn(Mixed, 'counted')
    Reflect.defineMetadata(RATE_LIMIT_SKIP_METADATA, true, routeOn(Mixed, 'skipped'))
    RateLimit('wide')(Mixed)
    class Open {}
    routeOn(Open, 'plain')

    const listed = handlersByBucket(discoveryOf(Mixed, Open))
    expect([...listed.keys()]).toStrictEqual(['wide'])
    expect(listed.get('wide')).toStrictEqual(['Mixed.counted'])
  })
})
