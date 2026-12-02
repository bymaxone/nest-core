/**
 * @fileoverview An own copy of what a host hands over, taken where a throw from the host can be
 * attributed, so nothing read from the copy afterwards runs host code.
 * @layer Utility
 */
import { types } from 'node:util'

/** The longest list copied: a proxy can answer any length. */
const MAX_LENGTH = 100_000

/** The most work one copy does, whatever the shape of what it copies. */
const MAX_WORK = 1_000_000

/** How deep a value is copied before it is refused as a cycle in all but name. */
const MAX_DEPTH = 64

/** The work a copy may still do, for each `done`: every list item and every key counts one. */
const budgets = new WeakMap<Map<object, unknown>, { left: number }>()

/** Counts `units` of work against the copy that `done` belongs to, refusing it past the limit. */
function spend(done: Map<object, unknown>, units: number): void {
  const budget = budgets.get(done) ?? { left: MAX_WORK }
  budgets.set(done, budget)
  budget.left -= units
  if (budget.left < 0) throw new RangeError('A value is too large')
}

/** The copies that were made of a proxy, so a copy of one is still judged as one. */
const proxies = new WeakSet<object>()

/** Whether `copy` is the copy of a proxy, which is not a record the host's own keys speak for. */
export function copiedFromProxy(copy: object): boolean {
  return proxies.has(copy)
}

/**
 * The names leading to the first node of `copy` that was made from a proxy, at any depth, or `undefined`
 * when there is none. Only what {@link ownCopy} made is entered: an object it kept as given is not a
 * plain object or a list, and is left unread. A shared node is visited once.
 */
export function proxyPathIn(copy: unknown, seen: Set<object> = new Set()): string[] | undefined {
  if (typeof copy !== 'object' || copy === null || seen.has(copy)) return undefined
  seen.add(copy)
  if (proxies.has(copy)) return []
  if (!Array.isArray(copy) && !isPlain(Reflect.getPrototypeOf(copy))) return undefined
  const keys = Reflect.ownKeys(copy)
  for (let at = 0; at !== keys.length; at += 1) {
    const key = keys[at] as PropertyKey
    const below = proxyPathIn((copy as Record<PropertyKey, unknown>)[key], seen)
    if (below !== undefined) return [String(key), ...below]
  }
  return undefined
}

/** The copies made under the refusal, apart from the ones made without it, for each `done`. */
const strictCaches = new WeakMap<Map<object, unknown>, Map<object, unknown>>()

/** The map of copies made under the refusal that goes with `done`. */
function strictCache(done: Map<object, unknown>): Map<object, unknown> {
  const found = strictCaches.get(done) ?? new Map<object, unknown>()
  strictCaches.set(done, found)
  return found
}

/**
 * A plain list built by index, not by `map`, which would build what the list's species names. A real
 * list has an integer length from 0 up; anything else is a proxy, and a list it gives out as empty
 * would read as no security at all.
 */
function copyList(
  value: readonly unknown[],
  depth: number,
  inside: readonly object[],
  done: Map<object, unknown>,
  strict: boolean
): unknown[] {
  const items: unknown[] = []
  const length = value.length as unknown
  if (!Number.isInteger(length) || (length as number) < 0 || (length as number) > MAX_LENGTH) {
    throw new RangeError('A list is too long')
  }
  const count = length as number
  spend(done, count)
  for (let index = 0; index < count; index += 1) {
    // A hole is refused, not copied as `undefined`, which a document would serve as `null`.
    if (!Object.hasOwn(value, index)) throw new RangeError('A list has a hole')
    items[index] = ownCopy(Reflect.get(value, index), depth + 1, inside, done, strict)
  }
  return items
}

/**
 * The own properties of `value` copied, enumerable or not and every one enumerable in the copy, so the
 * copy is seen whole by `Object.keys`. Defined, not assigned, so a key such as `__proto__` stays an own
 * property.
 */
function copyProperties(
  value: object,
  depth: number,
  inside: readonly object[],
  done: Map<object, unknown>,
  strict: boolean
): Record<PropertyKey, unknown> {
  // A strict copy has no prototype, so a name planted on `Object.prototype` is not one of its names.
  const blank: unknown = strict ? Object.create(null) : {}
  const copy = blank as Record<PropertyKey, unknown>
  const keys = Reflect.ownKeys(value)
  spend(done, keys.length)
  for (let at = 0; at < keys.length; at += 1) {
    const key = keys[at] as PropertyKey
    // A name a proxy lists but holds no property under is refused, not dropped.
    if (Reflect.getOwnPropertyDescriptor(value, key) === undefined) {
      throw new RangeError('A proxy lists a name it holds no property under')
    }
    const held: unknown = Reflect.get(value, key)
    const inner = ownCopy(
      held,
      depth + 1,
      inside,
      done,
      strict || (key === 'security' && Array.isArray(held))
    )
    const descriptor = {
      __proto__: null,
      value: inner,
      enumerable: true,
      writable: true,
      configurable: true
    }
    Object.defineProperty(copy, key, descriptor)
  }
  return copy
}

/**
 * A copy already made of `value`, if any. One snapshot of the host object serves both kinds of copy: a
 * copy made without the refusal is judged again, as data, where the refusal applies, and one made under
 * it serves where it does not. So the host is read once, whatever order a shared object is reached in.
 */
function reuse(
  value: object,
  depth: number,
  open: readonly object[],
  done: Map<object, unknown>,
  strict: boolean
): unknown {
  const made = (strict ? strictCache(done) : done).get(value)
  if (made !== undefined) return made
  const other = strict ? done.get(value) : strictCache(done).get(value)
  return strict ? ownCopy(other, depth, open, done, true) : other
}

/**
 * Whether `prototype` is the root of this realm's objects, or none: only by identity, since no check of a
 * prototype a host made can be trusted (it can be forged, or be a proxy whose traps answer anything).
 */
function isPlain(prototype: unknown): boolean {
  return prototype === Object.prototype || prototype === null
}

/** Whether `value` is one of `open`, read by index so a replaced `includes` is not asked. */
function isOpen(open: readonly object[], value: object): boolean {
  const count = open.length
  let at = 0
  while (at !== count) {
    if (open[at] === value) return true
    at += 1
  }
  return false
}

/** `open` with `value` after it, built by index so a replaced iterator or `concat` is not asked. */
function withLast(open: readonly object[], value: object): object[] {
  const longer: object[] = []
  const count = open.length
  let at = 0
  while (at !== count) {
    longer[at] = open[at] as object
    at += 1
  }
  longer[count] = value
  return longer
}

/**
 * An own copy of the plain objects and lists in `value`, at every depth, with every own property of an object (a non-enumerable one included, made enumerable), so nothing read from the
 * copy runs host code. Anything else (a number, a string, a `Date`, a function) is kept as it is.
 *
 * @param value - What the host handed over.
 * @param depth - How deep the copy is; callers leave it at its start.
 * @param open - The objects being copied above this one, to tell a cycle from a shared object.
 * @param done - The copies already made in this call, so an object reached twice is copied once
 *   and the copy is shared as the original was.
 * @param strict - Whether a proxy, an object that is not plain, and a function or symbol below the root are
 *   refused instead of copied or kept; it holds for the items of a `security` list, where an empty requirement is anonymous access.
 * @returns The copy.
 * @throws RangeError When `value` holds itself, is deeper than {@link MAX_DEPTH}, holds a list that is
 *   too long or more than {@link MAX_WORK} values, or, if `strict`, is or holds a proxy or an object that
 *   is not plain, or holds a function or symbol.
 */
export function ownCopy(
  value: unknown,
  depth = 0,
  open: readonly object[] = [],
  done: Map<object, unknown> = new Map(),
  strict = false
): unknown {
  if (typeof value !== 'object' || value === null) {
    // Where the copy is strict, nothing that cannot be cloned is kept: a method (a `toJSON` among them)
    // would change what the document serializes after the checks passed.
    if (strict && depth > 0 && (typeof value === 'function' || typeof value === 'symbol')) {
      throw new RangeError('A requirement must be plain data')
    }
    return value
  }
  if (depth > MAX_DEPTH || isOpen(open, value)) {
    throw new RangeError('A value holds itself or is nested too deeply')
  }
  // Where the copy is strict, a proxy is refused whatever it answers: it cannot be unwrapped or trusted,
  // and the names it forwards to its target, or holds on a prototype, are not the ones it lists.
  // A copy a non-strict pass made of a proxy is refused too, which is what a shared object meets when
  // it is reached first as data and then as a requirement.
  if (strict && (types.isProxy(value) || proxies.has(value))) {
    throw new RangeError('A requirement cannot be a proxy')
  }
  // The prototype is read inside the guard. Where the copy is strict, nothing is kept by reference: an
  // object that is not plain could answer differently to the check and to the document, or hold some of
  // its names on its prototype, whatever its tag says.
  if (!Array.isArray(value) && !isPlain(Reflect.getPrototypeOf(value))) {
    if (strict) throw new RangeError('A requirement must be a plain object')
    if (!types.isProxy(value)) return value
  }
  const reused = reuse(value, depth, open, done, strict)
  if (reused !== undefined) return reused
  const cache = strict ? strictCache(done) : done
  const inside = withLast(open, value)
  if (Array.isArray(value)) {
    const items = copyList(value, depth, inside, done, strict)
    if (types.isProxy(value)) proxies.add(items)
    cache.set(value, items)
    return items
  }
  const copy = copyProperties(value, depth, inside, done, strict)
  // A copy of a proxy is remembered, so a caller can refuse it as the record of a host's own keys.
  if (types.isProxy(value)) proxies.add(copy)
  cache.set(value, copy)
  return copy
}
