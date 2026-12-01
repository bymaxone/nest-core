/**
 * Records `process.exit` inside the test suites and fails the test that made the call, instead of
 * ending the process.
 *
 * Layer: test support, loaded through `setupFilesAfterEnv` in `jest.config.ts`, `jest.e2e.config.ts`
 * and `jest.coverage.config.ts`, so every spec runs under it.
 *
 * Jest reports a `process.exit` call and then lets it end the worker, and the mutation runner records
 * a worker that ends that way as a crash, not as a failed test. The shutdown deadline calls
 * `process.exit` from a timer, so a mutant that arms the deadline when none is configured ends every
 * worker that runs it. Throwing does not help: a timer that fires after its test has finished has no
 * test to fail, and the error ends the worker as an uncaught exception. So the call only records its
 * code and returns; the `afterEach` and `afterAll` below fail the test, or the file, during which it
 * was recorded. A spec that expects the call replaces this function with
 * `jest.spyOn(process, 'exit')`, and `restoreMocks` puts it back afterwards. Each test file gets its
 * own copy of `process`, so the worker's own exit is not affected.
 */
const recorded: string[] = []

function recordExit(code?: string | number | null): void {
  recorded.push(String(code))
}

function failIfRecorded(): void {
  if (recorded.length === 0) return
  const codes = recorded.splice(0).join(', ')
  throw new Error(`process.exit was called inside a test suite (code ${codes})`)
}

process.exit = recordExit as typeof process.exit

afterEach(failIfRecorded)
afterAll(failIfRecorded)
