import type { Config } from 'jest'

/**
 * Dependencies the suites reach that ship as ES modules only: the Fastify adapter reaches
 * `path-to-regexp` through `@fastify/middie`, and the Fastify e2e specs reach `cookie` through
 * `light-my-request`. Jest's CommonJS runtime cannot `require` an ES module, so ts-jest compiles
 * these to CommonJS.
 *
 * The other way to load them is starting Jest with `--experimental-vm-modules`. The cold mutation
 * runs measured under that flag had 101 out-of-memory runner restarts against 1 without it, and 317
 * Timeouts against 138; `src/object-prototype.ts` alone took 18,654 CPU seconds against 10,959 on
 * the same 227 mutants.
 *
 * An ES-only dependency missing from this list fails its suite with `Must use import to load ES
 * Module`, naming the file to add. The patterns match pnpm's `.pnpm/<name>@<version>` layout.
 */
const ESM_ONLY_DEPENDENCIES = '(?:path-to-regexp|cookie)'

/** Compiles the ES-only dependencies to CommonJS. Spread into every Jest config's `transform`. */
export const esmDependencyTransform: NonNullable<Config['transform']> = {
  [`/node_modules/\\.pnpm/${ESM_ONLY_DEPENDENCIES}@[^/]+/.+\\.js$`]: [
    'ts-jest',
    { tsconfig: { allowJs: true, module: 'CommonJS' } }
  ]
}

/** Leaves every dependency untransformed except the ES-only ones. */
export const esmDependencyTransformIgnorePatterns = [
  `^(?!.*/node_modules/\\.pnpm/${ESM_ONLY_DEPENDENCIES}@).*/node_modules/`
]

/**
 * Unit-test Jest configuration.
 *
 * Discovers specs co-located with source under `src/` and enforces the 100%
 * coverage floor on every axis. This is the fast, day-to-day suite; the
 * aggregated unit + e2e run lives in `jest.coverage.config.ts`.
 */
const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: 'src',
  // rootDir is 'src', so Jest's default coverageDirectory ('<rootDir>/coverage')
  // would write reports into src/coverage, an untracked directory that is not
  // covered by the top-level .gitignore coverage/ rule. Point it back at the
  // project root explicitly.
  coverageDirectory: '<rootDir>/../coverage',
  testMatch: ['**/*.spec.ts', '**/*.test.ts'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  // Mirror the subpath aliases declared in tsconfig.json "paths" so tests
  // exercise the exact same import specifiers that consumers and the tsup
  // bundler use. Without this, tests would need relative imports while build
  // uses package specifiers, an easy source of drift.
  moduleNameMapper: {
    '^@bymax-one/nest-core$': '<rootDir>/index.ts',
    '^@bymax-one/nest-core/pagination$': '<rootDir>/pagination/index.ts',
    '^@bymax-one/nest-core/health$': '<rootDir>/health/index.ts',
    '^@bymax-one/nest-core/openapi$': '<rootDir>/openapi/index.ts',
    '^@bymax-one/nest-core/metrics$': '<rootDir>/metrics/index.ts',
    '^@bymax-one/nest-core/http$': '<rootDir>/http/index.ts'
  },
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/../tsconfig.jest.json'
      }
    ],
    ...esmDependencyTransform
  },
  transformIgnorePatterns: esmDependencyTransformIgnorePatterns,
  // Specs, shared test scaffolding and declaration files are not production code.
  collectCoverageFrom: [
    '**/*.ts',
    '!**/*.spec.ts',
    '!**/*.test.ts',
    '!**/__tests__/**',
    '!**/*.d.ts'
  ],
  coverageThreshold: {
    global: {
      branches: 100,
      functions: 100,
      lines: 100,
      statements: 100
    }
  },
  coverageReporters: ['text', 'lcov', 'clover'],
  // Binds every port-only `listen` to the IPv4 loopback address, so a request is never answered by
  // another process's server on the same port (macOS). The reasoning is in
  // test/support/loopback-listen.ts.
  setupFiles: ['<rootDir>/../test/jest.loopback-listen.ts'],
  // `process.exit` fails the test that called it instead of ending the worker; the reasoning is in
  // test/jest.process-exit.ts.
  setupFilesAfterEnv: ['<rootDir>/../test/jest.process-exit.ts'],
  maxWorkers: '50%',
  clearMocks: true,
  restoreMocks: true,
  // A `testMatch` that matches nothing fails the run instead of passing it.
  passWithNoTests: false
}

export default config
