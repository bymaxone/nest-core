/**
 * End-to-end suite: metrics administration against a real Prometheus.
 *
 * Layer: e2e.
 * Goal: prove the series reads work against the store they are written for, not against a stub of
 * it: a counter is served as a rate, a histogram as a quantile, a window with no samples is an empty
 * series and not an error, and a store that goes away is `core.store_unavailable`.
 * Mocks: none. A digest-pinned `prom/prometheus` container scrapes a real Nest application that
 * uses the library. Opt-in, because it needs Docker: set `BYMAX_E2E_PROMETHEUS=1`.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Controller, Get, Module } from '@nestjs/common'
import type { INestApplication } from '@nestjs/common'
import { Test } from '@nestjs/testing'

import { BymaxCoreModule } from '@bymax-one/nest-core'
import {
  CORE_STORE_UNAVAILABLE,
  MetricsAdminModule,
  MetricsSeriesService
} from '@bymax-one/nest-core/metrics-admin'

/** The image, pinned by digest so the suite runs the store it was written against. */
const IMAGE =
  'prom/prometheus@sha256:508729e0e2d18e11fd742a5a5ca70e557b940a93948c3c95fd0123a6fd538b69'

/** A route to scrape traffic from. */
@Controller()
class TrafficController {
  /** Answers at once. */
  @Get('ping')
  ping(): { ok: boolean } {
    return { ok: true }
  }
}

/** A free loopback port, found by binding one and releasing it. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return port
}

/** Runs a `docker` subcommand and returns its trimmed standard output. */
function docker(...args: string[]): string {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

/** Resolves once `check` returns a value, polling until `deadlineMs` passes. */
async function eventually<T>(check: () => Promise<T | undefined>, deadlineMs: number): Promise<T> {
  const end = Date.now() + deadlineMs
  for (;;) {
    const value = await check().catch(() => undefined)
    if (value !== undefined) return value
    if (Date.now() > end) throw new Error('the store never returned the expected series')
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}

/** What the suite starts: the application, the store container and the traffic generator. */
interface Stack {
  readonly app: INestApplication
  readonly directory: string
  readonly container: string
  readonly series: MetricsSeriesService
  readonly traffic: NodeJS.Timeout
}

/** Boots an application that exposes `/metrics` data and reads it back through the library. */
async function startApplication(storePort: number): Promise<INestApplication> {
  @Module({
    imports: [
      BymaxCoreModule.forRoot({ metrics: { enabled: true }, timing: { enabled: true } }),
      MetricsAdminModule.forRootAsync({
        useFactory: () => ({
          storeUrl: `http://127.0.0.1:${storePort}`,
          scrapeIntervalSeconds: 1
        })
      })
    ],
    controllers: [TrafficController]
  })
  class Host {}
  const compiled = await Test.createTestingModule({ imports: [Host] }).compile()
  const app = compiled.createNestApplication()
  await app.listen(0, '0.0.0.0')
  return app
}

/** Starts the pinned Prometheus, configured to scrape the application on `appPort`. */
function startStore(directory: string, appPort: number, storePort: number): string {
  const config = join(directory, 'prometheus.yml')
  writeFileSync(
    config,
    [
      'global: { scrape_interval: 1s, scrape_timeout: 1s }',
      'scrape_configs:',
      '  - job_name: nest-core-e2e',
      `    static_configs: [{ targets: ['host.docker.internal:${appPort}'] }]`,
      ''
    ].join('\n')
  )
  return docker(
    ...['run', '-d', '--rm', '--add-host', 'host.docker.internal:host-gateway'],
    ...['-p', `127.0.0.1:${storePort}:9090`, '-v', `${config}:/etc/prometheus/prometheus.yml:ro`],
    IMAGE
  )
}

/** Brings the whole stack up and waits until the store answers through the library. */
async function startStack(): Promise<Stack> {
  const storePort = await freePort()
  const app = await startApplication(storePort)
  const appPort = (app.getHttpServer().address() as AddressInfo).port
  const directory = mkdtempSync(join(tmpdir(), 'metrics-admin-e2e-'))
  const container = startStore(directory, appPort, storePort)
  const series = app.get(MetricsSeriesService)
  const traffic = setInterval(() => {
    void fetch(`http://127.0.0.1:${appPort}/ping`).catch(() => undefined)
  }, 100)
  const stack = { app, directory, container, series, traffic }
  try {
    await eventually(
      async () => ((await series.describeConfig()).isStoreReachable ? true : undefined),
      60_000
    )
  } catch (error) {
    await stopStack(stack)
    throw error
  }
  return stack
}

/** Stops the traffic, the container (already stopped by the store-down case) and the application. */
async function stopStack(stack: Stack): Promise<void> {
  clearInterval(stack.traffic)
  try {
    docker('stop', '-t', '1', stack.container)
  } catch {
    // the store-down case already stopped it
  }
  await stack.app.close()
  rmSync(stack.directory, { recursive: true, force: true })
}

/** The window the reads use: the last minute. */
const lastMinute = (): { from: number; to: number; stepSeconds: number } => ({
  from: Date.now() - 60_000,
  to: Date.now(),
  stepSeconds: 1
})

/** Reads the request counter until the store has scraped traffic, then checks it is a rate. */
async function expectCounterAsRate(series: MetricsSeriesService): Promise<void> {
  const result = await eventually(async () => {
    const read = await series.querySeries({ metric: 'http_requests_total', ...lastMinute() })
    return read.series.some((entry) => entry.points.some(([, value]) => value > 0))
      ? read
      : undefined
  }, 90_000)

  expect(result.unit).toBe('per_second')
  expect(result.isComplete).toBe(true)
  for (const entry of result.series) {
    for (const [at, value] of entry.points) {
      expect(Number.isFinite(at) && Number.isFinite(value) && value >= 0).toBe(true)
    }
  }
}

/** Reads the duration histogram at the 0.99 quantile once the store has buckets for it. */
async function expectHistogramAsQuantile(series: MetricsSeriesService): Promise<void> {
  const result = await eventually(async () => {
    const read = await series.querySeries({
      metric: 'http_request_duration_seconds',
      quantile: 0.99,
      ...lastMinute()
    })
    return read.series.some((entry) => entry.points.length > 0) ? read : undefined
  }, 90_000)

  expect(result.unit).toBe('seconds')
  for (const entry of result.series) {
    for (const [, value] of entry.points) expect(value).toBeGreaterThanOrEqual(0)
  }
}

/** Reads a window from before the store existed: no points, and no error. */
async function expectEmptyWindow(series: MetricsSeriesService): Promise<void> {
  const to = Date.now() - 3_600_000

  const result = await series.querySeries({
    metric: 'http_requests_total',
    from: to - 60_000,
    to,
    stepSeconds: 10
  })

  expect(result.series.flatMap((entry) => entry.points)).toEqual([])
}

/** Stops the store, then checks the read and the report both say it is gone. */
async function expectStoreDown(stack: Stack): Promise<void> {
  docker('stop', '-t', '1', stack.container)

  await expect(
    stack.series.querySeries({ metric: 'http_requests_total', ...lastMinute() })
  ).rejects.toMatchObject({ response: { code: CORE_STORE_UNAVAILABLE } })
  await expect(stack.series.describeConfig()).resolves.toMatchObject({
    isStoreConfigured: true,
    isStoreReachable: false
  })
}

const describeOptIn = process.env['BYMAX_E2E_PROMETHEUS'] === '1' ? describe : describe.skip

describeOptIn('metrics administration over a real Prometheus', () => {
  let stack: Stack

  beforeAll(async () => {
    stack = await startStack()
  }, 120_000)

  afterAll(async () => {
    if (stack !== undefined) await stopStack(stack)
  }, 60_000)

  it('serves a counter as a per-second rate', () => expectCounterAsRate(stack.series), 120_000)

  it('serves a histogram as a quantile', () => expectHistogramAsQuantile(stack.series), 120_000)

  it(
    'answers a window before the store existed with an empty series',
    () => expectEmptyWindow(stack.series),
    30_000
  )

  it('answers core.store_unavailable once the store is gone', () => expectStoreDown(stack), 60_000)
})
