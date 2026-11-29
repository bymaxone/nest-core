/**
 * @fileoverview Taking the options a host passes once, reading each documented option by its name,
 * where a throw from the host can be attributed.
 * @layer Configuration
 */
import { types } from 'node:util'

import { bootError } from './boot-error'
import { ownCopy } from './own-copy'
import { tagOf } from './tag-of'

/**
 * What an options block documents: each key is an option, `0` for a value copied as it is (a number,
 * a string, a list or a map whose keys are the host's own data), a table for a block read by name,
 * and a one-item list holding a table for a list of such blocks. `1` is a map read by every name it
 * answers to, inherited accessors and non-enumerable properties included.
 */
export interface Shape {
  readonly [key: string]: Shape | readonly [Shape] | 0 | 1
}

/** Whether `value` is an object that holds settings, as `isPlainRecord` reads it, a class instance included. */
function isBlock(value: unknown): value is object {
  return tagOf(value) === '[object Object]'
}

const MAX_NAMES = 1000

/** The errors this reader raised itself, which already say what went wrong and are not wrapped again. */
const raised = new WeakSet<object>()

/** A boot error this reader raises, remembered as its own. */
function refusal(
  message: string,
  fields: Readonly<Record<string, unknown>>,
  options?: ErrorOptions
): Error {
  const error = bootError(message, fields, options)
  raised.add(error)
  return error
}

/** The options that hold security requirements, whose proxies that list no keys are refused. */
const SECURITY = new Set(['security', 'operationSecurity', 'securitySchemes'])

/** An enumerable data property whose descriptor inherits nothing, so a `get` or `set` planted on `Object.prototype` is not read. */
function ownProperty(value: unknown): PropertyDescriptor {
  return { __proto__: null, value, enumerable: true } as PropertyDescriptor
}

/** A list read once, by index, and not past the limit: its length first, then each item. */
function snapshot(list: readonly unknown[]): unknown[] {
  const length = Reflect.get(list, 'length') as number
  if (!(Number.isInteger(length) && length >= 0 && length <= MAX_NAMES)) {
    throw refusal('an option is too large', {})
  }
  const items: unknown[] = []
  for (let index = 0; index < length; index += 1) {
    // What `Array.prototype` holds at the index of a hole is not an item: a hole stays one.
    items[index] = Object.hasOwn(list, index) ? Reflect.get(list, index) : undefined
  }
  return items
}

/** Throws when a map holds more than `MAX_NAMES` keys. Judged on the copy, so what a proxy listed is bounded too. */
function assertMapBounded(copy: unknown): void {
  if (isBlock(copy) && Reflect.ownKeys(copy).length > MAX_NAMES) {
    throw refusal('an option is too large', {})
  }
}

/** Every string name `value` answers to, its own first and then up its prototypes, once each, with the ones it holds itself. */
function namesOf(value: object): { names: string[]; owns: Record<string, true> } {
  const names: string[] = []
  const seen = Object.create(null) as Record<string, true>
  const owns = Object.create(null) as Record<string, true>
  const add = (found: readonly PropertyKey[], own: boolean): void => {
    const total = found.length
    for (let at = 0; at !== total; at += 1) {
      const name = found[at]
      if (typeof name !== 'string') continue
      if (own) owns[name] = true
      if (seen[name] === undefined) {
        seen[name] = true
        names[names.length] = name
      }
    }
  }
  add(Reflect.ownKeys(value), true)
  let links = 0
  for (
    let up = Reflect.getPrototypeOf(value);
    up && up !== Object.prototype;
    up = Reflect.getPrototypeOf(up)
  ) {
    // A proxy can answer its own prototype for ever.
    if (++links > MAX_NAMES) throw refusal('an option is too large', {})
    add(Reflect.ownKeys(up), false)
  }
  if (names.length > MAX_NAMES) throw refusal('an option is too large', {})
  return { names, owns }
}

/**
 * A map read by every name it answers to, once. Lists and sets are walked by index, with no live iterator.
 * What stops one name from being copied is refused naming it.
 */
function namedCopy(value: unknown, done: Map<object, unknown>): unknown {
  if (!isBlock(value)) return ownCopy(value, 0, [], done)
  const copy: Record<string, unknown> = {}
  const { names, owns } = namesOf(value)
  for (let at = 0; at < names.length; at += 1) {
    const name = names[at] as string
    let held: unknown
    try {
      held = Reflect.get(value, name)
      if (typeof held !== 'function') held = ownCopy(held, 0, [], done)
    } catch (cause) {
      throw refusal(
        'an option holds what cannot be copied as plain data',
        { option: name },
        { cause }
      )
    }
    // A method on a prototype is not a setting; one a directive holds itself is refused, not dropped.
    if (typeof held === 'function') {
      if (owns[name] !== undefined) throw refusal('a directive holds a function', { option: name })
      continue
    }
    Object.defineProperty(copy, name, ownProperty(held))
  }
  return copy
}

/** Whether `value` is a map with no keys, a copy of one that listed none. */
function isEmptyMap(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === 0
  )
}

/** Each item of `items` read as a block of `shape`, by index so a replaced `map` is not asked. */
function readItems(items: readonly unknown[], shape: Shape, done: Map<object, unknown>): unknown[] {
  const read: unknown[] = []
  for (let at = 0; at < items.length; at += 1) read[at] = readBlock(items[at], shape, done)
  return read
}

/** One value of a block, read as its entry in the shape says. */
function readEntry(
  key: string,
  value: unknown,
  entry: Shape | readonly [Shape] | 0 | 1,
  strict: boolean,
  done: Map<object, unknown>
): unknown {
  if (entry === 1) return namedCopy(value, done)
  if (entry === 0) return ownCopy(value, 0, [], done, strict)
  if (Array.isArray(entry)) {
    const shape = entry[0] as Shape
    if (types.isProxy(value)) throw refusal('an option is held behind a proxy', { option: key })
    return Array.isArray(value)
      ? readItems(snapshot(value), shape, done)
      : ownCopy(value, 0, [], done)
  }
  return readBlock(value, entry as Shape, done)
}

/**
 * What `given` holds under `key`, unless the first holder of the key is a root: an object with no
 * prototype that is not `given` itself, of any realm. Whatever a root holds is never read, however it is
 * held, so a proxy that forwards to it is not asked either. Any other name is asked as it always was,
 * a proxy included, which may hold it or answer it by itself.
 */
function heldBy(given: object, key: string): unknown {
  let holder: object | null = given
  for (let links = 0; holder !== null && !Object.hasOwn(holder, key); links += 1) {
    // A proxy can answer its own prototype for ever.
    if (links > MAX_NAMES) throw refusal('an option is too large', {})
    holder = Reflect.getPrototypeOf(holder)
  }
  const root = holder !== null && holder !== given && Reflect.getPrototypeOf(holder) === null
  return root ? undefined : Reflect.get(given, key)
}

/**
 * A block with each documented option read by name, wherever the host keeps it: an own property, a
 * getter, a class accessor or a proxy that answers only `get`. A key the shape does not document is
 * kept, with no value, so the block's own check can refuse it. Anything that is not a block comes
 * back as it is, for that check to refuse.
 */
function readBlock(given: unknown, shape: Shape, done: Map<object, unknown>): unknown {
  if (!isBlock(given)) return given
  // No prototype: the resolvers cannot inherit a planted name from the copy.
  const copy = Object.create(null) as Record<string, unknown>
  const documented = Object.keys(shape)
  const total = documented.length
  for (let at = 0; at !== total; at += 1) {
    const key = documented[at] as string
    const entry = shape[key] as Shape | readonly [Shape] | 0 | 1
    const isMap = entry === 0 || entry === 1
    const strict = SECURITY.has(key)
    let value: unknown
    let made: unknown
    try {
      value = heldBy(given, key)
      if (value === undefined) continue
      // The items are read once, here, so the one checked is the one copied.
      // A requirement list is read once, by the strict copy itself, which refuses a proxy before any read.
      if (isMap && Array.isArray(value)) {
        if (!strict) value = snapshot(value)
        else if (!types.isProxy(value) && value.length > MAX_NAMES) {
          throw refusal('an option is too large', {})
        }
      } else if (entry === 0 && isBlock(value) && !types.isProxy(value)) {
        // A map is bounded like a list, before any of it is copied; a proxy is refused or bounded by its copy.
        if (Reflect.ownKeys(value).length > MAX_NAMES) throw refusal('an option is too large', {})
      }
      made = readEntry(key, value, entry, strict, done)
      if (entry === 0) assertMapBounded(made)
    } catch (cause) {
      // Whatever stops a security option from being copied (a getter of its own that throws, a refusal, a
      // list too long, a revoked proxy) names the option it came from. Elsewhere, what this reader did not
      // raise itself (a hole in a list, a getter that throws) names the innermost option it came from.
      if (!strict && raised.has(cause as object)) throw cause
      throw refusal(
        'an option holds what cannot be copied as plain data',
        { option: key },
        { cause }
      )
    }
    // The copy is judged, not the original: a proxy that lists no keys reads as an empty map, and an
    // empty requirement is anonymous access.
    if (isMap && types.isProxy(value) && isEmptyMap(made)) {
      throw refusal('an option is held behind a proxy that lists no keys', { option: key })
    }
    copy[key] = made
  }
  markUndocumented(copy, given, shape)
  return copy
}

/** Give `copy` an own `undefined` for every name `given` holds that `shape` does not document. */
function markUndocumented(copy: object, given: object, shape: Shape): void {
  const supplied = Object.keys(given)
  for (let at = 0; at < supplied.length; at += 1) {
    const key = supplied[at] as string
    if (!Object.hasOwn(shape, key)) Object.defineProperty(copy, key, ownProperty(undefined))
  }
}

/**
 * The options a host passed, taken once: each documented option is read by name from `shape`, and a
 * getter that throws, or a proxy that throws or is revoked, anywhere in them is refused here, with
 * what was thrown as the cause and no host text.
 *
 * @param given - The options.
 * @param shape - The options the block documents.
 * @returns The copy, or `given` itself when it is not a block.
 * @throws Error When reading the options throws.
 */
export function readOptions<T>(given: T, shape: Shape): T {
  try {
    return readBlock(given, shape, new Map()) as T
  } catch (cause) {
    throw bootError('the options could not be read', {}, { cause })
  }
}
