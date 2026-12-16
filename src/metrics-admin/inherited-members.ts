/**
 * @fileoverview Whether an object inherits only methods, which is what makes `Object.entries` a
 * complete reading of it. It imports nothing, so a process that runs it alone can load it.
 * @layer Configuration
 */

/** The string keys of `Object.prototype`, accessors under `--frozen-intrinsics`; matched by name, never read. */
export const OBJECT_PROTOTYPE_KEYS: ReadonlySet<string> = new Set([
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
  '__proto__',
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  'toString',
  'valueOf'
])

/** Whether every string key on the prototypes of `value` is a non-enumerable method, or an `Object.prototype` key held as an accessor. */
export function inheritsOnlyMethods(value: object): boolean {
  const prototype = Object.getPrototypeOf(value) as object | null
  if (prototype === null) return true
  const methodsOnly = Reflect.ownKeys(prototype).every((key) => {
    const member = Object.getOwnPropertyDescriptor(prototype, key)
    if (typeof key === 'symbol') return true
    if (member?.enumerable !== false) return false
    if (typeof member.value === 'function') return true
    const isAccessor = member.get !== undefined || member.set !== undefined
    return isAccessor && prototype === Object.prototype && OBJECT_PROTOTYPE_KEYS.has(key)
  })
  return methodsOnly && inheritsOnlyMethods(prototype)
}
