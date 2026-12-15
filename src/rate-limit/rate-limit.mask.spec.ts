/**
 * Tests for `maskRateLimitClient`: what an administrator reads in place of a client.
 *
 * Layer: unit.
 * Goal: an address keeps its network and loses its host part, a subject becomes a short keyed
 * digest that shows no part of the id, and anything unreadable is `unknown`.
 */
import { createHash } from 'node:crypto'

import { maskRateLimitClient, rateLimitEntryHandle } from './rate-limit.mask'
import { rateLimitKey } from './rate-limit.key'

it.each([
  ['ip:203.0.113.42', '203.0.113.x'],
  ['203.0.113.42', '203.0.113.x'],
  ['ip:::ffff:203.0.113.42', '203.0.113.x'],
  ['ip:203.0.113.42%eth0', '203.0.113.x'],
  ['ip:2001:db8:12:34::/64', '2001:db8:12:x::/64'],
  ['ip:2001:db8::/64', '2001:db8:0:x::/64'],
  ['2001:db8:12:34:aaaa:bbbb:cccc:dddd', '2001:db8:12:x::/64'],
  ['ip:fe80::1%en0', 'fe80:0:0:x::/64'],
  ['ip:unknown', 'unknown'],
  ['unknown', 'unknown'],
  ['ip:not an address', 'unknown'],
  ['ip:2001:db8::zz/64', 'unknown'],
  ['203.0.113.42ip:', 'unknown'],
  ['/64203.0.113.42', 'unknown'],
  ['', 'unknown']
])('masks %j as %j', (tracker, masked) => {
  expect(maskRateLimitClient(tracker)).toBe(masked)
})

it.each(['u:t1:ab', 'u:t1:0123456789abcdef0123456789abcdef'])(
  'replaces the subject of %j with 12 hexadecimal characters',
  (tracker) => {
    const masked = maskRateLimitClient(tracker)
    expect(masked).toMatch(/^[0-9a-f]{12}$/)
    expect(maskRateLimitClient(tracker)).toBe(masked)
  }
)

it('gives the same id in two tenants two digests', () => {
  expect(maskRateLimitClient('u:t1:alice')).not.toBe(maskRateLimitClient('u:t2:alice'))
})

it('keys the digest per process, so it cannot be computed from the id', async () => {
  let other: typeof maskRateLimitClient = maskRateLimitClient
  await jest.isolateModulesAsync(async () => {
    other = (await import('./rate-limit.mask')).maskRateLimitClient
  })
  expect(other('u:t1:alice')).not.toBe(maskRateLimitClient('u:t1:alice'))
})

describe('rateLimitEntryHandle', () => {
  const key = rateLimitKey('main', '*', 'ip:203.0.113.77')

  it('is not the store key, nor a plain digest of the fields a reader can guess', () => {
    const handle = rateLimitEntryHandle(key)
    expect(handle).toMatch(/^[0-9a-f]{64}$/)
    expect(handle).not.toBe(key)
    expect(handle).not.toBe(createHash('sha256').update(key).digest('hex'))
    expect(handle).not.toBe(createHash('sha256').update('main\0*\0ip:203.0.113.77').digest('hex'))
  })

  it('is stable for one key and differs between keys', () => {
    expect(rateLimitEntryHandle(key)).toBe(rateLimitEntryHandle(key))
    expect(rateLimitEntryHandle(key)).not.toBe(
      rateLimitEntryHandle(rateLimitKey('main', '*', 'ip:203.0.113.78'))
    )
  })

  it('is keyed per process', async () => {
    let other: typeof rateLimitEntryHandle = rateLimitEntryHandle
    await jest.isolateModulesAsync(async () => {
      other = (await import('./rate-limit.mask')).rateLimitEntryHandle
    })
    expect(other(key)).not.toBe(rateLimitEntryHandle(key))
  })
})
