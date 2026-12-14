/**
 * @fileoverview A wait a caller can leave: the signal ends the wait, never the work.
 * @layer Utility
 */
import { settleFirst } from './settle'

/**
 * Wait for `work`, or stop waiting when the signal aborts; the work itself goes on.
 *
 * @param work - What is waited for. It is not started under a signal already aborted.
 * @param signal - Ends the wait with its reason.
 * @returns What `work` answers.
 * @throws The signal's reason when it aborts, or what `work` threw.
 */
export function untilAborted<T>(
  work: () => Promise<T>,
  signal: AbortSignal | undefined
): Promise<T> {
  if (signal === undefined) return work()
  signal.throwIfAborted()
  return settleFirst(work, (_win, lose) => {
    const abort = (): void => lose(signal.reason)
    signal.addEventListener('abort', abort)
    return () => signal.removeEventListener('abort', abort)
  })
}
