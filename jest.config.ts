import type { Config } from 'jest'

/**
 * Unit-test Jest configuration.
 *
 * Discovers specs co-located with source under `src/` and enforces the 100%
 * coverage floor on every axis. This is the fast, day-to-day suite; the
 * aggregated unit + e2e run lives in `jest.coverage.config.ts`.
 *
 * NestJS 12 ships ES modules only, so every script and the Stryker runner start Node with
 * `--experimental-vm-modules`. Cold mutation runs under the flag have shown far more out-of-memory
 * runner restarts and Timeouts than runs without it (101 restarts against 1, 317 Timeouts against
 * 138), so read a rise in either as the flag's cost before reading it as a weaker suite.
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
    '^@bymax-one/nest-core/http$': '<rootDir>/http/index.ts',
    '^@bymax-one/nest-core/metrics-admin$': '<rootDir>/metrics-admin/index.ts',
    '^@bymax-one/nest-core/capabilities$': '<rootDir>/capabilities/index.ts',
    '^@bymax-one/nest-core/admin$': '<rootDir>/admin/index.ts'
  },
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/../tsconfig.jest.json'
      }
    ]
  },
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
