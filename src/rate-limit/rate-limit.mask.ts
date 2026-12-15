/**
 * @fileoverview What a rate limited client is shown as: an address without its host part, or a
 * keyed digest of a signed-in subject.
 * @layer Utility
 */
import { createHmac, randomBytes } from 'node:crypto'
import { isIPv4 } from 'node:net'

import { clientBucket, UNKNOWN_CLIENT } from './rate-limit.client'

/** Minted per process, so a digest cannot be computed from an id and only correlates reads. */
const SUBJECT_KEY = randomBytes(32)

/** How many hexadecimal characters of the digest are shown. */
const DIGEST_CHARACTERS = 12

/**
 * @param tracker - What a request was counted as: `u:<tenant>:<subject>`, `ip:<client>`, or a bare
 *   address.
 * @returns `203.0.113.x`, `2001:db8:12:x::/64`, 12 hexadecimal characters for a subject, or
 *   `unknown`. The digest is stable for one process and says nothing about the id.
 */
export function maskRateLimitClient(tracker: string): string {
  if (tracker.startsWith('u:')) {
    const digest = createHmac('sha256', SUBJECT_KEY).update(tracker).digest('hex')
    return digest.slice(0, DIGEST_CHARACTERS)
  }
  const address = tracker.replace(/^ip:/, '').replace(/\/64$/, '')
  const client = clientBucket(address)
  if (client === UNKNOWN_CLIENT) return UNKNOWN_CLIENT
  if (isIPv4(client)) return `${client.slice(0, client.lastIndexOf('.'))}.x`
  const [first, second, third] = client.split(':')
  return `${first}:${second}:${third}:x::/64`
}

/**
 * What a read shows of a store key: a keyed digest, so it correlates one client's reads but cannot
 * be recomputed from a bucket name and a guessed address.
 *
 * @param key - The digest the store receives.
 * @returns 64 lowercase hexadecimal characters, stable for one process.
 */
export function rateLimitEntryHandle(key: string): string {
  return createHmac('sha256', SUBJECT_KEY).update(`entry\0${key}`).digest('hex')
}
