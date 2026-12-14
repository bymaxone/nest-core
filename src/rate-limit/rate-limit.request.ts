/**
 * @fileoverview What the guard reads off a request, on Express and on Fastify: the path it arrived
 * on and the client's address.
 * @layer Utility
 */
import type { RequestShape } from '../timing/request-info.accessor'
import { withoutTrailingSlash } from './rate-limit.options'
import type { RateLimitClientIpSource } from './rate-limit.types'

/** The members read, all optional: the adapters differ. */
export type LimitedRequest = RequestShape & {
  originalUrl?: string
  url?: string
  ip?: string
  socket?: { remoteAddress?: string }
  raw?: { socket?: { remoteAddress?: string } }
}

/**
 * Whether the path the request arrived on is under an excluded prefix, on whole segments.
 *
 * @param request - The request.
 * @param prefixes - The excluded prefixes, without a trailing slash.
 */
export function isExcludedPath(request: LimitedRequest, prefixes: readonly string[]): boolean {
  if (prefixes.length === 0) return false
  // `originalUrl` keeps the mount prefix Express takes off `url`.
  const url: unknown = request.originalUrl ?? request.url
  if (typeof url !== 'string') return false
  const path = withoutTrailingSlash(url.split(/[?#]/, 1)[0] as string)
  return prefixes.some((prefix) =>
    prefix === '/' ? path.startsWith('/') : path === prefix || path.startsWith(`${prefix}/`)
  )
}

/**
 * The client's address: the socket's peer, or what the adapter resolved from the proxy headers it
 * trusts.
 */
export function clientAddress(request: LimitedRequest, source: RateLimitClientIpSource): unknown {
  if (source === 'trusted-proxy') return request.ip
  return request.socket?.remoteAddress ?? request.raw?.socket?.remoteAddress
}
