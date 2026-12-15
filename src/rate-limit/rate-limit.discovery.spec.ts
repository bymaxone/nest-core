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
})
