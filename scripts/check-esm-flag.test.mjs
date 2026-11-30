/**
 * Asserts that no entry point starts Jest with `--experimental-vm-modules`, and that every Jest
 * config compiles the ES-only dependencies to CommonJS instead.
 *
 * Layer: repository tooling, run by `lint`.
 *
 * The cold mutation runs measured under the flag had more out-of-memory runner restarts and
 * Timeouts than those without it; `jest.config.ts` carries the numbers. The configs' transform is
 * what lets the suites load `path-to-regexp` and `cookie` without it.
 *
 * The scripts are compared as whole strings and never parsed: reading shell text for flagged runs
 * accepts whatever the reader does not model. A script that reaches Jest without naming it, through
 * another file, is outside what this sees.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const FLAG = '--experimental-vm-modules'

/** Every script that names Jest, in full. A change to any of them is made here too. */
const PINNED = {
  test: 'jest',
  'test:cov': 'jest --coverage',
  'test:cov:all': 'jest --config jest.coverage.config.ts --coverage',
  'test:e2e': 'jest --config jest.e2e.config.ts',
  'test:watch': 'jest --watch'
}

/** The text at `path`, relative to the repository root. */
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('the scripts that name Jest are exactly the pinned, unflagged ones', () => {
  const named = Object.entries(JSON.parse(read('package.json')).scripts).filter(([, script]) =>
    /jest/i.test(script)
  )
  assert.deepEqual(Object.fromEntries(named), PINNED)
})

test('the Stryker test runner is started without the flag', () => {
  const { testRunnerNodeArgs = [] } = JSON.parse(read('stryker.config.json'))
  assert.ok(!testRunnerNodeArgs.includes(FLAG), `testRunnerNodeArgs carries ${FLAG}`)
})

test('every Jest config compiles the ES-only dependencies', async () => {
  for (const file of [
    'jest.config.ts',
    'jest.coverage.config.ts',
    'jest.e2e.config.ts',
    'jest.stryker.config.ts'
  ]) {
    const { default: config } = await import(new URL(`../${file}`, import.meta.url).href)
    const transforms = Object.entries(config.transform ?? {})
    const ignored = (path) =>
      (config.transformIgnorePatterns ?? []).some((p) => new RegExp(p).test(path))
    for (const name of [
      'path-to-regexp@9.0.0/node_modules/path-to-regexp',
      'cookie@2.0.2/node_modules/cookie'
    ]) {
      const path = `/repo/node_modules/.pnpm/${name}/dist/index.js`
      // Jest applies the first pattern that matches, in key order.
      const selected = transforms.find(([pattern]) => new RegExp(pattern).test(path))
      assert.ok(selected, `${file} does not transform ${name}`)
      const [transformer, options] = [].concat(selected[1])
      assert.equal(transformer, 'ts-jest', `${file} transforms ${name} with ${transformer}`)
      assert.equal(
        options?.tsconfig?.module,
        'CommonJS',
        `${file} does not compile ${name} to CommonJS`
      )
      assert.equal(options?.tsconfig?.allowJs, true, `${file} does not let ts-jest read ${name}`)
      assert.ok(!ignored(path), `${file} ignores ${name}`)
    }
    assert.ok(
      ignored('/repo/node_modules/.pnpm/express@5.2.1/node_modules/express/index.js'),
      `${file} transforms every dependency`
    )
  }
})
