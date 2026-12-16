/**
 * @fileoverview Tests for the metrics-admin read-only gate: it must exit non-zero and say why for
 * every way a write could reach the `./metrics-admin` subpath, and pass the code that is read-only.
 * @layer scripts
 *
 * A gate that never fails proves nothing, so each case runs the real command over a throwaway tree
 * of source files and reads its exit status and its output.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'check-metrics-admin-readonly.mjs')
const roots = []

/** Runs the gate over a temporary directory holding `files`. */
function run(files) {
  const root = mkdtempSync(join(tmpdir(), 'metrics-admin-readonly-'))
  roots.push(root)
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  const result = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

/** A client body that contains `snippet`. */
const body = (snippet, name = 'store-client.ts') => ({
  [name]: `export async function read(o: any) {\n  ${snippet}\n}\n`
})

after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

describe('metrics-admin read-only gate: what passes', () => {
  // Scenario: the shapes the real client uses, a literal GET reached directly or through `??`.
  // Rule: they pass and the gate reports how many files it read.
  for (const [label, snippet] of [
    ['a direct call', "await fetch('x', { method: 'GET' })"],
    ['a member call', "await o.fetch('x', { method: 'GET', headers: {} })"],
    ['a ?? chooser', "await (o.fetch ?? globalThis.fetch)('x', { method: 'GET', signal: o.s })"],
    ['a typed callee', "await (o.fetch as typeof fetch)('x', { method: 'GET' })"]
  ]) {
    it(`passes ${label}`, () => {
      const result = run(body(snippet))
      assert.equal(result.status, 0, result.output)
      assert.match(result.output, /passed \(1 files? checked\)/)
    })
  }

  // Scenario: the three reads of the fetch option that the options file makes on `raw`.
  // Rule: they pass; none of them calls or hands on the function.
  it('passes the three reads of the fetch option in the options file', () => {
    const result = run({
      'metrics-admin.options.ts': [
        'export function resolveMetricsAdminOptions(given: unknown) {',
        '  const raw = given as { fetch?: unknown }',
        "  if (raw.fetch !== undefined && typeof raw.fetch !== 'function') throw new Error('x')",
        '  if (raw.fetch === undefined) return {}',
        '  return Object.freeze({ fetch: raw.fetch })',
        '}',
        ''
      ].join('\n')
    })
    assert.equal(result.status, 0, result.output)
  })

  // Scenario: the resolver defaults an absent argument to an empty object and counts something else.
  // Rule: writes to the parameter that assign `{}`, and writes to other names, do not fail the read.
  it('passes the read when the only write to the parameter assigns an empty object', () => {
    const result = run({
      'metrics-admin.options.ts': [
        'export function resolveMetricsAdminOptions(given: unknown) {',
        '  let seen = 0',
        '  seen = 1',
        '  if (given === undefined) given = {}',
        '  const raw = given as { fetch?: unknown }',
        '  return Object.freeze({ fetch: raw.fetch })',
        '}',
        ''
      ].join('\n')
    })
    assert.equal(result.status, 0, result.output)
  })

  // Scenario: every key the client passes, in the order it passes them.
  // Rule: the whole listed set passes.
  it('passes an init with every listed key', () => {
    const result = run(
      body(
        "await fetch('x', { method: 'GET', redirect: 'error', headers: { ...o.h }, signal: o.s })"
      )
    )
    assert.equal(result.status, 0, result.output)
  })

  // Scenario: spec files and scaffolding.
  // Rule: not read; a spec may POST to a fake store.
  it('ignores spec files and __tests__', () => {
    const result = run({
      'a.spec.ts': "fetch('x', { method: 'POST' })\n",
      '__tests__/fake.ts': "fetch('x', { method: 'POST' })\n",
      'ok.ts': 'export const x = 1\n'
    })
    assert.equal(result.status, 0, result.output)
    assert.match(result.output, /passed \(1 files? checked\)/)
  })
})

describe('metrics-admin read-only gate: what fails', () => {
  // Scenario: a request that is not provably a literal GET, spelled several ways.
  // Rule: each one fails and the output names the file.
  for (const [label, snippet, reason] of [
    ['POST', "await fetch('x', { method: 'POST' })", /method other than the literal 'GET'/],
    [
      'a lowercase get',
      "await fetch('x', { method: 'get' })",
      /method other than the literal 'GET'|without the literal/
    ],
    [
      'a variable method',
      "const m = 'GET'\n  await fetch('x', { method: m })",
      /method other than the literal 'GET'/
    ],
    ['no init', "await fetch('x')", /init the gate cannot read/],
    [
      'an init variable',
      "const i = { method: 'GET' }\n  await fetch('x', i)",
      /init the gate cannot read/
    ],
    [
      'a spread init',
      "await fetch('x', { ...o.init, method: 'GET' })",
      /not a listed identifier key/
    ],
    ['a body', "await fetch('x', { method: 'GET', body: 'a' })", /not a listed identifier key/],
    ['no method', "await fetch('x', { headers: {} })", /without the literal method/],
    [
      'a member call without GET',
      "await o.fetch('x', { method: 'DELETE' })",
      /method other than the literal 'GET'/
    ],
    [
      'a ?? call without GET',
      "await (o.fetch ?? fetch)('x', { method: 'PUT' })",
      /method other than the literal 'GET'/
    ],
    [
      'an element access call',
      "await o['fetch']('x', { method: 'PATCH' })",
      /method other than the literal 'GET'/
    ]
  ]) {
    it(`fails ${label}`, () => {
      const result = run(body(snippet))
      assert.notEqual(result.status, 0, result.output)
      assert.match(result.output, /client\.ts:\d+/)
      assert.match(result.output, reason)
    })
  }

  // Scenario: fetch handed on so its method is out of view.
  // Rule: every reference that is not a judged call fails.
  for (const [label, snippet] of [
    ['an alias', "const f = o.fetch\n  await f('x', { method: 'POST' })"],
    ['a destructuring', "const { fetch: f } = o\n  await f('x')"],
    ['apply', "await o.fetch.apply(o, ['x', { method: 'POST' }])"],
    ['bind', "const f = fetch.bind(globalThis)\n  await f('x')"],
    ['call', "await Reflect.apply(o.fetch, o, ['x'])"],
    ['a Reflect.construct', 'Reflect.construct(o.K, [])'],
    ['a returned reference', 'return globalThis.fetch']
  ]) {
    it(`fails ${label}`, () => {
      const result = run(body(snippet))
      assert.notEqual(result.status, 0, result.output)
    })
  }

  // Scenario: an init that is a literal GET to the eye and something else at run time.
  // Rule: any key that is not a listed identifier, and any repeated key, fails.
  for (const [label, init] of [
    ['a computed key', "const k = 'method'\n  await fetch('x', { method: 'GET', [k]: 'POST' })"],
    ['a computed string key', "await fetch('x', { method: 'GET', ['method']: 'POST' })"],
    ['a quoted method key', "await fetch('x', { method: 'GET', 'method': 'POST' })"],
    ['a computed body key', "await fetch('x', { method: 'GET', ['bo' + 'dy']: 'z' })"],
    ['a repeated method key', "await fetch('x', { method: 'GET', method: 'GET' })"],
    ['a shorthand key', "const signal = o.s\n  await fetch('x', { method: 'GET', signal })"],
    ['a quoted listed key', "await fetch('x', { method: 'GET', 'signal': o.s })"],
    ['a third argument', "await fetch('x', { method: 'GET' }, o.extra)"]
  ]) {
    it(`fails ${label}`, () => {
      const result = run(body(init))
      assert.notEqual(result.status, 0, result.output)
      assert.match(result.output, /not a listed identifier key|init the gate cannot read/)
    })
  }

  // Scenario: the request call outside the one file that may hold it.
  // Rule: fails in any other file, and in a store-client.ts that is not at the root.
  for (const [label, name] of [
    ['another file', 'client.ts'],
    ['a nested store-client.ts', 'deep/store-client.ts'],
    ['the options file', 'metrics-admin.options.ts']
  ]) {
    it(`fails a literal GET call in ${label}`, () => {
      const result = run(body("await fetch('x', { method: 'GET' })", name))
      assert.notEqual(result.status, 0, result.output)
      assert.match(result.output, /calls fetch outside store-client\.ts/)
    })
  }

  // Scenario: a reference to fetch in the options file that is not one of the three reads.
  // Rule: fails; so does a read of the same shape on any other name or in any other file.
  for (const [label, snippet, name] of [
    [
      'a .call on globalThis',
      "return globalThis.fetch.call(globalThis, 'x', { 'method': 'POST' })"
    ],
    ['a .call on raw', "return raw.fetch.call(raw, 'x')"],
    ['an alias of raw.fetch', 'const f = raw.fetch\n  return f'],
    ['a returned raw.fetch', 'return raw.fetch'],
    ['a key that is not fetch', 'return { alias: raw.fetch }'],
    ['a computed key', 'return { [raw.fetch]: 1 }'],
    ['a comparison with something else', 'return raw.fetch === other'],
    ['an argument to a call', 'return register(raw.fetch)'],
    ['a bare fetch', 'return fetch'],
    ['a global handed to a call', 'return register(globalThis.fetch)'],
    ['a read on another name', 'return typeof other.fetch'],
    ['a parenthesised read', "return typeof (raw.fetch) === 'function'"],
    ['a quoted read of raw', "return raw['fetch']"],
    ['a typeof in another file', 'return typeof raw.fetch', 'client.ts'],
    [
      'a typeof in a nested options file',
      'return typeof raw.fetch',
      'deep/metrics-admin.options.ts'
    ]
  ]) {
    it(`fails ${label}`, () => {
      const result = run({
        [name ?? 'metrics-admin.options.ts']:
          `export function f(raw: any, other: any) {\n  ${snippet}\n}\n`
      })
      assert.notEqual(result.status, 0, result.output)
      assert.match(result.output, /references fetch|spells fetch|calls fetch/)
    })
  }

  // Scenario: the word fetch, spelled so that a syntactic call rule never sees a call.
  // Rule: every token spelling fetch, as a name or a string, sits in one of the allowed positions.
  const OPTIONS = 'metrics-admin.options.ts'
  const STORE = 'store-client.ts'
  const ONE_CALL = "await (o.fetch ?? globalThis.fetch)('x', { method: 'GET' })"
  for (const [label, name, snippet, reason] of [
    ['an assignment destructuring', OPTIONS, '({ fetch: f } = o)\n  f(1)', /references fetch/],
    [
      'an assignment destructuring in a service',
      'metrics-series.service.ts',
      '({ fetch: f } = o)\n  f(1)',
      /references fetch/
    ],
    [
      'an assignment destructuring on this.options',
      STORE,
      `${ONE_CALL}\n  ;({ fetch: f } = this.options)\n  f(1)`,
      /references fetch/
    ],
    ['a quoted destructuring key', OPTIONS, "const { 'fetch': f } = raw\n  f(1)", /spells fetch/],
    [
      'a quoted destructuring key on globalThis',
      'client.ts',
      "const { 'fetch': f } = globalThis\n  f(1)",
      /spells fetch/
    ],
    [
      'a template destructuring key',
      OPTIONS,
      'const { [`fetch`]: f } = raw\n  f(1)',
      /spells fetch/
    ],
    [
      'a concatenated destructuring key',
      OPTIONS,
      "const { ['fet' + 'ch']: f } = raw\n  f(1)",
      /names a member by an expression/
    ],
    ['a for-of destructuring', OPTIONS, 'for ({ fetch: f } of [raw]) f(1)', /references fetch/],
    ['an array destructuring', OPTIONS, '[{ fetch: f }] = [raw]\n  f(1)', /references fetch/],
    [
      'a destructuring parameter',
      OPTIONS,
      "return (({ 'fetch': f }: any) => f(1))(raw)",
      /spells fetch/
    ],
    [
      'a concatenated element access',
      'client.ts',
      "globalThis['fet' + 'ch']('x')",
      /names a member by an expression/
    ],
    [
      'a variable element access',
      'client.ts',
      "const k = 'x'\n  return globalThis[k]",
      /names a member by an expression/
    ],
    [
      'a template element access',
      'client.ts',
      'return globalThis[`a${o}`]',
      /names a member by an expression/
    ],
    ['a quoted fetch key in an object', OPTIONS, "return { 'fetch': raw.fetch }", /spells fetch/],
    ['a 2nd fetch call', STORE, `${ONE_CALL}\n  ${ONE_CALL}`, /holds 2 fetch calls/],
    ['no fetch call', STORE, 'return 1', /holds 0 fetch calls/],
    [
      'a template method',
      STORE,
      "await (o.fetch ?? globalThis.fetch)('x', { method: `GET` })",
      /method other than/
    ]
  ]) {
    it(`fails ${label}`, () => {
      const result = run({
        [name]: `export async function resolveMetricsAdminOptions(raw: any, o: any) {\n  ${snippet}\n}\n`
      })
      assert.notEqual(result.status, 0, result.output)
      assert.match(result.output, reason)
    })
  }

  // Scenario: a read of the fetch option that is shaped like an allowed one but sits elsewhere.
  // Rule: the three reads are allowed only in resolveMetricsAdminOptions, the frozen return.
  const FN = 'export function resolveMetricsAdminOptions(given: any) {\n  const raw = given as any'
  for (const [label, text] of [
    [
      'in another function',
      'export function other(raw: any) {\n  return raw.fetch === undefined\n}\n'
    ],
    ['in a non-frozen object', `${FN}\n  const x = { fetch: raw.fetch }\n  return x\n}\n`],
    [
      'in a frozen object that is not returned',
      `${FN}\n  Object.freeze({ fetch: raw.fetch })\n  return 1\n}\n`
    ],
    ['in another wrapper call', `${FN}\n  return wrap({ fetch: raw.fetch })\n}\n`],
    ['in another Object method', `${FN}\n  return Object.assign({ fetch: raw.fetch })\n}\n`],
    ['in another receiver method', `${FN}\n  return Other.freeze({ fetch: raw.fetch })\n}\n`],
    ['under another key', `${FN}\n  return Object.freeze({ other: raw.fetch })\n}\n`],
    ['after void', `${FN}\n  return void raw.fetch\n}\n`],
    [
      'in a nested function of the same name',
      'export function outer() {\n  function resolveMetricsAdminOptions(given: any) {\n    const raw = given as any\n    return Object.freeze({ fetch: raw.fetch })\n  }\n  return resolveMetricsAdminOptions(globalThis)\n}\n'
    ],
    [
      'after a shadowing const',
      'export function resolveMetricsAdminOptions(given: any) {\n  const raw: any = globalThis\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with raw as the second parameter',
      'export function resolveMetricsAdminOptions(a: any, raw: any) {\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with raw destructured from the parameter',
      'export function resolveMetricsAdminOptions({ raw }: any) {\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with raw declared twice',
      'export function resolveMetricsAdminOptions(given: any) {\n  const raw = given as any\n  {\n    const raw: any = globalThis\n    return Object.freeze({ fetch: raw.fetch })\n  }\n}\n'
    ],
    [
      'with raw also destructured',
      'export function resolveMetricsAdminOptions(given: any) {\n  const raw = given as any\n  const { raw: other } = globalThis\n  const { raw } = globalThis\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with raw also a parameter',
      'export function resolveMetricsAdminOptions(given: any, raw: any) {\n  const raw = given as any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with no parameter',
      'export function resolveMetricsAdminOptions() {\n  const raw = globalThis as any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with raw as a defaulted parameter',
      'export function resolveMetricsAdminOptions(given: any, raw = given) {\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with raw declared without a value',
      'export function resolveMetricsAdminOptions(given: any) {\n  let raw: any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with raw taken from the second parameter',
      'export function resolveMetricsAdminOptions(a: any, given: any) {\n  const raw = given as any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with raw declared let and reassigned',
      'export function resolveMetricsAdminOptions(given: any) {\n  let raw = given\n  raw = globalThis as any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with raw declared let',
      'export function resolveMetricsAdminOptions(given: any) {\n  let raw = given\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with raw declared var',
      'export function resolveMetricsAdminOptions(given: any) {\n  var raw = given\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with given replaced by the global object',
      'export function resolveMetricsAdminOptions(given: any) {\n  given = globalThis\n  const raw = given as any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with given replaced through a compound assignment',
      'export function resolveMetricsAdminOptions(given: any) {\n  given ||= globalThis\n  const raw = given as any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with given replaced by destructuring',
      'export function resolveMetricsAdminOptions(given: any) {\n  ;({ x: given } = { x: globalThis })\n  const raw = given as any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with given replaced by an array pattern',
      'export function resolveMetricsAdminOptions(given: any) {\n  ;[given] = [globalThis]\n  const raw = given as any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with given replaced by a non-empty object',
      'export function resolveMetricsAdminOptions(given: any) {\n  given = { fetch: 1 }\n  const raw = given as any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    [
      'with given replaced through a cast',
      'export function resolveMetricsAdminOptions(given: any) {\n  ;(given as any) = globalThis\n  const raw = given as any\n  return Object.freeze({ fetch: raw.fetch })\n}\n'
    ],
    ['compared with another identifier', `${FN}\n  return raw.fetch === other\n}\n`],
    [
      'in a function expression of the same name',
      'export const f = function resolveMetricsAdminOptions(given: any) {\n  const raw = given as any\n  return raw.fetch === undefined\n}\n'
    ],
    ['compared with null', `${FN}\n  return raw.fetch === null\n}\n`],
    ['as a string in a call', `${FN}\n  return pick('fetch')\n}\n`],
    [
      'as the wrong error argument',
      `${FN}\n  throw new MetricsAdminConfigError('x', 'fetch')\n}\n`
    ],
    ['as the argument of another error', `${FN}\n  throw new Other('fetch', 'x')\n}\n`]
  ]) {
    it(`fails a fetch option read ${label}`, () => {
      const result = run({ 'metrics-admin.options.ts': text })
      assert.notEqual(result.status, 0, result.output)
      assert.match(result.output, /references fetch|spells fetch/)
    })
  }
  it('fails a string fetch in an array outside the options file', () => {
    const result = run({ 'client.ts': "export const keys = ['fetch']\n" })
    assert.notEqual(result.status, 0, result.output)
    assert.match(result.output, /spells fetch/)
  })

  // Scenario: spellings that erase at build time or name a member by a plain literal.
  // Rule: types and literal element accesses are not value references.
  for (const [label, text] of [
    ['a literal type', "export type Key = 'fetch'\n"],
    ['a type query on a member', 'export type Fn = typeof globalThis.fetch\n'],
    ['an interface method', 'export interface Api {\n  fetch(): void\n}\n'],
    ['an interface property', 'export interface Api {\n  readonly fetch?: typeof fetch\n}\n'],
    ['a template element access', 'export const a = (o: any) => o[`key`]\n'],
    ['a numeric element access', 'export const a = (o: any) => o[0]\n']
  ]) {
    it(`passes ${label}`, () => {
      const result = run({ 'client.ts': text })
      assert.equal(result.status, 0, result.output)
    })
  }

  // Scenario: a wrapper around the option read, exported from the options file.
  // Rule: the read is allowed only inside resolveMetricsAdminOptions returning Object.freeze.
  it('fails an exported wrapper that returns the option', () => {
    const result = run({ [OPTIONS]: 'export const wrap = (raw: any) => ({ fetch: raw.fetch })\n' })
    assert.notEqual(result.status, 0, result.output)
    assert.match(result.output, /references fetch/)
  })

  // Scenario: a value import of anything that could open another channel, in every spelling.
  // Rule: each fails; a type-only import and a relative path pass.
  for (const [label, text] of [
    ['node:http', "import { request } from 'node:http'\n"],
    ['https', "import https from 'https'\n"],
    ['net', "import * as net from 'node:net'\n"],
    ['child_process', "import { spawn } from 'node:child_process'\n"],
    ['undici', "import { fetch } from 'undici'\n"],
    ['export from', "export { request } from 'node:http'\n"],
    ['a require', "const h = require('http')\n"],
    ['a dynamic import', "export const load = () => import('node:http')\n"],
    ['an unreadable dynamic import', 'export const load = (n: string) => import(n)\n'],
    ['an unreadable require', 'const h = require(name)\n'],
    ['import equals', "import h = require('http')\n"]
  ]) {
    it(`fails an import of ${label}`, () => {
      const result = run({ 'client.ts': text })
      assert.notEqual(result.status, 0, result.output)
    })
  }

  it('passes a type-only import, a relative import and @nestjs/common', () => {
    const result = run({
      'client.ts':
        "import type { Server } from 'node:http'\nimport { Inject } from '@nestjs/common'\nimport { x } from './x'\nexport { y } from '../y'\n"
    })
    assert.equal(result.status, 0, result.output)
  })

  // Scenario: other ways to run text or open a channel.
  // Rule: each fails.
  for (const [label, snippet] of [
    ['eval', "eval('1')"],
    ['Function', "new Function('return 1')"],
    ['createRequire', "createRequire('x')"],
    ['Proxy', 'new Proxy({}, {})'],
    ['XMLHttpRequest', 'new XMLHttpRequest()'],
    ['WebSocket', "new WebSocket('ws://x')"],
    ['EventSource', "new EventSource('x')"],
    ['Request', "new Request('x', { method: 'GET' })"],
    ['Worker', "new Worker('x')"],
    ['sendBeacon', "navigator.sendBeacon('x')"],
    ['__proto__', 'o.__proto__.x = 1']
  ]) {
    it(`fails ${label}`, () => {
      const result = run(body(snippet))
      assert.notEqual(result.status, 0, result.output)
    })
  }

  // Scenario: a method property that is not GET on any object, even one not passed to fetch yet.
  // Rule: fails, since it can be passed on later.
  it('fails a method property that is not GET anywhere', () => {
    const result = run({ 'client.ts': "export const init = { method: 'DELETE' }\n" })
    assert.notEqual(result.status, 0, result.output)
    assert.match(result.output, /method other than the literal 'GET'/)
  })

  // Scenario: the options file reading the option is the only exempt reference.
  // Rule: the same read in another file fails.
  it('fails reading the fetch option outside the options file', () => {
    const result = run({ 'other.ts': 'export const f = (raw: { fetch?: unknown }) => raw.fetch\n' })
    assert.notEqual(result.status, 0, result.output)
    assert.match(result.output, /references fetch other than/)
  })

  // Scenario: the one allowed read of the fetch option is copied out through a generic function,
  // so a call through the copy is never judged. Rule: an object literal holding the option is
  // allowed only as the operand of `return Object.freeze(...)`; every other place it lands fails.
  for (const [label, snippet] of [
    [
      'a copy through Object.values',
      "const f = Object.values({ fetch: raw.fetch })[0] as typeof fetch\n  void f('x', { method: 'GET' })"
    ],
    [
      'a copy through Object.values with a quoted key',
      "const f = Object.values({ 'fetch': raw.fetch })[0] as typeof fetch\n  void f('x', { method: 'GET' })"
    ],
    [
      'a destructured copy through Object.values',
      "const [f] = Object.values({ fetch: raw.fetch }) as [typeof fetch]\n  void f('x', { method: 'GET' })"
    ],
    [
      'a frozen literal that is kept, not returned',
      'const kept = Object.freeze({ fetch: raw.fetch })\n  void Object.values(kept)\n  return kept'
    ],
    ['a returned call that is not Object.freeze', 'return Object.values({ fetch: raw.fetch })'],
    ['a returned freeze of another object', 'return Other.freeze({ fetch: raw.fetch })'],
    [
      'a second key holding the option',
      'return Object.freeze({ fetch: raw.fetch, leaked: raw.fetch })'
    ],
    ['a Reflect.get read', "const f = Reflect.get(raw, 'fetch')\n  void f('x', { method: 'GET' })"],
    [
      'a computed key read',
      "const f = raw['fe' + 'tch'] as typeof fetch\n  void f('x', { method: 'GET' })"
    ]
  ]) {
    it(`fails ${label} in the options function`, () => {
      const result = run({
        'metrics-admin.options.ts': [
          'export function resolveMetricsAdminOptions(given: unknown) {',
          '  const raw = given as { fetch?: unknown }',
          `  ${snippet}`,
          '  return Object.freeze({ fetch: raw.fetch })',
          '}',
          ''
        ].join('\n')
      })
      assert.notEqual(result.status, 0, result.output)
      assert.match(result.output, /options\.ts:\d+/)
    })
  }

  // Scenario: the gate is pointed at a nested directory.
  // Rule: nested sources are read.
  it('reads nested directories', () => {
    const result = run({ 'deep/er/client.ts': "fetch('x', { method: 'POST' })\n" })
    assert.notEqual(result.status, 0, result.output)
    assert.match(result.output, /deep\/er\/client\.ts/)
  })
})
