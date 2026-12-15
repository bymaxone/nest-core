/**
 * @fileoverview What one request is counted under: who sent it, and the digest of the bucket, the
 * scope and that sender.
 * @layer Utility
 */
import { createHash } from 'node:crypto'

import type { RateLimitSubject } from './rate-limit.types'

/** With the `u` flag a paired surrogate is one code point, so only a lone one matches. */
const LONE_SURROGATE = /\p{Surrogate}/u

/**
 * The subject, copied, when it can be counted by: a string tenant, a non-empty string id, and no
 * lone surrogate in either.
 *
 * @param given - What the identity port answered.
 */
export function readSubject(given: unknown): RateLimitSubject | undefined {
  if (typeof given !== 'object' || given === null) return undefined
  const { tenantId, subjectId } = given as Partial<RateLimitSubject>
  if (typeof tenantId !== 'string' || typeof subjectId !== 'string' || subjectId === '') {
    return undefined
  }
  // `encodeURIComponent` throws on a lone surrogate.
  if (LONE_SURROGATE.test(tenantId) || LONE_SURROGATE.test(subjectId)) return undefined
  return { tenantId, subjectId }
}

/** A signed-in sender. Each field is percent-encoded, so neither can hold the delimiter. */
export function subjectTracker({ tenantId, subjectId }: RateLimitSubject): string {
  return `u:${encodeURIComponent(tenantId)}:${encodeURIComponent(subjectId)}`
}

/** An anonymous sender, by the bucket of its address. */
export function addressTracker(client: string): string {
  return `ip:${client}`
}

/**
 * The store key. The bucket name and the tracker hold no NUL, so the first NUL ends the bucket and
 * the last one starts the tracker, whatever the scope holds.
 *
 * @param bucket - The bucket's name.
 * @param scope - `*`, or the handler the bucket counts apart.
 * @param tracker - The sender.
 * @returns A SHA-256 digest in lowercase hexadecimal.
 */
export function rateLimitKey(bucket: string, scope: string, tracker: string): string {
  return createHash('sha256').update(`${bucket}\0${scope}\0${tracker}`).digest('hex')
}

/** The scope of a `client-route` bucket: the controller and the handler. */
export function routeScope(controller: { name: string }, handler: { name: string }): string {
  return `${controller.name}.${handler.name}`
}
