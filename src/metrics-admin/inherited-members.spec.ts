/**
 * Tests for the inherited-member check: what a prototype may hold, the keys of `Object.prototype`
 * as accessors, and a process started with `--frozen-intrinsics`.
 * @layer configuration
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { OBJECT_PROTOTYPE_KEYS, inheritsOnlyMethods } from './inherited-members'

/** Runs `body` after `define` has changed `Object.prototype[key]`, then puts back what was there. */
function withDefined<T>(key: string, define: () => void, body: () => T): T {
  const before = Object.getOwnPropertyDescriptor(Object.prototype, key)
  define()
  try {
    return body()
  } finally {
    if (before) Object.defineProperty(Object.prototype, key, before)
    else Reflect.deleteProperty(Object.prototype, key)
  }
}

/** Runs `body` with `key` defined on `Object.prototype` as given, then puts back what was there. */
function withPrototypeMember<T>(key: string, descriptor: PropertyDescriptor, body: () => T): T {
  return withDefined(
    key,
    () => {
      Object.defineProperty(Object.prototype, key, { configurable: true, ...descriptor })
    },
    body
  )
}

/** The accessor whose `get` and `set` are both undefined, which `PropertyDescriptor` cannot spell here. */
function withBareAccessor<T>(key: string, body: () => T): T {
  const descriptor = { get: undefined, set: undefined, enumerable: false, configurable: true }
  return withDefined(
    key,
    () => {
      Reflect.apply(Object.defineProperty, Object, [Object.prototype, key, descriptor])
    },
    body
  )
}

describe('inheritsOnlyMethods', () => {
  it('names every string key Object.prototype has on the running Node', () => {
    expect([...OBJECT_PROTOTYPE_KEYS].sort()).toEqual(
      Object.getOwnPropertyNames(Object.prototype).sort()
    )
  })

  it('accepts a plain object and a class instance that inherits only methods', () => {
    class Holder {
      route = '/x'
      read(): string {
        return this.route
      }
    }
    expect(
      [{}, { route: '/x' }, Object.create(null), new Holder()].map(inheritsOnlyMethods)
    ).toEqual([true, true, true, true])
  })

  it('refuses an accessor or a value on a class prototype', () => {
    class WithAccessor {
      get route(): string {
        return '/x'
      }
    }
    class WithBuiltinName {
      get valueOf(): () => number {
        return () => 1
      }
    }
    class WithValue {}
    Object.defineProperty(WithValue.prototype, 'route', { value: '/x', enumerable: false })
    expect(
      [new WithAccessor(), new WithBuiltinName(), new WithValue()].map(inheritsOnlyMethods)
    ).toEqual([false, false, false])
  })

  it('refuses an own __proto__ accessor or non-function value on a class prototype', () => {
    class WithAccessor {}
    Object.defineProperty(WithAccessor.prototype, '__proto__', {
      get: () => 'x',
      enumerable: false,
      configurable: true
    })
    class WithValue {}
    Object.defineProperty(WithValue.prototype, '__proto__', {
      value: 'x',
      enumerable: false,
      configurable: true
    })
    expect([new WithAccessor(), new WithValue()].map(inheritsOnlyMethods)).toEqual([false, false])
  })

  it('refuses a name planted on Object.prototype, as an accessor or as a value', () => {
    const accessor = withPrototypeMember('planted', { get: () => 'x', enumerable: false }, () =>
      inheritsOnlyMethods({})
    )
    const value = withPrototypeMember('planted', { value: 'x', enumerable: true }, () =>
      inheritsOnlyMethods({})
    )
    expect([accessor, value]).toEqual([false, false])
  })

  it('refuses a builtin name on Object.prototype that holds a non-function value', () => {
    const verdict = withPrototypeMember(
      'toString',
      { value: 'x', enumerable: false, writable: true, configurable: true },
      () => inheritsOnlyMethods({})
    )
    expect(verdict).toBe(false)
  })

  it('accepts a builtin name on Object.prototype held as a getter only, a setter only or neither', () => {
    const getterOnly = withPrototypeMember('valueOf', { get: () => 1, enumerable: false }, () =>
      inheritsOnlyMethods({})
    )
    const setterOnly = withPrototypeMember(
      'valueOf',
      { set: () => undefined, enumerable: false },
      () => inheritsOnlyMethods({})
    )
    const neither = withBareAccessor('valueOf', () => inheritsOnlyMethods({}))
    expect([getterOnly, setterOnly, neither]).toEqual([true, true, true])
  })

  it('refuses a builtin name made enumerable', () => {
    const verdict = withPrototypeMember(
      'valueOf',
      { value: Object.prototype.valueOf, enumerable: true },
      () => inheritsOnlyMethods({})
    )
    expect(verdict).toBe(false)
  })

  it('decides a builtin name held as an accessor without running its getter', () => {
    let reads = 0
    const get = (): never => {
      reads += 1
      throw new Error('a getter ran')
    }
    const verdict = withPrototypeMember('valueOf', { get, enumerable: false }, () =>
      inheritsOnlyMethods({})
    )
    expect({ verdict, reads }).toEqual({ verdict: true, reads: 0 })
  })

  it('accepts a plain object in a process started with --frozen-intrinsics', () => {
    const source = readFileSync(join(__dirname, 'inherited-members.ts'), 'utf8')
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
    })
    const program = `
      const module = { exports: {} }
      ;(function (module, exports) {${outputText}})(module, module.exports)
      const frozen = typeof Object.getOwnPropertyDescriptor(Object.prototype, 'toString').get === 'function'
      const check = module.exports.inheritsOnlyMethods
      class WithAccessor { get route() { return '/x' } }
      console.log(JSON.stringify({ frozen, empty: check({}), filled: check({ route: '/x' }), accessor: check(new WithAccessor()) }))
    `
    const run = spawnSync(process.execPath, ['--frozen-intrinsics', '-e', program], {
      encoding: 'utf8',
      timeout: 20_000,
      killSignal: 'SIGKILL'
    })
    const stderr = run.status === 0 && run.signal === null ? '' : run.stderr
    expect({ status: run.status, signal: run.signal, stderr }).toEqual({
      status: 0,
      signal: null,
      stderr: ''
    })
    expect(JSON.parse(run.stdout) as unknown).toEqual({
      frozen: true,
      empty: true,
      filled: true,
      accessor: false
    })
  })
})
