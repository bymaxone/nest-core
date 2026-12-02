/**
 * @fileoverview The refusal to boot beside a realm whose `Object.prototype` holds a name a fresh realm's
 * does not hold, or holds one of them changed.
 * Its own answers come from built-ins captured at load. It also watches the collection, string, regular
 * expression and iterator methods the decision paths of this package call (a listed origin, an
 * excluded path, a declared scheme); a path that decides on one of them calls `builtinsAltered` first and
 * refuses when it answers `true`. A built-in not in that list is not watched.
 * @layer Utility
 */
import { runInNewContext } from 'node:vm'

/** A fresh realm's `Object.prototype` descriptors and its own `Function.prototype.toString`. */
interface Pristine {
  readonly descriptors: Readonly<Record<string, PropertyDescriptor>>
  readonly sourceOf: (value: unknown) => string
}

// Captured at load: nothing below reads `Object`, `Reflect`, `Array` or `Error` again.
const ObjectBinding = Object
const ReflectBinding = Reflect
const ArrayBinding = Array
const JsonBinding = JSON
const ErrorConstructor = Error
const FunctionPrototype = Function.prototype
/** The prototype an `async` function's promise inherits from, whatever the global `Promise` was bound to at load. */
const settled = (async (): Promise<void> => {
  // Empty: only the promise's prototype is read.
})()
const PromisePrototype = Object.getPrototypeOf(settled) as Promise<void>
/** The intrinsic `Promise` constructor, read from that prototype at load, never from the global. */
export const IntrinsicPromise = ((): PromiseConstructor => {
  const candidate = PromisePrototype.constructor as PromiseConstructor
  if (candidate?.prototype !== PromisePrototype)
    throw new ErrorConstructor('Promise.prototype.constructor is not intrinsic')
  return candidate
})()
const IntrinsicThen = PromisePrototype.then
const apply = Reflect.apply
const ObjectPrototype = Object.prototype
const hasOwn = Object.hasOwn
const defineProperty = Object.defineProperty
const freeze = Object.freeze
const getOwnPropertyDescriptor = Object.getOwnPropertyDescriptor
const getOwnPropertyDescriptors = Object.getOwnPropertyDescriptors
const getOwnPropertyNames = Object.getOwnPropertyNames
const getPrototypeOf = Object.getPrototypeOf
const buildRealm = runInNewContext
if (typeof getOwnPropertyDescriptor(IntrinsicPromise, Symbol.species)?.get !== 'function')
  throw new ErrorConstructor('Promise[Symbol.species] is not an intrinsic accessor')

/** `Function.prototype`'s call, apply and bind, as they were at load. */
const CALL = getOwnPropertyDescriptor(FunctionPrototype, 'call')?.value
const APPLY = getOwnPropertyDescriptor(FunctionPrototype, 'apply')?.value
const BIND = getOwnPropertyDescriptor(FunctionPrototype, 'bind')?.value

/** `Object.prototype` as it was at load, so a name swapped for a function of the same text is caught by identity. */
const loaded = getOwnPropertyDescriptors(ObjectPrototype) as Record<string, PropertyDescriptor>

type Watched = ReadonlyArray<readonly [object, readonly PropertyKey[], Slot[]]>

/** What a name held at load: its value, getter and setter, so an accessor is as visible as a data property. */
type Slot = readonly [unknown, unknown, unknown]

/** The value, getter and setter a descriptor carries, `undefined` for each it lacks. */
function slotOf(descriptor: PropertyDescriptor | undefined): Slot {
  return [field(descriptor, 'value'), field(descriptor, 'get'), field(descriptor, 'set')]
}

/** Each `[owner, names]` with the `[value, get, set]` slot of every name at load: `[owner, names, slots]`. */
function capture(list: ReadonlyArray<readonly [object, readonly PropertyKey[]]>): Watched {
  return list.map(([owner, names]) => [
    owner,
    names,
    names.map((name) => slotOf(getOwnPropertyDescriptor(owner, name)))
  ])
}

/**
 * What a promise's settling reads: `await` reads the `constructor` of a native promise, and resolving
 * with an object reads its `then` along the object's chain. The public `then` of `Promise.prototype` is
 * not watched, as an instrumented host replaces it: while `constructor` is the intrinsic, `await` does
 * not call it, and once `constructor` is replaced the `await` has already read what it is not safe to read.
 */
const PROMISE_WATCHED: Watched = capture([
  [PromisePrototype, ['constructor']],
  [IntrinsicPromise, [Symbol.species]],
  [ObjectPrototype, ['then']],
  [Array.prototype, ['then']],
  [FunctionPrototype, ['then']]
])

/** The built-ins the decision paths call, each with the function it was at load: `[owner, names, values]`. */
const WATCHED: Watched = ((): Watched => {
  const proto = (iterator: object): object => getPrototypeOf(iterator)
  return capture([
    [Set.prototype, ['has', Symbol.iterator]],
    [Map.prototype, ['get', 'has']],
    [String.prototype, ['split', 'indexOf', 'slice', 'replace']],
    [Array.prototype, ['join', 'slice', 'filter', 'includes', Symbol.iterator]],
    [RegExp.prototype, [Symbol.replace]],
    [proto(ArrayBinding.prototype.values.call(ArrayBinding.prototype)), ['next']],
    [proto(new Set().values()), ['next']]
  ]).concat(PROMISE_WATCHED)
})()

let pristine: Pristine | undefined
const PRISTINE_SOURCE =
  '({ descriptors: Object.getOwnPropertyDescriptors(Object.prototype), ' +
  'sourceOf: (value) => Function.prototype.toString.call(value) })'

/**
 * A fresh realm's `Object.prototype`, read once, or `undefined` when it cannot be built: `vm` reads its
 * options with inheritance, so a planted `timeout` or `microtaskMode` makes it throw, quoting the value.
 */
function standard(): Pristine | undefined {
  try {
    pristine ??= buildRealm(PRISTINE_SOURCE) as Pristine
  } catch {
    // Left unset: the guard refuses.
  }
  return pristine
}

/** The refusal: a count and nothing a host wrote. Its descriptor has no prototype, so a planted `get` is not read. */
function refusal(count: number): Error {
  const error = new ErrorConstructor(
    'Object.prototype holds names or changes this package cannot run beside'
  )
  const descriptor = {
    __proto__: null,
    value: count,
    enumerable: true,
    writable: true,
    configurable: true
  }
  defineProperty(error, 'count', descriptor)
  return error
}

/** A field of a descriptor as its own property only: a name planted on `Object.prototype` must never run. */
function field(descriptor: PropertyDescriptor | undefined, key: keyof PropertyDescriptor): unknown {
  return descriptor !== undefined && hasOwn(descriptor, key) ? descriptor[key] : undefined
}

/** Whether a function of `now` has the text of the one of `was`; where `was` holds none, `now` needs none. */
function alike(now: unknown, was: unknown, sourceOf: Pristine['sourceOf']): boolean {
  return typeof was !== 'function' || (typeof now === 'function' && sourceOf(now) === sourceOf(was))
}

/** Whether `Function.prototype[name]` is no longer the function captured at load. */
function moved(name: string, captured: unknown): boolean {
  return field(getOwnPropertyDescriptor(FunctionPrototype, name), 'value') !== captured
}

/** How many names of `table` do not hold the value captured at load. */
function changed(table: Watched): number {
  let count = 0
  for (let index = 0; index < table.length; index += 1) {
    const entry = table[index] as Watched[number]
    const names = entry[1]
    for (let at = 0; at < names.length; at += 1) {
      const key = names[at] as PropertyKey
      const now = slotOf(getOwnPropertyDescriptor(entry[0], key))
      const was = entry[2][at] as Slot
      if (now[0] !== was[0] || now[1] !== was[1] || now[2] !== was[2]) count += 1
    }
  }
  return count
}

/** How many of the bindings and functions this module relies on are not the ones it captured. */
function replacedBindings(): number {
  let replaced = 0
  if (globalThis.Object !== ObjectBinding) replaced += 1
  if (globalThis.Reflect !== ReflectBinding) replaced += 1
  if (globalThis.Array !== ArrayBinding) replaced += 1
  if (globalThis.JSON !== JsonBinding) replaced += 1
  if (moved('call', CALL)) replaced += 1
  if (moved('apply', APPLY)) replaced += 1
  if (moved('bind', BIND)) replaced += 1
  return replaced + changed(WATCHED)
}

/**
 * Whether a built-in a decision path of this package calls was replaced since load. Cheap enough for every request; a caller that answers `true` must refuse.
 */
export function builtinsAltered(): boolean {
  return replacedBindings() > 0
}

/** Whether what a promise's settling reads is not as at load; a verdict that is about to await must refuse. */
export function promiseAltered(): boolean {
  return changed(PROMISE_WATCHED) > 0
}

/**
 * Give a native promise its own intrinsic `constructor`, so an `await` never reads the prototype's. A
 * native promise that keeps another `constructor` or carries its own `then` is heard, then refused.
 *
 * @param promise - The value about to be awaited.
 * @returns `promise`, so the call can sit inside the `await`.
 * @throws Error With a count, when the promise is not one it can await.
 */
export function ownIntrinsicConstructor<T>(promise: T): T {
  if (pinned(promise)) return promise
  afterSettled(promise as PromiseLike<unknown>)
  throw refusal(1)
}

/** Whether `promise` is safe to await once pinned: no foreign own `constructor`, no own `then`. */
export function pinned(promise: unknown): boolean {
  try {
    if (
      typeof promise !== 'object' ||
      promise === null ||
      getPrototypeOf(promise) !== PromisePrototype
    )
      return true
    try {
      const descriptor = {
        __proto__: null,
        value: IntrinsicPromise,
        writable: false,
        configurable: false
      }
      defineProperty(promise, 'constructor', descriptor)
    } catch {
      // A frozen promise keeps its constructor.
    }
    const own = getOwnPropertyDescriptor(promise, 'constructor')
    return (
      (own === undefined || field(own, 'value') === IntrinsicPromise) && !hasOwn(promise, 'then')
    )
  } catch {
    return false
  }
}

/**
 * Run `onValue` or `onFailure` once `promise` settles, never reading what its settling would read live. A
 * native promise whose own `constructor` is the intrinsic one is awaited, which reads neither `then` nor
 * `Symbol.species`; any other is heard through the intrinsic `then`. A native promise no listener could be
 * attached to has not been seen to settle, so neither callback runs for it.
 */
function listen(
  promise: PromiseLike<unknown>,
  onValue: () => void,
  onFailure: (r: unknown) => void
): void {
  const isNative = native(promise)
  try {
    pinned(promise)
    if (
      isNative &&
      field(getOwnPropertyDescriptor(promise, 'constructor'), 'value') === IntrinsicPromise
    ) {
      void (async (): Promise<void> => {
        try {
          await promise
        } catch (reason) {
          return onFailure(reason)
        }
        onValue()
      })()
    } else apply(IntrinsicThen, promise, [onValue, onFailure])
  } catch {
    if (!isNative) onValue()
  }
}

/** Whether `promise` is a native promise; a value whose prototype cannot be read is not. Never throws. */
function native(promise: PromiseLike<unknown>): boolean {
  try {
    return getPrototypeOf(promise) === PromisePrototype
  } catch {
    return false
  }
}

/** Mark `promise` handled; `onFailure` must not throw. */
export function hear(
  promise: PromiseLike<unknown>,
  onFailure: (reason: unknown) => void = noop
): void {
  listen(promise, noop, onFailure)
}

/** Resolves with nothing once `promise` settled, so no own slot of it answers. */
export function afterSettled(promise: PromiseLike<unknown>): Promise<void> {
  const settled = new IntrinsicPromise<void>((done) => {
    const finish = (): void => done()
    listen(promise, finish, finish)
  })
  pinned(settled)
  return settled
}

/**
 * Freeze a value this package hands to more than one reader, through the `Object.freeze` captured at load.
 *
 * @param value - The shared object or array.
 * @returns `value`, frozen.
 */
export function frozen<T extends object>(value: T): T {
  return freeze(value) as T
}

/** Whether `error` is what `assertPromiseIntact` or `assertObjectPrototypeClean` throws. */
export function isGuardRefusal(error: unknown): boolean {
  try {
    return (
      typeof error === 'object' &&
      error !== null &&
      getPrototypeOf(error) === ErrorConstructor.prototype &&
      hasOwn(error, 'count')
    )
  } catch {
    // A revoked proxy cannot be inspected, so it is not the guard's error.
    return false
  }
}

/**
 * Throws while what a promise's settling reads is not as at load; called right before an `await` on a
 * verdict path, so the read the `await` makes is the one checked.
 *
 * @throws Error With a count, and nothing the host wrote.
 */
export function assertPromiseIntact(): void {
  const count = changed(PROMISE_WATCHED)
  if (count > 0) throw refusal(count)
}

/** Whether `name` of `now` is as a fresh realm holds it, and the function this module met. */
function same(
  name: string,
  now: Record<string, PropertyDescriptor>,
  descriptors: Record<string, PropertyDescriptor>,
  sourceOf: Pristine['sourceOf']
): boolean {
  const have = hasOwn(now, name) ? now[name] : undefined
  const want = hasOwn(descriptors, name) ? descriptors[name] : undefined
  return (
    // Only `enumerable` is compared as a flag: a frozen realm is tighter, and no standard name is looser.
    field(have, 'enumerable') === field(want, 'enumerable') &&
    alike(field(have, 'value'), field(want, 'value'), sourceOf) &&
    alike(field(have, 'get'), field(want, 'get'), sourceOf) &&
    alike(field(have, 'set'), field(want, 'set'), sourceOf) &&
    (!hasOwn(loaded, name) ||
      (field(have, 'value') === field(loaded[name], 'value') &&
        field(have, 'get') === field(loaded[name], 'get') &&
        field(have, 'set') === field(loaded[name], 'set')))
  )
}

/**
 * Throws while this realm's `Object.prototype` holds a string key a fresh realm's does not, lacks one it
 * does, or holds one changed (a flag, or a function whose text is not the engine's), or while a built-in
 * this module relies on was replaced: every plain object a dependency reads inherits from it.
 *
 * @throws Error With a count, and nothing the host wrote.
 */
export function assertObjectPrototypeClean(): void {
  const fresh = standard()
  if (fresh === undefined) throw refusal(1)
  const { descriptors, sourceOf } = fresh
  const now = getOwnPropertyDescriptors(ObjectPrototype) as Record<string, PropertyDescriptor>
  let found = replacedBindings()
  const mine = getOwnPropertyNames(now)
  for (let index = 0; index < mine.length; index += 1) {
    if (!same(mine[index] as string, now, descriptors, sourceOf)) found += 1
  }
  const theirs = getOwnPropertyNames(descriptors)
  const total = theirs.length
  for (let index = 0; index !== total; index += 1) {
    const name = theirs[index] as string
    if (!hasOwn(now, name) && !same(name, now, descriptors, sourceOf)) found += 1
  }
  if (found > 0) throw refusal(found)
}

function noop(): void {
  // Empty: listening is what marks the promise handled.
}
