/**
 * @fileoverview Whether `applyBymaxOpenApi` mounted the document in this application. One instance
 * per container, marked after the mount and read on each request.
 * @layer Service
 */
import { Injectable } from '@nestjs/common'

import type { ResolvedCoreOptions } from '../core.options'
import { isProductionRuntime, runtimeEnvironmentName } from '../runtime.environment'

/** The record of the mount. */
@Injectable()
export class OpenApiServedState {
  private served = false

  /** Record that the document was mounted. */
  markServed(): void {
    this.served = true
  }

  /**
   * @param options - Resolved core options.
   * @returns Whether the document is enabled, was mounted, and the runtime is not production.
   */
  isServed(options: ResolvedCoreOptions): boolean {
    return (
      this.served &&
      options.openapi.enabled &&
      !isProductionRuntime(runtimeEnvironmentName(options.environment))
    )
  }
}
