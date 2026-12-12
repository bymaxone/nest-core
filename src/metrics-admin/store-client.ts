/**
 * @fileoverview The read-only client of the Prometheus HTTP API: GET only, a deadline, a streamed
 * response cap, and every failure mapped to one typed error whose message holds no URL, header or
 * response text.
 * @layer Infrastructure
 */
import { notConfigured, StoreFault, storeUnavailable } from './metrics-admin.error'
import type { ResolvedMetricsAdminOptions } from './metrics-admin.options'

/** One series of a matrix result: its labels and `[epoch seconds, sample string]` pairs. */
export interface StoreSeries {
  readonly metric: Readonly<Record<string, string>>
  readonly values: readonly (readonly [number, string])[]
}

/** The shape of a response this client accepts. */
interface Envelope {
  readonly status: unknown
  readonly data?: { readonly resultType?: unknown; readonly result?: unknown }
}

/** Read a response body up to `max` bytes, cancelling the stream past it. */
async function readCapped(response: Response, max: number): Promise<string> {
  const reader = response.body?.getReader()
  if (reader === undefined) throw new StoreFault('response without a body')
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel()
      throw new StoreFault('response over the byte cap')
    }
    chunks.push(value)
  }
  return new TextDecoder().decode(Buffer.concat(chunks))
}

/** Whether `value` is a matrix series as the API documents it. */
function isStoreSeries(value: unknown): value is StoreSeries {
  if (typeof value !== 'object' || value === null) return false
  const { metric, values } = value as { metric?: unknown; values?: unknown }
  return (
    typeof metric === 'object' &&
    metric !== null &&
    Array.isArray(values) &&
    values.every(
      (pair) =>
        Array.isArray(pair) &&
        pair.length === 2 &&
        typeof pair[0] === 'number' &&
        typeof pair[1] === 'string'
    )
  )
}

/** Parse and shape-check a body into series; anything else is an unparseable body. */
function parseMatrix(text: string): StoreSeries[] {
  const body = JSON.parse(text) as Envelope
  if (body.status !== 'success' || body.data?.resultType !== 'matrix')
    throw new StoreFault('unexpected response')
  const result = body.data.result
  if (!Array.isArray(result) || !result.every(isStoreSeries))
    throw new StoreFault('unexpected result')
  return result
}

/** A read-only client over one resolved set of options. */
export class StoreClient {
  constructor(private readonly options: ResolvedMetricsAdminOptions) {}

  /** Whether a store URL was configured. */
  get isConfigured(): boolean {
    return this.options.storeUrl !== undefined
  }

  /**
   * One `GET`, bounded by the deadline, the caller's signal and the byte cap.
   *
   * @returns The response text of a 2xx.
   * @throws {MetricsAdminError} `core.store_unavailable` for every failure, a 400 or 422 included: the query is built here, so a refusal of it is not the caller's.
   */
  private async get(
    path: string,
    params: Readonly<Record<string, string>>,
    signal?: AbortSignal
  ): Promise<string> {
    const { storeUrl, authorization, timeoutMs, maxResponseBytes } = this.options
    if (storeUrl === undefined) throw notConfigured('the metrics store')
    const url = new URL(`${storeUrl}${path}`)
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
    const deadline = AbortSignal.timeout(timeoutMs)
    try {
      const response = await (this.options.fetch ?? globalThis.fetch)(url, {
        method: 'GET',
        redirect: 'error',
        headers: {
          accept: 'application/json',
          ...(authorization === undefined ? {} : { authorization })
        },
        signal: signal === undefined ? deadline : AbortSignal.any([deadline, signal])
      })
      if (!response.ok) throw new StoreFault(`status ${response.status}`)
      return await readCapped(response, maxResponseBytes)
    } catch (cause) {
      throw storeUnavailable(cause)
    }
  }

  /** `GET /api/v1/query_range`, as matrix series. */
  async queryRange(
    query: string,
    startMs: number,
    endMs: number,
    stepSeconds: number,
    signal?: AbortSignal
  ): Promise<StoreSeries[]> {
    const text = await this.get(
      '/api/v1/query_range',
      {
        query,
        start: String(startMs / 1000),
        end: String(endMs / 1000),
        step: String(stepSeconds)
      },
      signal
    )
    try {
      return parseMatrix(text)
    } catch (cause) {
      throw storeUnavailable(cause)
    }
  }

  /** Whether `GET /api/v1/status/buildinfo` answers; never throws. */
  async isReachable(signal?: AbortSignal): Promise<boolean> {
    try {
      const text = await this.get('/api/v1/status/buildinfo', {}, signal)
      return (JSON.parse(text) as Envelope).status === 'success'
    } catch {
      return false
    }
  }
}
