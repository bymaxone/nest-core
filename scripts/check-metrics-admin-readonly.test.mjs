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
        'export function f(raw: { fetch?: unknown }) {',
        "  if (raw.fetch !== undefined && typeof raw.fetch !== 'function') throw new Error('x')",
        '  if (raw.fetch === undefined) return {}',
        '  return { fetch: raw.fetch }',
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
      assert.match(result.output, /references fetch other than|calls fetch/)
    })
  }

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
    assert.match(result.output, /references fetch other than by calling it/)
  })

  // Scenario: the gate is pointed at a nested directory.
  // Rule: nested sources are read.
  it('reads nested directories', () => {
    const result = run({ 'deep/er/client.ts': "fetch('x', { method: 'POST' })\n" })
    assert.notEqual(result.status, 0, result.output)
    assert.match(result.output, /deep\/er\/client\.ts/)
  })
})
