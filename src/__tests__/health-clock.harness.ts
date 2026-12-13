/**
 * @fileoverview A clock the spec moves, and indicators that take a stated time on it.
 * @layer test support
 */
import type { HealthIndicatorResult, IHealthIndicator } from '../health/health.interfaces'
import type { MonotonicClock } from '../timing/timing.clock'

/** A monotonic clock that only the indicators move. */
export class HandClock implements MonotonicClock {
  private at = 1_000

  now(): number {
    return this.at
  }

  advance(milliseconds: number): void {
    this.at += milliseconds
  }
}

/** An indicator that moves the clock by `takes`, then answers or throws what the spec set. */
export class TimedIndicator implements IHealthIndicator {
  calls = 0
  takes = 0
  answer: () => HealthIndicatorResult = () => ({ status: 'up' })

  constructor(
    readonly name: string,
    private readonly clock: HandClock
  ) {}

  check(): Promise<HealthIndicatorResult> {
    this.calls += 1
    this.clock.advance(this.takes)
    return new Promise((resolve) => resolve(this.answer()))
  }
}
