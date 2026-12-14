/**
 * Unit tests for the parts of the guard and the counters an application cannot reach.
 *
 * Layer: unit.
 * Goal: only HTTP is counted, and a metric write the peer refuses changes nothing.
 * Mocks: an execution context, a runtime and a metrics client.
 */
import type { ExecutionContext } from '@nestjs/common'
import type { DiscoveryService, ModuleRef } from '@nestjs/core'

import type { MetricsRegistry, PromClientModule } from '../metrics/metrics.registry'
import { BymaxRateLimitGuard } from './rate-limit.guard'
import { RateLimitMetrics } from './rate-limit.metrics'
import { resolveRateLimitOptions } from './rate-limit.options'
import { RateLimitRuntime } from './rate-limit.runtime'

describe('BymaxRateLimitGuard', () => {
  it('lets a context that is not HTTP through without reading it', async () => {
    const options = resolveRateLimitOptions({
      enabled: true,
      buckets: [{ name: 'main', limit: 1, windowSeconds: 1, isDefault: true }]
    })
    const guard = new BymaxRateLimitGuard({ options } as RateLimitRuntime)
    const context = { getType: () => 'rpc' } as unknown as ExecutionContext

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })
})

describe('RateLimitRuntime', () => {
  it('counts a request with no readable address as unknown', async () => {
    const options = resolveRateLimitOptions({})
    const runtime = new RateLimitRuntime(options, {} as ModuleRef, {} as DiscoveryService)

    await expect(runtime.senderOf({})).resolves.toStrictEqual({
      tracker: 'ip:unknown',
      kind: 'unknown'
    })
  })
})

describe('RateLimitMetrics', () => {
  it('drops a write the client refuses', () => {
    class Refusing {
      inc(): never {
        throw new Error('refused')
      }
    }
    const metrics = new RateLimitMetrics(
      {} as MetricsRegistry,
      { Counter: Refusing } as unknown as PromClientModule
    )

    expect(() => metrics.refused('main', '/a', 'address')).not.toThrow()
    expect(() => metrics.storeFailed('open')).not.toThrow()
  })
})
