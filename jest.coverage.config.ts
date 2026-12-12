import type { Config } from 'jest'

/**
 * Aggregated Jest configuration for unit + e2e coverage.
 *
 * Discovers both unit specs in `src/` and e2e specs in `test/e2e/` in a single
 * Jest run, and instruments every source file under `src/` regardless of which
 * suite touched it. Lines covered exclusively by e2e tests count toward the
 * 100% threshold, and vice versa.
 *
 * Use this for release-time validation (`pnpm test:cov:all`) and CI gates.
 * Day-to-day development should still prefer the faster `pnpm test:cov`,
 * which only runs the unit suite.
 */
const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: ['<rootDir>/src/**/*.spec.ts', '<rootDir>/test/e2e/**/*.e2e-spec.ts'],
  // This config scans the whole project (rootDir '.'), so exclude build output
  // and Stryker sandboxes: both hold copies of `src/` that share the package's
  // Haste module name, which otherwise crashes jest-haste-map on the
  // `@bymax-one/nest-core` alias.
  modulePathIgnorePatterns: ['<rootDir>/dist/', '<rootDir>/.stryker-tmp/'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  // Mirror the subpath aliases declared in tsconfig.json "paths" so tests and
  // production code resolve the same module instance; a dual-package hazard
  // would make `instanceof` checks return false across subpath boundaries.
  moduleNameMapper: {
    '^@bymax-one/nest-core$': '<rootDir>/src/index.ts',
    '^@bymax-one/nest-core/pagination$': '<rootDir>/src/pagination/index.ts',
    '^@bymax-one/nest-core/health$': '<rootDir>/src/health/index.ts',
    '^@bymax-one/nest-core/openapi$': '<rootDir>/src/openapi/index.ts',
    '^@bymax-one/nest-core/metrics$': '<rootDir>/src/metrics/index.ts',
    '^@bymax-one/nest-core/http$': '<rootDir>/src/http/index.ts',
    '^@bymax-one/nest-core/metrics-admin$': '<rootDir>/src/metrics-admin/index.ts',
    '^@bymax-one/nest-core/capabilities$': '<rootDir>/src/capabilities/index.ts',
    '^@bymax-one/nest-core/admin$': '<rootDir>/src/admin/index.ts'
  },
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        tsconfig: '<rootDir>/tsconfig.e2e.json'
      }
    ]
  },
  // Specs, shared test scaffolding and declaration files are not production code.
  collectCoverageFrom: [
    'src/**/*.ts',
    '!src/**/*.spec.ts',
    '!src/**/*.test.ts',
    '!src/**/__tests__/**',
    '!src/**/*.d.ts'
  ],
  coverageReporters: ['text', 'lcov', 'clover'],
  coverageThreshold: {
    global: {
      branches: 100,
      functions: 100,
      lines: 100,
      statements: 100
    }
  },
  // Binds every port-only `listen` to the IPv4 loopback address, so a request is never answered by
  // another process's server on the same port (macOS). The reasoning is in
  // test/support/loopback-listen.ts.
  setupFiles: ['<rootDir>/test/jest.loopback-listen.ts'],
  // `process.exit` fails the test that called it instead of ending the worker; the reasoning is in
  // test/jest.process-exit.ts.
  setupFilesAfterEnv: ['<rootDir>/test/jest.process-exit.ts'],
  testTimeout: 30_000,
  maxWorkers: '50%',
  clearMocks: true,
  restoreMocks: true,
  // A `testMatch` that matches nothing fails the run instead of passing it.
  passWithNoTests: false
}

export default config
