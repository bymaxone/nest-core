/**
 * @fileoverview What an anonymous client is counted as: its IPv4 address, or the /64 network of its
 * IPv6 address, since one subscriber holds a whole /64 and can use any address in it.
 * @layer Utility
 */
import { isIPv4, isIPv6 } from 'node:net'

/** The bucket of an address that cannot be read. Every such client shares it. */
export const UNKNOWN_CLIENT = 'unknown'

/** The groups written on one side of a `::`, none for an empty or absent side. */
function wordsOf(side = ''): readonly string[] {
  return side.split(':').filter(Boolean)
}

/** The eight groups of an IPv6 address, lowercase and without leading zeros. */
function groupsOf(address: string): readonly string[] {
  // The URL parser writes the canonical form, with an embedded IPv4 address as two groups.
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1)
  const [head, tail] = canonical.split('::')
  // Without `::` the head holds all eight groups and nothing is filled in.
  const before = wordsOf(head)
  const after = wordsOf(tail)
  return [...before, ...Array<string>(8 - before.length - after.length).fill('0'), ...after]
}

/** The dotted form of an IPv4-mapped address (`::ffff:0:0/96`), or `undefined`. */
function mappedIPv4(groups: readonly string[]): string | undefined {
  if (groups.slice(0, 5).some((group) => group !== '0') || groups[5] !== 'ffff') return undefined
  return groups
    .slice(6)
    .map((group) => Number.parseInt(group, 16))
    .flatMap((value) => [value >> 8, value & 0xff])
    .join('.')
}

/**
 * @param address - The client's address, as the socket or the adapter gives it.
 * @returns An IPv4 address, an IPv6 /64 such as `2001:db8:0:0::/64`, or {@link UNKNOWN_CLIENT}.
 */
export function clientBucket(address: unknown): string {
  if (typeof address !== 'string') return UNKNOWN_CLIENT
  const [bare] = address.split('%') as [string]
  if (isIPv4(bare)) return bare
  if (!isIPv6(bare)) return UNKNOWN_CLIENT
  const groups = groupsOf(bare)
  return mappedIPv4(groups) ?? `${groups.slice(0, 4).join(':')}::/64`
}
