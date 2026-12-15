/**
 * Tests for `maskRateLimitClient`: what an administrator reads in place of a client.
 *
 * Layer: unit.
 * Goal: an address keeps its network and loses its host part, a subject becomes a short keyed
 * digest that shows no part of the id, and anything unreadable is `unknown`.
 */
import { maskRateLimitClient } from './rate-limit.mask'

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
