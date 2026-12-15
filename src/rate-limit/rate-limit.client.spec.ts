/**
 * Unit tests for `clientBucket`.
 *
 * Layer: unit.
 * Goal: an IPv4 address counts alone and an IPv6 address counts with its /64.
 * Mocks: none.
 */
import { clientBucket, UNKNOWN_CLIENT } from './rate-limit.client'

describe('clientBucket', () => {
  it.each([
    ['203.0.113.9', '203.0.113.9'],
    ['::ffff:203.0.113.9', '203.0.113.9'],
    ['0:0:0:0:0:ffff:cb00:7109', '203.0.113.9'],
    ['2001:0DB8:0:1:a:b:c:d', '2001:db8:0:1::/64'],
    ['2001:db8:0:1::2', '2001:db8:0:1::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['fe80::1%en0', 'fe80:0:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['::', '0:0:0:0::/64'],
    ['1::', '1:0:0:0::/64'],
    ['1::4:5:6:7:8', '1:0:0:4::/64'],
    ['2001:db8::ffff:cb00:7109', '2001:db8:0:0::/64'],
    ['1:2:3:4:5:6:7:8', '1:2:3:4::/64']
  ])('counts %s as %s', (address, expected) => {
    expect(clientBucket(address)).toBe(expected)
  })

  it.each([undefined, null, 4, '', 'localhost', '203.0.113.9:80'])(
    'counts %s with every other unreadable address',
    (address) => {
      expect(clientBucket(address)).toBe(UNKNOWN_CLIENT)
    }
  )
})
