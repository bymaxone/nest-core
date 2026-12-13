/**
 * Unit tests for module-options resolution and immutability.
 *
 * Layer: unit.
 * Goal: prove `normalizeCoreOptions` applies the documented defaults, merges
 * partial input per feature without dropping siblings, keeps unset optional
 * fields absent, and deep-freezes the result so configuration cannot drift at
 * runtime.
 * Mocks: none (pure function).
 */
import {
  DEFAULT_MAX_BODY_DEPTH,
  BymaxCoreModuleOptions,
  DEFAULT_CORE_OPTIONS,
  normalizeCoreOptions
} from './core.options'

describe('normalizeCoreOptions', () => {
  /**
   * Empty-input defaults.
   *
   * With no consumer input the resolver must yield the exact documented default
   * matrix; this snapshot is the contract every feature relies on.
   */
  it('applies the documented defaults for empty input', () => {
    expect(normalizeCoreOptions()).toEqual({
      envelope: { enabled: true, exposeInternals: false, serverErrorWindowMs: 60000 },
      timing: { enabled: true },
      bodyDepth: { enabled: false, maxDepth: 32 },
      health: {
        enabled: true,
        path: 'health',
        indicatorTimeoutMs: 5000,
        readinessCacheMs: 1000,
        exposeIndicatorErrors: false,
        autoDiscover: false
      },
      metrics: {
        enabled: false,
        path: 'metrics',
        collectDefaultMetrics: true,
        defaultLabels: {},
        scrapeTimeoutMs: 5000
      },
      handlerTimeout: { enabled: false, timeoutMs: 30000, excludePaths: [] },
      shutdown: {},
      openapi: {
        enabled: false,
        suppressedInProduction: false,
        path: 'docs',
        jsonPath: 'docs-json',
        title: 'API',
        description: '',
        version: '1.0.0',
        servers: [],
        securitySchemes: {},
        security: [],
        operationSecurity: {},
        includeCoreSchemas: true
      },
      telemetry: { enabled: false, exposeTraceId: false },
      capabilities: { enabled: false, maxAgeSeconds: 300 }
    })
  })

  /**
   * Unset optional field stays absent.
   *
   * `slowRequestThresholdMs` has no default, so it must not appear as a key on
   * the resolved object rather than being present as `undefined`.
   */
  it('omits slowRequestThresholdMs when the consumer does not set it', () => {
    expect('slowRequestThresholdMs' in normalizeCoreOptions().timing).toBe(false)
  })

  /**
   * Per-feature merge preserves siblings.
   *
   * Overriding one field of one feature must keep that feature's other defaults
   * and must not touch the other features' defaults.
   */
  it('merges a partial feature block without dropping sibling defaults', () => {
    const resolved = normalizeCoreOptions({ health: { path: 'status' } })

    expect(resolved.health).toEqual({
      enabled: true,
      path: 'status',
      indicatorTimeoutMs: 5000,
      readinessCacheMs: 1000,
      exposeIndicatorErrors: false,
      autoDiscover: false
    })
    expect(resolved.metrics.enabled).toBe(false)
    expect(resolved.envelope.enabled).toBe(true)
  })

  /**
   * Every overridable field is honored.
   *
   * A fully-specified input must be reflected verbatim, proving each default is
   * actually overridable (guards against a hard-coded value ignoring input).
   */
  it('honors every explicitly provided field', () => {
    // Built twice, so the result cannot pass by being the very object it was given.
    const given = (): BymaxCoreModuleOptions => ({
      envelope: { enabled: false, exposeInternals: true, serverErrorWindowMs: 5000 },
      timing: { enabled: false, slowRequestThresholdMs: 1000 },
      bodyDepth: { enabled: true, maxDepth: 8 },
      health: {
        enabled: false,
        path: 'hz',
        indicatorTimeoutMs: 250,
        readinessCacheMs: 400,
        exposeIndicatorErrors: true,
        autoDiscover: true
      },
      metrics: {
        enabled: true,
        path: 'prom',
        collectDefaultMetrics: false,
        defaultLabels: { app: 'api' },
        scrapeTimeoutMs: 2500
      },
      handlerTimeout: { enabled: true, timeoutMs: 5000, excludePaths: ['/uploads'] },
      shutdown: { deadlineMs: 20000 },
      telemetry: { enabled: true, exposeTraceId: true },
      capabilities: { enabled: true, maxAgeSeconds: 0 }
    })

    expect(normalizeCoreOptions(given())).toEqual({
      ...given(),
      openapi: {
        enabled: false,
        suppressedInProduction: false,
        path: 'docs',
        jsonPath: 'docs-json',
        title: 'API',
        description: '',
        version: '1.0.0',
        servers: [],
        securitySchemes: {},
        security: [],
        operationSecurity: {},
        includeCoreSchemas: true
      }
    })
  })

  /**
   * Consumer-owned label object is not captured.
   *
   * The resolver must clone `defaultLabels` so deep-freezing the snapshot never
   * freezes the object the consumer passed in.
   */
  it('clones defaultLabels instead of freezing the consumer object', () => {
    const labels = { app: 'api' }
    const resolved = normalizeCoreOptions({ metrics: { defaultLabels: labels } })

    expect(resolved.metrics.defaultLabels).not.toBe(labels)
    expect(Object.isFrozen(labels)).toBe(false)
  })

  /**
   * A configured scrape token is carried onto the resolved options so the
   * controller can enforce it.
   */
  it('carries a configured metrics authToken through resolution', () => {
    const resolved = normalizeCoreOptions({ metrics: { authToken: 's3cret' } })

    expect(resolved.metrics.authToken).toBe('s3cret')
  })

  /**
   * With no token, `authToken` stays absent rather than present-and-`undefined`:
   * an omitted token is the documented open default, not a misconfiguration.
   */
  it('leaves metrics authToken absent when it is omitted', () => {
    const resolved = normalizeCoreOptions({ metrics: {} })

    expect('authToken' in resolved.metrics).toBe(false)
  })

  /**
   * An explicitly configured empty or whitespace-only token is a misconfiguration
   * and must fail closed at boot, not be silently treated as unset — otherwise a
   * deployment that believed it armed authentication would publish its metrics to
   * every caller. Each malformed value must throw.
   */
  it.each([
    ['an empty string', ''],
    ['a single space', ' '],
    ['only whitespace', '  \t ']
  ])('rejects a metrics authToken that is %s', (_label, authToken) => {
    // Assert the whole message so every fragment of the guidance is pinned: a
    // deployment that hits this at boot must be told both what is wrong and the two
    // valid alternatives (leave unset, or set a real token).
    expect(() => normalizeCoreOptions({ metrics: { authToken } })).toThrow(
      '[BymaxCoreModule] "metrics.authToken" was configured empty or whitespace-only. Leave it ' +
        'unset to expose an open /metrics endpoint (protected at the edge), or set a non-empty ' +
        'bearer token to require credentialed scrapes.'
    )
  })

  /**
   * A token surrounded by significant characters is opaque and kept verbatim — only
   * an entirely blank token is rejected, so a real secret is never trimmed.
   */
  it('keeps a non-blank metrics authToken verbatim', () => {
    const resolved = normalizeCoreOptions({ metrics: { authToken: ' s3cret ' } })

    expect(resolved.metrics.authToken).toBe(' s3cret ')
  })

  /**
   * Deep immutability.
   *
   * The snapshot and every nested block must be frozen so no consumer can mutate
   * live configuration after the module is built.
   */
  it('deep-freezes the resolved snapshot and its nested blocks', () => {
    const resolved = normalizeCoreOptions({ metrics: { defaultLabels: { app: 'api' } } })

    expect(Object.isFrozen(resolved)).toBe(true)
    expect(Object.isFrozen(resolved.envelope)).toBe(true)
    expect(Object.isFrozen(resolved.timing)).toBe(true)
    expect(Object.isFrozen(resolved.health)).toBe(true)
    expect(Object.isFrozen(resolved.metrics)).toBe(true)
    expect(Object.isFrozen(resolved.metrics.defaultLabels)).toBe(true)
  })

  /**
   * Mutation is rejected in strict mode.
   *
   * A frozen snapshot must throw on write; specs run as ES modules (strict), so
   * the assignment is expected to throw rather than silently no-op.
   */
  it('throws when a nested field is mutated', () => {
    const resolved = normalizeCoreOptions()

    expect(() => {
      ;(resolved.health as { path: string }).path = 'hacked'
    }).toThrow()
  })

  /**
   * DEFAULT_CORE_OPTIONS mirrors the empty-input resolution.
   *
   * The exported constant must equal a fresh default resolution and be frozen,
   * so consumers can rely on it as the canonical default snapshot.
   */
  it('exposes DEFAULT_CORE_OPTIONS as the frozen default resolution', () => {
    expect(DEFAULT_CORE_OPTIONS).toEqual(normalizeCoreOptions())
    expect(Object.isFrozen(DEFAULT_CORE_OPTIONS)).toBe(true)
  })
})

describe('normalizeCoreOptions, openapi block', () => {
  const originalNodeEnv = process.env['NODE_ENV']

  afterEach(() => {
    // Restored explicitly: `restoreMocks` does not reach process.env, and a
    // leaked value would silently change how every later spec resolves.
    process.env['NODE_ENV'] = originalNodeEnv
  })

  /**
   * Every overridable OpenAPI field is honored.
   *
   * Each documented option must reach the snapshot unchanged in a
   * non-production runtime, so a consumer's document metadata is what the
   * bootstrap helper actually publishes.
   */
  it('honors every supplied field outside production', () => {
    process.env['NODE_ENV'] = 'development'

    const resolved = normalizeCoreOptions({
      openapi: {
        enabled: true,
        path: 'reference',
        jsonPath: 'reference.json',
        title: 'Billing API',
        description: 'Invoices and payments',
        version: '2.4.0',
        servers: [{ url: 'https://api.example.com', description: 'production' }],
        securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
        security: [{ bearer: [] }],
        operationSecurity: { 'POST /auth/login': [] },
        includeCoreSchemas: false
      }
    })

    expect(resolved.openapi).toEqual({
      enabled: true,
      suppressedInProduction: false,
      path: 'reference',
      jsonPath: 'reference.json',
      title: 'Billing API',
      description: 'Invoices and payments',
      version: '2.4.0',
      servers: [{ url: 'https://api.example.com', description: 'production' }],
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer' } },
      security: [{ bearer: [] }],
      operationSecurity: { 'POST /auth/login': [] },
      includeCoreSchemas: false
    })
  })

  /**
   * A supplied operation-id factory survives resolution by reference.
   *
   * Every other option is deep-cloned so the frozen snapshot cannot reach into
   * a consumer's object; a function cannot be cloned at all, and carrying it by
   * reference is the only way it reaches the document scan. Asserted on
   * identity because a copy would silently stop being the consumer's factory.
   */
  it('carries an operation-id factory through by reference', () => {
    const factory = (controllerKey: string, methodKey: string): string =>
      `${controllerKey}-${methodKey}`

    const resolved = normalizeCoreOptions({ openapi: { operationIdFactory: factory } })

    expect(resolved.openapi.operationIdFactory).toBe(factory)
  })

  /**
   * Production overrides the consumer's request.
   *
   * The first of the two production guards: asking for the document in
   * production must resolve to disabled, and must record that the refusal
   * happened so the bootstrap helper can warn instead of staying silent.
   */
  it('forces the feature off and records the refusal in production', () => {
    process.env['NODE_ENV'] = 'production'

    const resolved = normalizeCoreOptions({ openapi: { enabled: true } })

    expect(resolved.openapi.enabled).toBe(false)
    expect(resolved.openapi.suppressedInProduction).toBe(true)
  })

  /**
   * An unrecognized runtime is production.
   *
   * Fail-closed: a deployment that never set `NODE_ENV`, or set it to something
   * this package does not know, must not publish its API surface.
   */
  it('treats an unset environment as production', () => {
    delete process.env['NODE_ENV']

    const resolved = normalizeCoreOptions({ openapi: { enabled: true } })

    expect(resolved.openapi.enabled).toBe(false)
    expect(resolved.openapi.suppressedInProduction).toBe(true)
  })

  /**
   * A declared environment answers where the process declared nothing.
   *
   * The case the option exists for: an application that validates its own
   * `APP_ENV` and never sets `NODE_ENV` was classified as production because
   * absence was the only evidence, and earned a refusal it never asked for.
   */
  it('resolves the feature on from a declared environment when NODE_ENV is unset', () => {
    delete process.env['NODE_ENV']

    const resolved = normalizeCoreOptions({
      openapi: { enabled: true },
      environment: 'development'
    })

    expect(resolved.openapi.enabled).toBe(true)
    expect(resolved.openapi.suppressedInProduction).toBe(false)
    expect(resolved.environment).toBe('development')
  })

  /**
   * A declared environment cannot overrule a process that named its own.
   *
   * The property that keeps the option from being an override: with
   * `NODE_ENV=production` set, no configured value serves the document. If this
   * reverses, a single line of options publishes an internal API surface in a
   * deployment that already identified itself.
   */
  it('keeps the feature suppressed when NODE_ENV names production', () => {
    process.env['NODE_ENV'] = 'production'

    const resolved = normalizeCoreOptions({
      openapi: { enabled: true },
      environment: 'development'
    })

    expect(resolved.openapi.enabled).toBe(false)
    expect(resolved.openapi.suppressedInProduction).toBe(true)
  })

  /**
   * An unrecognized declared environment is production, like any other.
   *
   * The declaration enters the same fail-closed classification as `NODE_ENV`;
   * it is a second source for the value, never a second set of rules.
   */
  it('treats an unrecognized declared environment as production', () => {
    delete process.env['NODE_ENV']

    const resolved = normalizeCoreOptions({ openapi: { enabled: true }, environment: 'staging' })

    expect(resolved.openapi.enabled).toBe(false)
    expect(resolved.openapi.suppressedInProduction).toBe(true)
  })

  /**
   * Declaring nothing leaves no member on the snapshot.
   *
   * `exactOptionalPropertyTypes` is on, and every other optional member of the
   * resolved snapshot is absent rather than explicitly undefined; a member
   * present with an undefined value would be a shape no other option produces.
   */
  it('carries no environment member when none was declared', () => {
    const resolved = normalizeCoreOptions({ openapi: { enabled: true } })

    expect(resolved).not.toHaveProperty('environment')
  })

  /**
   * Silence when nothing was asked for.
   *
   * A consumer who never enabled the feature must not be marked as suppressed
   * in production, because the bootstrap helper keys its warning on that flag
   * and an application that opted out should boot quietly.
   */
  it('does not mark the feature suppressed when it was never requested', () => {
    process.env['NODE_ENV'] = 'production'

    const resolved = normalizeCoreOptions({ openapi: { title: 'API' } })

    expect(resolved.openapi.enabled).toBe(false)
    expect(resolved.openapi.suppressedInProduction).toBe(false)
  })

  /**
   * Consumer-owned inputs are copied, never captured.
   *
   * The snapshot is deep-frozen, so a server list or security-scheme map that
   * was copied by reference would freeze an object the consumer still owns and
   * may reuse elsewhere.
   */
  it('clones servers and security schemes instead of freezing the consumer objects', () => {
    process.env['NODE_ENV'] = 'test'
    const servers = [{ url: 'https://api.example.com' }]
    const securitySchemes = { bearer: { type: 'http', scheme: 'bearer' } }

    const resolved = normalizeCoreOptions({ openapi: { servers, securitySchemes } })

    expect(resolved.openapi.servers).toEqual(servers)
    expect(resolved.openapi.servers[0]).not.toBe(servers[0])
    expect(resolved.openapi.securitySchemes).toEqual(securitySchemes)
    expect(resolved.openapi.securitySchemes['bearer']).not.toBe(securitySchemes.bearer)
    expect(Object.isFrozen(servers[0])).toBe(false)
    expect(Object.isFrozen(securitySchemes.bearer)).toBe(false)
    expect(Object.isFrozen(resolved.openapi.servers[0])).toBe(true)
  })

  /**
   * An absent server description stays absent.
   *
   * `exactOptionalPropertyTypes` distinguishes a missing key from one set to
   * `undefined`, and a serialized document must not carry a `description: null`
   * for a server that never had one.
   */
  it('omits the server description key when none was supplied', () => {
    const resolved = normalizeCoreOptions({
      openapi: { servers: [{ url: 'https://api.example.com' }] }
    })

    expect(resolved.openapi.servers[0]).not.toHaveProperty('description')
  })
})

describe('envelope.serverErrorWindowMs', () => {
  const MAX_TIMER_DELAY = 2 ** 31 - 1

  it.each([1, 60_000, MAX_TIMER_DELAY])('accepts %p', (serverErrorWindowMs) => {
    expect(
      normalizeCoreOptions({ envelope: { serverErrorWindowMs } }).envelope.serverErrorWindowMs
    ).toBe(serverErrorWindowMs)
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
    'rejects %p at boot, naming the option',
    (serverErrorWindowMs) => {
      expect(() => normalizeCoreOptions({ envelope: { serverErrorWindowMs } })).toThrow(
        `envelope.serverErrorWindowMs must be a positive safe integer, received ${String(serverErrorWindowMs)}`
      )
    }
  )

  it.each([MAX_TIMER_DELAY + 1, Number.MAX_SAFE_INTEGER])(
    'refuses %p, which a timer would clamp to one millisecond',
    (serverErrorWindowMs) => {
      expect(() => normalizeCoreOptions({ envelope: { serverErrorWindowMs } })).toThrow(
        `envelope.serverErrorWindowMs must be a positive integer of at most ${MAX_TIMER_DELAY}, received ${serverErrorWindowMs}`
      )
    }
  )
})

describe('health.readinessCacheMs', () => {
  it.each([0, 1, 1000])('accepts %p', (readinessCacheMs) => {
    expect(normalizeCoreOptions({ health: { readinessCacheMs } }).health.readinessCacheMs).toBe(
      readinessCacheMs
    )
  })

  it.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
    'rejects %p at boot',
    (readinessCacheMs) => {
      expect(() => normalizeCoreOptions({ health: { readinessCacheMs } })).toThrow(
        /health\.readinessCacheMs must be a non-negative safe integer/
      )
    }
  )
})

describe('limits that must be positive safe integers', () => {
  const cases: Array<[string, (value: number) => unknown]> = [
    [
      'health.indicatorTimeoutMs',
      (value) => normalizeCoreOptions({ health: { indicatorTimeoutMs: value } })
    ],
    [
      'timing.slowRequestThresholdMs',
      (value) => normalizeCoreOptions({ timing: { slowRequestThresholdMs: value } })
    ]
  ]

  describe.each(cases)('%s', (name, build) => {
    it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
      'rejects %p at boot, naming the option',
      (value) => {
        expect(() => build(value)).toThrow(
          `${name} must be a positive safe integer, received ${String(value)}`
        )
      }
    )

    it.each([1, 250, 2 ** 31 - 1])('accepts %p', (value) => {
      expect(() => build(value)).not.toThrow()
    })
  })

  it.each([
    [
      'timing.slowRequestThresholdMs',
      () =>
        normalizeCoreOptions({ timing: { slowRequestThresholdMs: Number.MAX_SAFE_INTEGER } }).timing
          .slowRequestThresholdMs
    ],
    [
      'bodyDepth.maxDepth',
      () =>
        normalizeCoreOptions({ bodyDepth: { maxDepth: Number.MAX_SAFE_INTEGER } }).bodyDepth
          .maxDepth
    ]
  ])(
    '%s is a comparison, not a timer, so it accepts the largest safe integer',
    (_name, resolve) => {
      /* Only the option that feeds setTimeout is capped at 2**31 - 1. */
      expect(resolve()).toBe(Number.MAX_SAFE_INTEGER)
    }
  )

  it('keeps timing.slowRequestThresholdMs unset by default', () => {
    expect(normalizeCoreOptions().timing).toEqual({ enabled: true })
  })
})

describe('health.indicatorTimeoutMs feeds a timer', () => {
  /* Node clamps a delay above 2**31 - 1 to 1 ms, so the indicator would time out at once. */
  const MAX_TIMER_DELAY = 2 ** 31 - 1

  it('accepts the longest delay a timer honours', () => {
    expect(
      normalizeCoreOptions({ health: { indicatorTimeoutMs: MAX_TIMER_DELAY } }).health
        .indicatorTimeoutMs
    ).toBe(MAX_TIMER_DELAY)
  })

  it.each([MAX_TIMER_DELAY + 1, Number.MAX_SAFE_INTEGER])(
    'refuses %p at boot, naming the option',
    (value) => {
      expect(() => normalizeCoreOptions({ health: { indicatorTimeoutMs: value } })).toThrow(
        `health.indicatorTimeoutMs must be a positive integer of at most ${MAX_TIMER_DELAY}, received ${value}`
      )
    }
  )
})

describe('metrics.scrapeTimeoutMs', () => {
  const MAX_TIMER_DELAY = 2 ** 31 - 1

  it('defaults to 5000', () => {
    expect(normalizeCoreOptions().metrics.scrapeTimeoutMs).toBe(5000)
  })

  it.each([1, 5000, MAX_TIMER_DELAY])('accepts %p', (scrapeTimeoutMs) => {
    expect(normalizeCoreOptions({ metrics: { scrapeTimeoutMs } }).metrics.scrapeTimeoutMs).toBe(
      scrapeTimeoutMs
    )
  })

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53])(
    'rejects %p at boot, naming the option',
    (scrapeTimeoutMs) => {
      expect(() => normalizeCoreOptions({ metrics: { scrapeTimeoutMs } })).toThrow(
        `metrics.scrapeTimeoutMs must be a positive safe integer, received ${String(scrapeTimeoutMs)}`
      )
    }
  )

  it.each([MAX_TIMER_DELAY + 1, Number.MAX_SAFE_INTEGER])(
    'refuses %p, which a timer would clamp to one millisecond',
    (scrapeTimeoutMs) => {
      expect(() => normalizeCoreOptions({ metrics: { scrapeTimeoutMs } })).toThrow(
        `metrics.scrapeTimeoutMs must be a positive integer of at most ${MAX_TIMER_DELAY}, received ${scrapeTimeoutMs}`
      )
    }
  )

  it.each([0, 1, 86_400])('accepts a public document max-age of %d seconds', (maxAgeSeconds) => {
    expect(
      normalizeCoreOptions({ capabilities: { maxAgeSeconds } }).capabilities.maxAgeSeconds
    ).toBe(maxAgeSeconds)
  })

  it.each([-1, 86_401, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    'refuses a public document max-age of %d',
    (maxAgeSeconds) => {
      expect(() => normalizeCoreOptions({ capabilities: { maxAgeSeconds } })).toThrow(
        'capabilities.maxAgeSeconds'
      )
    }
  )

  it.each([
    [{ capabilities: 1 }, 'capabilities must be an object, received 1'],
    [
      { capabilities: { maxAgeSeconds: -1 } },
      'capabilities.maxAgeSeconds must be an integer from 0 to 86400, received -1'
    ],
    [{ capabilities: { enabled: 1 } }, 'capabilities.enabled must be true or false, received 1']
  ])('says what a capability option has to be: %j', (given, message) => {
    expect(() => normalizeCoreOptions(given as never)).toThrow(message)
  })

  it('publishes the default depth ceiling under the name the options module keeps', () => {
    expect(DEFAULT_MAX_BODY_DEPTH).toBe(32)
  })
})
