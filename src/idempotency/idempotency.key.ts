/**
 * @fileoverview The pure parts of HTTP idempotency keys: the header's grammar, the storage key and the
 * request fingerprint. No Nest, no I/O.
 * @layer Utility
 */
import { createHash } from 'node:crypto'

/** The deepest body nesting the fingerprint accepts. */
const MAX_BODY_DEPTH = 32

/** 1 to 255 visible ASCII characters: no space, no control character. */
const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/

/** A body the fingerprint cannot represent whole, so it is refused and never hashed truncated. */
export class UnfingerprintableBody extends Error {}

/** A field holding ill-formed UTF-16, which UTF-8 would rewrite and so merge with another field. */
export class IllFormedField extends Error {}

/**
 * The header's value when it is a valid key.
 *
 * @param header - The raw `Idempotency-Key` header value.
 * @returns The key, or `undefined` when it is not a string of 1 to 255 visible ASCII characters.
 */
export function validKey(header: unknown): string | undefined {
  return typeof header === 'string' && KEY_PATTERN.test(header) ? header : undefined
}

/**
 * SHA-256 over length-prefixed fields, so content can never move the boundary between two of them.
 *
 * @param fields - The variable fields, in order.
 * @returns 64 lower-case hexadecimal characters.
 * @throws IllFormedField When a field holds a lone surrogate, which UTF-8 encodes as U+FFFD.
 */
export function digest(fields: readonly string[]): string {
  const hash = createHash('sha256')
  for (const field of fields) {
    if (!field.isWellFormed()) throw new IllFormedField()
    const bytes = Buffer.from(field, 'utf8')
    hash.update(`${bytes.length}:`)
    hash.update(bytes)
  }
  return hash.digest('hex')
}

/**
 * Whether `prototype` is one a body parser gives its output: `Object.prototype`, none, or an empty
 * object that has none, which is what `fast-querystring` (Fastify's urlencoded bodies) builds.
 */
function isParserPrototype(prototype: object | null): boolean {
  if (prototype === Object.prototype || prototype === null) return true
  return Object.getPrototypeOf(prototype) === null && Reflect.ownKeys(prototype).length === 0
}

/** Whether `value` is a body parser's output: never a Buffer, stream, class instance or accessor. */
function isPlain(value: object): value is Record<string, unknown> {
  if (!isParserPrototype(Object.getPrototypeOf(value) as object | null)) return false
  return Object.values(Object.getOwnPropertyDescriptors(value)).every(
    (property) => property.get === undefined && property.set === undefined
  )
}

/** The canonical JSON of one node: sorted keys, no whitespace, `undefined` members dropped. */
function canonical(value: unknown, depth: number): string {
  if (depth > MAX_BODY_DEPTH) throw new UnfingerprintableBody()
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return JSON.stringify(value)
  }
  if (Number.isFinite(value)) return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${Array.from(value as unknown[], (item) => canonical(item ?? null, depth + 1)).join(',')}]`
  }
  if (typeof value === 'object' && isPlain(value)) {
    const fields = new Map(Object.entries(value))
    const members = [...fields.keys()]
      .sort()
      .filter((name) => fields.get(name) !== undefined)
      .map((name) => `${JSON.stringify(name)}:${canonical(fields.get(name), depth + 1)}`)
    return `{${members.join(',')}}`
  }
  throw new UnfingerprintableBody()
}

/**
 * The canonical JSON of a parsed request body.
 *
 * @param body - What the body parser produced; `undefined` is an empty body.
 * @returns The canonical text, `''` for no body.
 * @throws UnfingerprintableBody When the body nests deeper than 32 levels or is not plain JSON data
 *   (a Buffer, a stream, a Map, a class instance, a non-finite number).
 */
export function canonicalBody(body: unknown): string {
  return body === undefined ? '' : canonical(body, 0)
}

/** The request parts a fingerprint covers. */
export interface FingerprintParts {
  readonly method: string
  readonly path: string
  readonly query: string
  readonly body: unknown
}

/**
 * The fingerprint of a request: method, the actual path (route parameters included), the query string
 * and the canonical body.
 *
 * @param parts - The request parts.
 * @returns 64 lower-case hexadecimal characters.
 * @throws UnfingerprintableBody As {@link canonicalBody} does.
 */
export function fingerprint(parts: FingerprintParts): string {
  return digest([parts.method, parts.path, parts.query, canonicalBody(parts.body)])
}
