/**
 * @fileoverview Whether a rate limiter is counting in this application. One instance per container,
 * marked by the limiter while the modules initialize and read when the capabilities are computed.
 * @layer Service
 */
import { Injectable } from '@nestjs/common'

/** The record of the limiter. */
@Injectable()
export class RateLimitState {
  private enabled = false

  /** Record that an enabled limiter is wired. */
  markEnabled(): void {
    this.enabled = true
  }

  /** Whether an enabled limiter is wired. */
  isEnabled(): boolean {
    return this.enabled
  }
}
