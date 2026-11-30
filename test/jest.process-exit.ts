/**
 * Makes `process.exit` throw inside the test suites instead of ending the process.
 *
 * Layer: test support, loaded through `setupFiles` in `jest.config.ts`, `jest.e2e.config.ts` and
 * `jest.coverage.config.ts`, so every spec runs under it.
 *
 * Jest reports a `process.exit` call and then lets it end the worker. The mutation runner records a
 * worker that ends that way as a crash, not as a failed test. The shutdown deadline calls
 * `process.exit` from a timer, so a mutant that arms the deadline when none is configured ends
 * every worker that runs it. Throwing instead fails the suite that reached the call and keeps the
 * worker alive. A spec that expects the call replaces this function with
 * `jest.spyOn(process, 'exit')`, and `restoreMocks` puts it back afterwards. Each test file gets
 * its own copy of `process`, so the worker's own exit is not affected.
 */
process.exit = (code?: string | number | null): never => {
  throw new Error(`process.exit(${String(code)}) was called inside a test suite`)
}
