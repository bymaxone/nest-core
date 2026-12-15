/**
 * Unit tests for what the guard reads off a request.
 *
 * Layer: unit.
 * Goal: exclusion matches whole segments of the path, and the address comes from where asked.
 * Mocks: request shapes.
 */
import { clientAddress, isExcludedPath } from './rate-limit.request'

describe('isExcludedPath', () => {
  it.each([
    ['/docs', true],
    ['/docs/', true],
    ['/docs/a?x=/other', true],
    ['/docs#top', true],
    ['/docsx', false],
    ['/Docs', false],
    ['/a/docs', false]
  ])('reads %s', (url, expected) => {
    expect(isExcludedPath({ url }, ['/docs'])).toBe(expected)
  })

  it('excludes a path under any one prefix, and leaves a path with no slash under "/"', () => {
    expect(isExcludedPath({ url: '/b/c' }, ['/a', '/b'])).toBe(true)
    expect(isExcludedPath({ url: '*' }, ['/'])).toBe(false)
  })

  it('reads originalUrl first, excludes everything under "/" and nothing without a path', () => {
    expect(isExcludedPath({ originalUrl: '/api/docs', url: '/docs' }, ['/api'])).toBe(true)
    expect(isExcludedPath({ url: '/anything' }, ['/'])).toBe(true)
    expect(isExcludedPath({}, ['/'])).toBe(false)
    expect(isExcludedPath({ url: '/a' }, [])).toBe(false)
  })
})

describe('clientAddress', () => {
  const request = { ip: 'proxied', socket: { remoteAddress: 'peer' } }

  it('reads the socket, or the raw socket, or the trusted address', () => {
    expect(clientAddress(request, 'peer')).toBe('peer')
    expect(clientAddress({ raw: { socket: { remoteAddress: 'raw' } } }, 'peer')).toBe('raw')
    expect(clientAddress({ raw: {} }, 'peer')).toBeUndefined()
    expect(clientAddress({}, 'peer')).toBeUndefined()
    expect(clientAddress(request, 'trusted-proxy')).toBe('proxied')
  })
})
