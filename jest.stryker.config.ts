import type { Config } from 'jest'

// Explicit `.ts` extension: Stryker loads this config in its sandbox under Node,
// where native-TS ESM requires the extension on relative imports (an extensionless
// './jest.config' throws ERR_MODULE_NOT_FOUND and aborts the whole mutation run).
import base from './jest.config.ts'

/**
 * Specs a mutation run does not run: each tests a repository script or the documentation and
 * imports only Node built-ins and the TypeScript compiler, so it loads no module under `src` and
 * can neither cover nor kill a mutant. `pnpm test`, `test:cov` and the `check:*` gates still run
 * every one. A spec belongs here only while it imports nothing from `src`. Each entry is the
 * whole file name as a pattern: an escaped dot and an end anchor, so a sibling spec whose name
 * begins the same way is not matched.
 */
const SCRIPT_AND_DOC_SPECS = [
  // Gate for the 50-line limit: the baseline comparison.
  '<rootDir>/check-function-length\\.baseline\\.spec\\.ts$',
  // Gate for the 50-line limit: what is measured and how test bodies are told apart.
  '<rootDir>/check-function-length\\.spec\\.ts$',
  // Development tool that mutates `as const` tables one entry at a time.
  '<rootDir>/mutate-const-tables\\.spec\\.ts$',
  // Gate that requires a purpose and a layer in every spec header.
  '<rootDir>/check-spec-headers\\.spec\\.ts$',
  // README completeness against the public interfaces, read through the compiler.
  '<rootDir>/readme\\.fields\\.spec\\.ts$',
  // Gate for the 800-line file limit.
  '<rootDir>/check-file-length\\.spec\\.ts$'
]

/**
 * Stryker-only Jest configuration.
 *
 * Wraps the base unit-test config (`jest.config.ts`) with Stryker's
 * instrumented Node test environment so that `coverageAnalysis: "perTest"`
 * can map every mutant to the exact tests that cover it. The base config is
 * left untouched (its `testEnvironment` stays the plain `'node'`) so that a
 * normal `pnpm test` never depends on the mutation-testing toolchain.
 *
 * Only used by `stryker run` through `jest.configFile` in `stryker.config.json`.
 *
 * `watchman` is off so that a mutation run never depends on the state of a shared watchman
 * daemon. Jest then always uses its own file crawler, the one it already falls back to when
 * the daemon cannot start a watch.
 */
const config: Config = {
  ...base,
  testEnvironment: '@stryker-mutator/jest-runner/jest-env/node',
  testPathIgnorePatterns: ['/node_modules/', ...SCRIPT_AND_DOC_SPECS],
  watchman: false
}

export default config
