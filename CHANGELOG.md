# Changelog

All notable changes to `@bymax-one/nest-core` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

Versioning is **not** strict [SemVer](https://semver.org/spec/v2.0.0.html) while this API is pre-stable: breaking changes ship in minor and patch releases by explicit `@bymax-one` policy, so a version number carries no compatibility information. The **Apply to a derived backend** note, on the entries that carry one, is the compatibility contract — read it, not the number.

The `release.yml` workflow extracts the section matching the pushed `vX.Y.Z` tag
as the GitHub Release body, so each released version needs a matching `## [X.Y.Z]`
heading here.

## [Unreleased]

## [1.9.1] - 2026-12-20

### Added

- `./rate-limit` gains `BYMAX_RATE_LIMIT_EXTERNAL_LIMITER` and `IRateLimitExternalLimiter`: an
  application binds which routes another limiter counts, so two applications built from the same
  controller classes in one process no longer share that decision. The existing metadata
  `BYMAX_RATE_LIMIT_EXTERNAL_LIMITER_METADATA` is unchanged and stays process-wide; the port only
  adds to it. A throw, a
  rejected promise or any answer but `true` counts the route, with the warning
  `CORE_RATE_LIMIT_EXTERNAL_LIMITER_FAILED` at most once each 30 seconds.
  **Apply to a derived backend:** a library that writes the metadata from an option of one
  application should bind the port instead. Nothing changes for an application that binds neither.

## [1.9.0] - 2026-12-16

### Changed

- The OpenAPI document build now refuses a security requirement that names a scheme the served
  document does not define, wherever the requirement came from. Until now only the names in
  `openapi.security` and `openapi.operationSecurity` were checked; a scheme named only by a route
  decorator (for example `@ApiCookieAuth()` without a matching `securitySchemes` entry) or by a
  contributed fragment was served as a reference to nothing, which a generated client reads as
  unauthenticated. The check reads the finished document, so the requirement a client sees is the
  one checked, and it fails once with `schemes`, `operations` and
  `declaredSchemes`. It runs wherever the document is built, as the existing check does.
  **Apply to a derived backend:** an application that boots today with such a decorator or fragment
  now fails when it builds the document. Declare the scheme in `openapi.securitySchemes`, or remove
  the decorator. Nothing changes for a document whose requirements all name defined schemes.

## [1.8.7] - 2026-12-16

### Added

- `./metrics-admin` errors carry the `BYMAX_*` catalogue name of their condition beside the dotted
  code: `MetricsAdminError.catalogue`, and `details.catalogue` in the body on a `400` (a `5xx` body
  keeps the envelope's rule and carries it only with `envelope.exposeInternals`). The invalid query
  maps to the existing `BYMAX_ADMIN_INVALID_QUERY`; `BYMAX_METRICS_ADMIN_LIMIT_EXCEEDED`,
  `BYMAX_METRICS_ADMIN_STORE_UNAVAILABLE` and `BYMAX_METRICS_ADMIN_NOT_CONFIGURED` are new and
  exported from `./metrics-admin`. The wire `code`, the `MetricsAdminErrorCode` union and the `CORE_*`
  values do not change. The names join the `BymaxErrorCode` enum of the OpenAPI schemas, so the
  served document lists them.

### Changed

- The body of a `MetricsAdminError` now always carries `details`. A `400` whose `details` was
  exactly `{ parameter }` now holds `{ catalogue, parameter }`, and a `5xx` that had no `details`
  holds `{ catalogue }` when `envelope.exposeInternals` is on (it is still withheld otherwise). A
  caller that deep-compares `details` sees the added key.

## [1.8.6] - 2026-12-15

### Fixed

- `MetricsSeriesService.querySeries` in `./metrics-admin` no longer refuses every query with
  `core.invalid_query` naming `filters` under `node --frozen-intrinsics`, where the members of
  `Object.prototype` are accessors. The check accepts those keys by name on `Object.prototype` only,
  as a method or an accessor, and still refuses any other accessor or value found on a prototype,
  including a name planted on `Object.prototype`. It decides by name and shape and never runs a
  getter. Without the flag, two inputs change: a non-enumerable accessor under one of the builtin
  names on `Object.prototype` is now accepted, and an own `__proto__` accessor or non-function value
  on a class prototype is now refused, where the earlier check skipped that key.

## [1.8.5] - 2026-12-15

### Added

- `RateLimitAdminService.unblockClient({ entryId, actor, signal? })` in `./admin` clears the counter
  and the block of a client `listTopRefused` shows, and forgets it. It is audited as
  `core.rate_limit.unblock`, the store is not called unless `requested` was recorded, and the store
  key stays private to the record. It answers `{ isCleared }`, or `409
BYMAX_RATE_LIMIT_NOT_CONFIGURED`, `404 BYMAX_RATE_LIMIT_ENTRY_NOT_FOUND`, `400
BYMAX_ADMIN_INVALID_QUERY` and `503 BYMAX_RATE_LIMIT_STORE_UNAVAILABLE`. The package ships no
  controller: restrict the call to the platform administrator.

## [1.8.4] - 2026-12-15

### Added

- `./rate-limit` limits HTTP requests by named buckets:
  `BymaxRateLimitModule`, `@RateLimit()`, `@SkipRateLimit()`, a store port the application binds
  (`BYMAX_RATE_LIMIT_STORE`), an optional identity port and `InMemoryRateLimitStore`. A request past
  its limit answers `429` with `Retry-After`. It is off until `enabled: true`. `./testing` holds the
  conformance suite for a store. `core.rateLimit` reports whether the limiter is on.
- `./admin` reads the rate limiter: `RateLimitAdminService.describe()` answers the configured
  buckets and `listTopRefused()` the most-refused clients of the instance, masked. New options
  `topRefused` and `instanceCount`; `./rate-limit` exports `maskRateLimitClient`.
- `./admin` can run every readiness check on demand: `HealthAdminService.refreshReadiness({ actor })`
  answers the fresh detail and leaves it for the public probe for `readinessCacheMs`. It is audited:
  bind an `IAdminAuditSink` to `BYMAX_ADMIN_AUDIT_SINK`, or every call is refused. New option
  `auditTimeoutMs` (default 2000). While the process drains the call is refused. The package ships
  no route: rate limit the one you mount.

### Fixed

- Ill-formed UTF-16 scopes are refused. An `@Idempotent` route whose `scope` function returns a string
  with a lone surrogate now fails closed with `503` like an empty scope.

## [1.8.3] - 2026-12-14

### Added

- `./admin` lists the documented routes of the deployment, in production too:
  `prepareBymaxRouteCatalogue(app)` builds the OpenAPI document in memory at bootstrap, mounting
  nothing, and `RouteCatalogueService` answers method, path, summary, tags, the accepted security
  schemes and the documented error codes. It needs `@nestjs/swagger` as a production dependency,
  and runs the document's contributors and checks there. Off until `routeCatalogue.enabled`; the
  `core.routeCatalogue` capability reads enabled once a catalogue is prepared.
- `./admin` reads readiness in detail: `HealthAdminService.readReadiness()` answers each check's
  status, latency, instant, cause and filtered `details`, with `degraded` above a threshold you set,
  and `describeConfig()` says how readiness is configured. The public probe answers as before.
- With metrics and health enabled, `bymax_core_health_check_duration_seconds{indicator}` records
  how long each executed check took.
- `HealthTransition.durationMs`: how long the check that changed state took.

### Changed

- A capability contribution whose `package` or `version` holds a character that is not printable
  now fails the boot, as an administration option
  already does.

  **Apply to a derived backend:** nothing, unless a contributor builds either value from input that
  can carry such characters; trim it at the source.

- A readiness failure message that may hold a credential now reads `[redacted]`. This covers the
  health transition sink, the `CORE_HEALTH_DOWN` and `CORE_HEALTH_SINK_FAILED` lines and the `reason` and `detail` of the detailed
  readiness read; `details.error` under `health.exposeIndicatorErrors` is unchanged.

  **Apply to a derived backend:** nothing, unless an alert or a test matches the text of such a
  message; match the check name and `cause.kind` instead. A redacted sink failure also carries no `err.cause`.

### Fixed

- A readiness run started by indicator code while another was starting no longer has its answer
  replaced in the cache by the older run ending after it.

## [1.8.2] - 2026-12-13

### Added

- **`@bymax-one/nest-core/capabilities`: a contract for saying which features a deployment offers.** A provider marked with `@BymaxCapabilityContributor(names)` contributes entries once at boot; `CapabilitiesService`, exported by `BymaxCoreModule`, returns the public ones as booleans with `cache-control` and `etag` headers. A contribution that breaks the contract, or two that collide, fail the boot by name. Off by default: the new `capabilities.enabled` and `capabilities.maxAgeSeconds` options. The package's own `core.openapi` entry is on only once `applyBymaxOpenApi` has mounted the document.
- **`@bymax-one/nest-core/admin`: `BymaxCoreAdminModule` and `RuntimeDescriptionService`,** a read-only description of the running deployment: the application, the process, this package, the contributed libraries and the core's switches. No controller and no guard.

### Fixed

- **`applyBymaxOpenApi` no longer ends a `NestFactory` application on a binding it does not have.** Without `BYMAX_CORE_OPTIONS` it rejects with its guidance, an error that now has no `cause`; without `DiscoveryModule` it mounts the document with no library contributions.

## [1.8.1] - 2026-12-12

### Added

- **`@bymax-one/nest-core/metrics-admin`: a read-only metric catalogue and bounded series queries over a Prometheus-compatible store.** `MetricsAdminModule` (`forRoot` and `forRootAsync`, not global unless `isGlobal` is set) provides `MetricsCatalogueService`, which lists each registered metric with its type, help, labels and unit, and `MetricsSeriesService`, which reads a series with `querySeries` and reports bounds and reachability with `describeConfig`. A new subpath, because an application that never reads its metrics back must not load the code that does. Services only: no controller, no guard, no authentication.
  - No PromQL crosses the boundary. The library builds each query and validates and escapes every value.
  - Every read is bounded before a request is made: `maxWindowMs`, `maxPoints`, `topN` against `maxTopN`; and while it runs: `timeoutMs` and `maxResponseBytes`, counted as the body streams. Redirects are refused. Only `GET` is sent; `pnpm check:metrics-admin-readonly` fails the build otherwise.
  - Failures are `MetricsAdminError` with the dotted codes `core.store_unavailable` (503, which also covers a store `400` or `422`), `core.invalid_query` and `core.limit_exceeded` (400, raised before any request) and `core.not_configured` (503). A message holds no URL, header or response body.
  - The optional `authorization` header is never logged, returned or placed in an error, and a value `Headers` refuses fails the boot. The `cause` of a transport or parser failure keeps its name and code only, and a response without a body fails with `core.store_unavailable`; `selector` pins label equalities that a caller cannot override. A `selector` that is not a plain object of own enumerable values (an inherited member, a getter, a hidden or symbol key, a `Map`) is refused rather than read as empty. A query's `filters` may be a class instance, and a filter whose value is `undefined` is not applied; `filters` whose prototype holds a string-named member that is not a method, or with an own getter, a hidden or symbol key, or a `Map` or `Set`, are refused. A `selector` value with an ASCII control character other than tab, line feed or carriage return fails the boot.
  - Registry metrics only: a metric whose name carries no recognised unit suffix is listed with the unit `count`.

## [1.8.0] - 2026-12-10

### Changed

- **Breaking within 1.x: the stack moved to its current majors.** Node.js 26 or newer; `@nestjs/common` and `@nestjs/core` `^12.6.0`; the optional peers `@nestjs/swagger` `^12.1.0`, `@opentelemetry/api` `^1.10.0` and `helmet` `^9.0.0`. Each peer names one major.
- **Breaking within 1.x: the package ships ESM only.** The CommonJS build, `main`, `module` and `typesVersions` are gone, and each subpath exports `types` and `default`. Node 26 still loads it with `require`. A compiler on `moduleResolution: "node10"` no longer finds the types of the subpaths.
- **Breaking within 1.x: the metrics peer is `@prometheus-io/client` `^0.16.1`, the successor of the deprecated `prom-client`.** `MetricsRegistry` is its `Registry`. In its types `MetricType` is a string union, and `Counter`, `Gauge`, `Histogram` and `Summary` written without a type argument accept no label names. Its error messages name the metric or the labels they refuse.
- **`GET /metrics` gains two default metrics while `collectDefaultMetrics` is on:** `nodejs_eventloop_utilization_summary` and `nodejs_eventloop_utilization_histogram`, sampled by a 100 ms interval that does not keep the process alive. The other metrics keep their names, types, help texts and labels.
- **A 4xx error of the `http-errors` shape that reaches the Express error handler with `expose: false` answers its own status with the status text.** It answered `500` and reached `onUnexpectedError`. NestJS 12 wraps it in an `HttpException` before the filter sees it. The fixed messages for requests refused before routing are unchanged.
- **A `SyntaxError` or `URIError` with no HTTP status, and a 5xx `FastifyError`, that reach the platform's error handler now answer `500` and reach `onUnexpectedError`.** NestJS 12 leaves them unmapped as server faults; before, the first could answer `400` and the second kept its own status.
- **A request-scoped binding of a token the exception filter injects is refused by NestJS itself,** so the boot error is Nest's and no longer names the token. With `forRootAsync` the boot now fails even while the envelope is disabled.

**Apply to a derived backend:**

1. Run Node 26 or newer, and upgrade NestJS to 12.6 and the optional peers you use to the ranges above.
2. Replace `prom-client` with `@prometheus-io/client` `^0.16.1` in your dependencies and imports. Your collectors, every library that publishes metrics and this package must resolve the same copy: a `prom-client` collector that names no registry lands on `prom-client`'s own default registry, not on this one.
3. Give a label type to a metric you declare as a bare type, such as `Counter<'route'>`.
4. Bind a singleton to `BYMAX_CORRELATION_PROVIDER`, `BYMAX_UNEXPECTED_ERROR_SINK` and `BYMAX_TRACE_CONTEXT`, whether or not the envelope is enabled.
5. If an alert counts `500`s from errors your middleware passes to `next` with `expose: false`, count their own status instead.
6. Give a parse failure your middleware raises `status: 400` and `expose: true` if the client caused it, and expect `500` where you relied on a Fastify 5xx keeping its status.

## [1.7.4] - 2026-12-07

### Changed

- **Breaking within 1.x: a request-scoped binding of `BYMAX_CORRELATION_PROVIDER`, `BYMAX_UNEXPECTED_ERROR_SINK` or `BYMAX_TRACE_CONTEXT` now fails the boot while the envelope is enabled.** This includes a binding that depends on a request-scoped provider. `BYMAX_TRACE_CONTEXT` is read from the application only on `forRoot` with telemetry disabled. Where Nest itself did not refuse it, such a host booted and served its successful responses, but the exception filter was never built: with `forRoot` every error answered the platform's own `500`, and with `forRootAsync` errors answered Nest's default body instead of the envelope.

**Apply to a derived backend:** bind a singleton to these tokens. For a per-request value, read it inside the method from the request's own context, such as `AsyncLocalStorage`.

### Fixed

- **A marked provider that is not a singleton now fails the boot by class and scope.** Discovery read the instance of a request-scoped or transient provider, or of one depending on a request-scoped provider, and got an object whose constructor had never run: a health indicator could read as down and readiness answered `503`, or the boot failed saying the class did not implement its contract. This applies to `@BymaxHealthIndicator()`, `@BymaxMetricsContributor()` and `@BymaxOpenApiContributor()`; the last is refused by `applyBymaxOpenApi`.
- **A request-scoped binding of `BYMAX_HEALTH_INDICATORS` or `BYMAX_HEALTH_TRANSITION_SINK` now fails the boot while health is enabled.** It made the health service request-scoped, so every probe rebuilt it and the readiness cache never applied.
- **`@HandlerSignal()` is `undefined` outside an HTTP route.** In a GraphQL root resolver it threw a `TypeError`.

**Apply to a derived backend:** a boot that now fails names the provider. Make it a singleton with no request-scoped dependency, and resolve per-request state inside the method through `ModuleRef`.

## [1.7.3] - 2026-12-04

### Fixed

- **`applyHttpFloors` no longer lets a keep-alive connection hold the process open after the server is asked to close.** `server.close()` drops only the connections idle at that moment. A request in flight at that moment returned its connection to keep-alive, and nothing closed it until `keepAliveTimeout`, or for as long as a client kept sending on it. A stop grace shorter than that killed the process before the `onApplicationShutdown` hooks ran. Once the server stops listening, each connection is now ended after the last answer it owes has been written, and that answer says `Connection: close` when its headers are not yet sent. Answers queued behind one another on a connection are all delivered, and a response already streaming, such as an event stream or a large body, is not cut: its connection ends when the response does. While the server is listening nothing changes.

**Apply to a derived backend:** nothing to change. A host that calls `applyHttpFloors` exits when its in-flight requests finish, where it used to wait out `keepAliveTimeout`.

## [1.7.2] - 2026-12-02

### Fixed

- **The `./openapi` catalogue entries are copied into each served document.** `CORE_SCHEMAS` and `CORE_PARAMETERS` used to be placed by reference, so a host that mutated the served object changed what every later document build in the same process served, and the exported constants themselves. Each build now places its own deep copy; nothing a host does to one document reaches another build or the constants. The copy is of this package's catalogue only: an entry a contributor offers is still the contributor's own object.

## [1.7.1] - 2026-12-02

### Changed

- **The OpenAPI document describes a 4xx or 5xx response that has no content with the error envelope.** A response keyed `400` to `599`, `4XX` or `5XX` that carries neither `content` nor a `$ref` now gets `application/json` content referencing `BymaxErrorEnvelope`, whether the scan or a contributor wrote it. Its description and every other member are kept. A response with content or a `$ref`, `default`, and the 2xx and 3xx responses are left as they were. Nothing changes while the error envelope filter is off or `openapi.includeCoreSchemas` is `false`, since the reference would not resolve.

**Apply to a derived backend:** a client that generates code from the served document sees a typed error body on every status the document lists without one, where it saw an untyped response. A host that declared its own `BymaxErrorEnvelope` schema keeps it, and the filled references point at that one.

### Documentation

- The `BymaxErrorDetails` schema in the served OpenAPI document no longer says the object form is only the development-only internals dump. It carries either a domain error's own structured details, which pass through below status 500, or, with `exposeInternals` on, the internals dump.

### Known limits

- The `./openapi` catalogue entries (`CORE_SCHEMAS` and `CORE_PARAMETERS`) are placed into the served document without a deep copy, and are not frozen. The package returns no document and has no transform hook, so nothing in it writes to them, but a host that mutates the served object changes what later document builds in the same process serve.

## [1.7.0] - 2026-12-01

A minor release. An OpenAPI contributor fragment that holds a proxy, which was served before, now fails the document build, and the `cause` of an option that cannot be copied changes shape.

**Apply to a derived backend:** a contributor whose fragment holds a proxy at any depth must hand plain data instead, or the document build fails naming the contributor. Code that reads the `cause` of `the options could not be read` for an option that cannot be copied gets `an option holds what cannot be copied as plain data`, the innermost option in `option`, and what was thrown or refused in `cause.cause`.

### Changed

- **A proxy in an OpenAPI contributor fragment now fails the document build.** A proxy that lists its keys was served as what it listed, and one that lists none was served as an empty list or map; both are now refused naming the contributor and none of the proxy's values. The README states the rule: a contributor fragment must be plain data at every depth.
- **What stops an option from being copied names the innermost option.** A hole in a list a map option holds, a hole in a `helmet` directive, or a getter that throws is still refused with `the options could not be read`; its `cause` is now `an option holds what cannot be copied as plain data` with the option (for `directives`, the directive) in `option`, and what was thrown or refused is `cause.cause`. A proxy in place of the `servers` list now carries `option: 'servers'`.

### Documentation

- The README names the Redis store for `./idempotency`: `RedisIdempotencyStore` from `@bymax-one/nest-cache/idempotency`, 1.2.42 or later.
- The doc comments say `@NoHandlerTimeout` does not lift the request deadline of `./http`.
- The README rows for `headersTimeoutMs` and `requestTimeoutMs` say a connection past either timeout is cut within `connectionsCheckingIntervalMs` (at most 1 s by default) of it expiring.
- The README and `SECURITY.md` state what the built-in guard covers. Of `Object`, `Reflect`, `Array` and `JSON` it compares the bindings, not their static methods. The CORS, request deadline and metrics scrape decisions consult the whole table, and readiness consults only its rows for what a promise's settling reads. Every other decision calls built-ins as it runs, so the 1.6.22 line "a built-in that a decision calls" holds in full for those three decisions only.

## [1.6.26] - 2026-11-27

A patch release with no public API change and no change of behaviour.

### Changed

- **Shipped expressions are restructured so that no mutation-testing directive covers a mutant a test can kill.** The changes are in the HTTP status fallback code, the exception filter's envelope assembly, the longest excluded prefix of the request deadline, the cursor decode guards, the cursor page limit, and the CORS lists, which are no longer copied a second time. Directives that hid such mutants are removed.

## [1.6.25] - 2026-11-26

A patch release. It logs an idempotent answer that is too large to keep, and states the client and store contracts of `./idempotency` in the README.

### Added

- **`./idempotency` warns when an answer it stores is over `maxBodyBytes`, so its body is not kept for replay.** One `warn` line per such answer, `CORE_IDEMPOTENCY_BODY_TOO_LARGE`, with no body content. A repeat of the key still answers `409` `BYMAX_IDEMPOTENCY_NOT_REPLAYABLE`.

### Documentation

- The README states when a client generates, reuses and replaces an `Idempotency-Key`, what a shared `IIdempotencyStore` must do atomically, and that a replayed body, an error envelope included, is the first response's bytes.

## [1.6.24] - 2026-11-26

A patch release. It adds the `./idempotency` subpath, lets a host use the timing interceptor and middleware without binding the clock, and covers the response writers of the request deadline that earlier releases left out.

### Added

- **`@bymax-one/nest-core/idempotency`: `@Idempotent()` replays the first answer of a request that repeats an `Idempotency-Key`.** A route needs a `scope` or `unscoped: true`; the storage key is a digest of the scope and the header, and the request fingerprint covers method, path, query and the parsed JSON or urlencoded body. A store that fails to claim the key runs the handler unprotected by default and answers `503` on a `required` route or with `onStoreError: 'fail-closed'`. A handler that writes its own response, is an `@Sse` stream, renders a view or takes an uploaded file or a raw body is refused at boot; a returned `StreamableFile` is not (it runs, and a repeat answers `409` `BYMAX_IDEMPOTENCY_NOT_REPLAYABLE`), and neither is `@Render` written above `@Idempotent`. A keyed request whose body is nested deeper than 32 levels answers `400`. A second registration of the interceptor on a route passes the call through, leaving the claim to the first. The stored answer is what the client was sent, taken at the response writers, so a replay sends the body the client first received, and an outer interceptor or serializer does not wrap it twice.

### Fixed

- **The request deadline's response guard now covers the native writers of the response that earlier releases left out.** After the `504` has been sent, a call from an `@Res()` handler to one of them (`writeHead`, `appendHeader`, `writeEarlyHints` and the like) used to throw `ERR_HTTP_HEADERS_SENT` into that handler; each is now a no-op, like the other writers, and nothing more is written to the client. `writeHead` and `removeHeader` stay live until the head is out, because Node's own `end` calls `writeHead`: a host that wraps `end` and finishes it later still delivers the `504`. In that window a late `writeHead` writes the `504` status already set and nothing it passes (no status, reason phrase or headers). **Known limits:** a late `removeHeader` before the flush is delegated, since it cannot be told from a host wrapper's own, so a handler that removes `content-type` there still affects the envelope; and a handler that sets `response.statusCode` itself before the flush changes the status of the deferred answer (a property, not a writer).

- **A host can name `TimingInterceptor` on its own routes, or apply `BymaxTimingMiddleware` in its own `configure`, without binding the clock token (`Symbol.for('@bymax-one/nest-core:timing-clock')`, which no subpath exports).** Both took the clock through a parameter with a default value but no `@Optional()`, so Nest still required the token and such a host failed to boot with `can't resolve ... timing-clock at index [2]`. The clock is now optional and falls back to `performance.now()`; a clock the host binds is still the one read. Limit: when `BymaxCoreModule` has timing enabled its own middleware is already registered, and a second one applied by the host records a second sample for every request.

## [1.6.23] - 2026-11-24

A patch release. The health and metrics routes answer at the path their options name under any versioning.

**Known limits:**

- The response guard of the request deadline does not cover the native writers `writeHead`, `removeHeader`,
  `writeContinue` and `writeEarlyHints`. After the `504` has been sent, a call to one of them from a handler
  that holds the response (`@Res()`) throws `ERR_HTTP_HEADERS_SENT` into that handler. The client has already
  received the `504`, and the throw writes nothing more to it.

**Fixed:**

- The health and metrics routes are `VERSION_NEUTRAL`: they answer at the path `health.path` and
  `metrics.path` name whatever versioning the host enables. With `enableVersioning({ type: URI,
defaultVersion: '1' })` they were served at `/v1/health/*` and `/v1/metrics`, so a probe or scraper configured
  with the option path got `404`; with header or media-type versioning they answered only when the request
  carried the default version. The OpenAPI document lists them at the configured path.

**Apply to a derived backend:** a host that enabled URI versioning with a default version and points a probe
or scraper at `/v1/health/...` or `/v1/metrics` must move it to `/health/...` and `/metrics` (or whatever
`health.path` and `metrics.path` say).

## [1.6.22] - 2026-11-24

A patch release. A request can be bounded as a whole, guards included, and the `Object.prototype` guard reads
no built-in it has not captured.

**Added:**

- `applyHttpFloors(app, { requestDeadline: { timeoutMs, excludePaths } })` (Express): a bound on the whole
  request, guards included, answered `504` in the error envelope once; `excludePaths` is required and may be
  empty. The signal of `@HandlerSignal()` is aborted by the deadline too. Off when the option is absent.

**Changed:**

- A map an option holds (`metrics.defaultLabels`, `openapi.operationSecurity`, `openapi.securitySchemes`) is
  refused at boot, as `an option is too large` (for the security ones, as `an option holds what cannot be copied
as plain data`, naming the option), when it has more than 1000 keys, before any of it is copied. Lists were already refused past 1000 items; maps were bounded
  only by the 100000-item limit of what is copied. A host that gave more than 1000 keys must split them.
- More than 1000 providers carrying the same marker (health indicators, metrics contributors, OpenAPI
  contributors) are refused at boot with `[BymaxCoreModule] more than 1000 providers carry the same marker`;
  providers that do not carry the marker are not counted.

**Fixed:**

- The options handed to `cors` (a preflight or an actual request from an allowed origin) hold an own value for
  every name `cors` reads (`methods`, `allowedHeaders` and its alias `headers`, `exposedHeaders`, `maxAge`), so a
  name planted on `Object.prototype` after boot adds no `Access-Control-Expose-Headers` or other header; `methods`
  takes the default of `cors` when the host lists none.
- The metrics scrape checks the bearer token before it refuses beside a changed `Object.prototype`, so a caller
  without the token gets `401` and learns nothing about the process. Only the default metrics have their writes
  contained: a metric your own code registers is not wrapped.

- The `504` of the request deadline removes the headers that describe the body a handler had begun
  before it ends the response, so a client receives the whole envelope instead of a body cut short by a
  pending `Content-Length`.
- A built-in replaced after load that makes the `504` envelope fail to build no longer ends the process from
  the deadline timer: the response is destroyed instead of being left without an answer.
- A health indicator's result is read only for its `status` when `health.exposeIndicatorErrors` is off, so a
  diagnostic property that throws no longer turns an indicator that reports up into a down one.

- A planted vm option name (`timeout`, `microtaskMode`, ...) on `Object.prototype` no longer makes the guard's
  own realm fail with a `TypeError` that quotes the planted value: the guard refuses with its fixed text and a
  `count`, whether the name was planted before the package loaded or before the first call of `./http` or
  `./openapi`.
- An enumerable name planted on `Object.prototype` after boot does not reach the OpenAPI document: the boot
  guard refuses an enumerable plant before `@nestjs/swagger` scans (which merges with `for...in`), and the
  document is built at boot and served from its own keys.
- A built-in that a decision calls and a host replaced after load no longer decides it. A `Set.prototype.has`
  that answers `true` listed every origin in the CORS delegate and excluded every path from the request
  deadline; both now refuse (no origin, the request bounded) while a built-in the guard watches is not the
  one captured at load. The `504` body is built from a template, so a `toJSON` planted on `Object.prototype`
  cannot rewrite it, and the scrape bearer check digests with the one-shot `hash` and compares with `timingSafeEqual`, both as captured at load, so a replaced `Hash` method decides nothing.
- The request deadline matched `excludePaths` by slicing every prefix of the path, so a path of 16000 slashes held
  the event loop for about 600 ms before the timer armed; the match now stops at the longest configured prefix.
  The deadline signal is also aborted when the client closes before the answer finished, as `@HandlerSignal()`
  documents.
- The properties this package defines use descriptors that inherit nothing. A `get`, `set` or `value` planted on
  `Object.prototype` is no longer read into them: a contributor that plants one ends the build with the guard's
  refusal and its `count`, not a `TypeError` that quotes the planted value, and a request held past the
  deadline is still answered `504`.
- Known limit, with the threat model in `SECURITY.md`: the guards watch the built-ins and prototypes listed in `src/object-prototype.ts`; code that runs after your own code still calls live array and collection built-ins, so code that replaced one of them can change what those steps produce.
- The README says that a name such as `timeout` planted after boot is read by Node's own `http` module, outside
  this package, and that freezing `Object.prototype` before anything else runs covers it.
- A `Promise` static replaced after load, or a foreign `Promise` bound to the global before load, no longer
  decides a readiness verdict or a scrape of this package's own code: a failing indicator stays down, a slow
  one stays timed out and logs `CORE_HEALTH_DOWN`, and a collection past its deadline stays `503`. The
  promises behind a verdict come from the engine's intrinsic constructor and settle through objects that
  inherit nothing, so a `then` planted on `Object.prototype` cannot answer for them.
- While `Promise.prototype.constructor` is replaced, or a `then` sits on `Object.prototype`,
  `Array.prototype` or `Function.prototype`, readiness answers not ready with a `runtime` check down and
  writes one `CORE_HEALTH_RUNTIME_ALTERED` warning, the scrape answers
  `503`, the CORS decision lists no origin, and the request deadline treats no path as excluded. The check
  runs again right before each verdict is awaited and before the answer is cached, so a constructor swapped
  and restored during a probe is caught too.
- A readiness check that rejects while an earlier one is still awaited no longer ends the process as an
  unhandled rejection, and neither does a promise this package abandons when it refuses: it is given its own
  intrinsic `constructor` before it is awaited, so a `constructor` getter that throws does not leave its
  rejection unhandled (a promise frozen by its owner keeps the constructor it has; see Known limits).
- A native promise that keeps a `constructor` other than the intrinsic one, or carries an own `then`, is not
  awaited as a verdict: its rejection is heard through the intrinsic `then`, then an indicator is down, a
  readiness run is not ready and a scrape is `503`, so the `then` cannot answer up for it.
- The check is made again after a scrape or a probe starts, right before the `await` of this package's own
  promise, and the readiness controller and the scrape's collection await promises that carry their own
  intrinsic `constructor`. A scrape refused after its collection started is answered `503`, not `500`.
  A scrape refused for a replaced built-in writes one `CORE_METRICS_RUNTIME_ALTERED` warning until a scrape
  passes again.
- The `constructor` a promise is given before this package awaits it is neither writable nor configurable, so
  whoever else holds the promise cannot turn it into a getter that throws. The readiness response and its
  `checks` array are frozen: they are shared by every caller of a run, and a caller that changed one changed
  the answer of the next.
- A readiness run that fails because the guard refused answers not ready even when what was altered has been
  put back by then, instead of rethrowing the refusal.

**Known limits:**

- A native promise that keeps a foreign, non-configurable `constructor` whose `Symbol.species` throws cannot
  be listened to: it is never reported settled, and its own rejection cannot be heard.
- The rule that a verdict path reads no `Promise` static and attaches no `.then`, `.catch` or `.finally` is
  held by `src/promise-statics.scan.spec.ts`.
- The scrape body is still produced by `prom-client`, whose `registry.metrics()` awaits `Promise.all` and
  makes awaits of its own. Code that replaces `Promise.all`, or plants a `constructor` or `then` while those
  awaits are pending, targets that dependency and is outside what this package can answer for; the scrape's
  deadline and refusal are this package's own code.
- A native promise frozen by whoever created it, such as one an indicator returns, cannot be given its own
  `constructor`, and none of `then`, `catch` or resolving with it can attach a handler without reading the
  `constructor` of its prototype. When that property is a getter that throws, installed after load, and the
  frozen promise rejects, the rejection stays unhandled; the readiness verdict is still not ready.
- Replacements made before this package loads, and a `then` planted after the check on an indicator's own
  promise, are outside what the guard can see. One of them is refused: importing the package throws when
  the `prototype` of `Promise.prototype.constructor` is not `Promise.prototype`, so a slot set to
  another constructor never builds the verdict promises. A replacement that passes that check is not detected.
- The response guard does not yet cover the native writers `writeHead`, `removeHeader`, `writeContinue` and
  `writeEarlyHints`; they are scheduled for a later release.

## [1.6.21] - 2026-11-21

A patch release. The options a host hands over are read once, and what is checked is what is built from, so a
value that answers differently on a second read cannot change what is served.

**Changed:**

- An indicator you list explicitly whose `name` is empty, is not a string or is missing fails the boot with
  `[BymaxCoreModule] a health indicator name must be a non-empty string`. With `autoDiscover: false`, the default,
  that name was not checked before.

**Fixed:**

- `applyBymaxOpenApi` runs the `Object.prototype` guard again when the scan returns and once more right before
  the document is mounted, so a name planted by a callback the scan ran (`operationIdFactory`) or by a
  contributor is refused and nothing is mounted, and no operation is served with `security: []`.
- `/health/ready` answers as documented while `Object.prototype` holds an enumerable name: the write of the
  `bymax_core_health_status` gauge, which `prom-client` refuses there, is dropped instead of failing the probe.
- Known limit, documented in the README: a `value` or `writable` planted on `Object.prototype` after boot ends
  the process inside Node's `perf_hooks` when a garbage collection is observed; freeze `Object.prototype`
  early or set `collectDefaultMetrics: false`.

**Apply to your observability:**

- An indicator's `name` is read once, when the readiness set is resolved, and that is the name that is sorted
  and compared; a `name` that throws, or turns into a non-string afterwards, fails the boot as a boot
  error with what it threw as the `cause`. `HealthService` serves that name at probe time, so a getter that
  answers differently later cannot change the response or the log.
- `HealthService` runs no indicator when health is resolved disabled, whichever way the options were given.
- The `directives` of the `contentSecurityPolicy` block of `applyHttpFloors` are read by every name they
  answer to: an own property, one that is not enumerable, an accessor or a property a class or a prototype
  holds. A host that held them that way no longer loses a directive and falls back to the default
  (`default-src 'self'` in place of `'none'`). A proxy that lists only some of the names it answers to
  cannot be told from a map that holds only those, so list every name.
- A list that an option holds is read once, by index, and is refused with a boot error, never cut short, when
  its length is not an integer within its limit. What is copied is refused the same way when a proxy lists a
  name it holds no property under, and a copy that would do more work than its limit is refused.
- The OpenAPI options `servers`, `securitySchemes`, `security` and `operationSecurity` are copied once, and the
  document is built from that copy, so the declaration that was checked is the one that is served. In it, a
  proxy (it cannot be unwrapped or trusted, and one that lists no keys reads as `{}`, which OpenAPI takes to
  allow anonymous access), an object that is not plain (a class instance, or an object with a `toJSON`), a
  method and a symbol are refused, and so is a plain object made in another realm, since a prototype that is
  not this realm's `Object.prototype` cannot be told from one a host forged. A refusal in
  `security`, `operationSecurity` or `securitySchemes` fails with `the options could not be read` and names the
  option in the `option` property of its `cause`; one in `servers` fails with
  `openapi.servers must hold only plain data`. The same holds for a `security` list in what a contributor adds.
- A property that is not enumerable is enumerable in the copy the library takes of what a host hands over.
- A directive of the `helmet` policy that is a function is refused at boot, naming the directive, instead of
  being dropped; a method a class holds on its prototype is still not taken for a directive.
- A list with a hole, and what stops
  a security option from being copied (a getter that throws, a revoked proxy, a list that is too long) fail
  with `the options could not be read`, naming the option in the `option` property of the `cause`. A
  contributor's operations map, or an operation, that is not plain (a `Map`, a class instance, an object
  derived from another, a proxy) is the contributor's failure and not an operation with no
  security.
- An option the host leaves out keeps its default whatever was planted on `Object.prototype`: a name found only
  on the null-prototype root of its chain, such as `Object.prototype` of this realm or another (`exposeInternals`, `exposeIndicatorErrors`, `edgeProtected`, `authToken`,
  `enabled` and the rest, or a whole block) is not an option the host set. A value the host sets, one a class
  holds on its prototype and one an object from another realm holds itself are still read.
- A proxy is refused as the list or map of `servers`, `security`, `securitySchemes` and `operationSecurity`
  before anything is read through it, whatever it answers for its length. A hole in a list is never filled
  from `Array.prototype`, and what a strict copy holds has no prototype, so a name planted on
  `Object.prototype` cannot complete a server or a security scheme that left it out.
- A name planted on `Object.prototype` does not change what `@nestjs/swagger` and `helmet` are handed or
  serve: the options given to the peer's `createDocument` and `setup` and to `helmet` have no prototype, and
  an option of `helmet` that takes settings and is on holds its own settings object, so the pages, the
  routes and the security headers are the ones of a run where nothing was planted. The same holds for the
  document the merge builds: a `security`, `securitySchemes`, `content`, `$ref` or `description` planted there
  is not a member of what the peer generated.
- `BymaxCoreModule.forRoot`, `applyBymaxOpenApi` (only when it goes on to mount the document) and `applyHttpFloors` refuse to boot while `Object.prototype`
  holds a string key outside the ones it has by default, or one of those has been replaced. The error
  carries only a count (`count`). A host that extends `Object.prototype` can no longer boot the package; this
  closes the names the peers read from their own objects, which no option can shadow.
- The guard runs again after the last `await` of `applyBymaxOpenApi` and of `applyHttpFloors` (the lazy load of
  `@nestjs/swagger` and of `helmet`), immediately before the peer reads, so a name planted while a peer loads
  is refused and not served as a member of every operation of the document or of the headers. The document
  reads the `responses`, `operationId` and `type` it merges as own properties.
- The metrics scrape answers `503` without asking the registry for anything while `Object.prototype` is not the
  standard one, and a collection that throws is answered `503` and not left unhandled. `prom-client` throws
  out of a `PerformanceObserver` callback or a `setImmediate` (and ends the process) when an enumerable name
  is planted, so every write of its default metrics is contained.
- The limits on what is copied are in the README.
- With `forRootAsync`, Nest reads the factory's result before the library receives it, so a hostile value the
  factory returns (a proxy whose trap throws) fails the boot with the host's own error and not with
  `the options could not be read`; what the library does receive is copied as under `forRoot`.

## [1.6.20] - 2026-11-21

A patch release. What a host hands over is copied once under a guard, so a throw from it is attributed to it and
nothing read afterwards runs the host's code.

**Apply to your observability:**

- A contributor's `operations` and `components` are copied under the guard at every depth: a proxy that throws
  or is revoked, or a getter that throws, anywhere in them fails the boot as the labelled contributor error,
  with what went wrong as `cause`. A fragment that holds itself, or is nested too deeply, is refused the same
  way.
- The options, and the options of `applyHttpFloors`, are copied once, where a throw can be attributed. A getter
  that throws, or a proxy that throws or is revoked, anywhere in the options fails with
  `the options could not be read`, and what it threw is the `cause`. If your code matched on the error your own
  getter threw, read `error.cause`; the error itself is no longer that one.
- A provider marked as a health indicator or a metrics contributor that cannot be read fails with a boot error
  that names it (`provider` or `contributor`), and what it threw is the `cause`.
- `BymaxCoreModule.forRoot` hands Nest's module builder the copy of the options it has already read under
  the guard, not your object. A proxy trap on the options object itself that throws now fails with
  `the options could not be read`, with what it threw as the `cause`, instead of escaping from the builder.
- A marked provider whose class `name` throws, and a health indicator whose `name` throws when discovery or
  the merge reads it, fail the boot with a boot error that keeps what was thrown as the `cause`.
- The `helmet` block of `applyHttpFloors` is read by name, with the settings inside it, so a block held behind
  a proxy that answers only `get`, a class accessor or a property that is not enumerable is honoured.
- A map option (such as `metrics.defaultLabels` or `openapi.securitySchemes`) served through a proxy that answers only `get` has no keys to read, so it is refused instead of
  read as empty: it fails with `the options could not be read`, and the `cause` names the option in its `option`
  property. Give the map as a plain object, or a proxy that lists its keys.
- A list a boot error carries as a property keeps its first ten items and ends with `and <n> more`.
- The `option` property of an unknown-option error is cut on code points, so a surrogate pair at the cut stays whole.

## [1.6.19] - 2026-11-20

A patch release. A contributor's fragment is read under the guard down to its entries, and what you declared in a
boot error is escaped in the error's properties.

**Apply to your observability:**

- An unknown option in an options block, and a `metrics.defaultLabels` value that is not a string, no longer
  put the key in the message. The key is the `option` or `label` property of the error. Match on the
  property, not on the message.
- A contributor that returns `operations` or `components` as a proxy that throws or is revoked, a component
  section that does the same, or a component entry whose getter throws, fails the boot as the labelled
  contributor error, with what went wrong as `cause`.
- A lone surrogate in a listed route or component is escaped as `\uXXXX` like the other unseen characters.
- A string a boot error carries as a property, or each string of a list, is escaped and cut like a listed item, so
  a line break or a direction override in a key cannot reach a logger that serializes the error.
- The README names every property a boot error carries and the full set of escaped characters.

## [1.6.18] - 2026-11-20

A patch release. A boot error about something you declared no longer carries your text in its message, and the
items an OpenAPI warning lists are escaped by character category.

**Apply to your observability:**

- A boot error about something you declared no longer has its text in the message: the message is this
  package's own, and what you declared is a property of the error.
  Match on `contributor`, not on the message:
  `"QueueMetrics" failed to register its metrics` is now `a metrics contributor failed to register its metrics`, with `contributor: 'QueueMetrics'`.
- A contributor that returns no fragment, or a fragment whose `contractVersion`, `operations` or
  `components` cannot be read, fails the boot with the same labelled error as one that throws, with what
  went wrong as `cause`.
- A listed route or component in an OpenAPI warning escapes every control, format, line-separator and
  paragraph-separator character (the Unicode categories `Cc`, `Cf`, `Zl` and `Zp`) as `\uXXXX`, or
  `\u{X}` beyond the Basic Multilingual Plane.
- The README states which values `defaultLimit` and `maxLimit` accept.

## [1.6.17] - 2026-11-20

A patch release. A logger your application installed that throws no longer changes what this package
does, and the items an OpenAPI warning lists are escaped for more characters.

**Apply to your observability:**

- A logger installed with `app.useLogger` or `Logger.overrideLogger` that throws no longer changes what
  this package does. Every line it writes goes through one writer that absorbs a synchronous throw; before,
  a throw could escape from some of those lines. The rejection of an `async` logger method is not caught:
  Nest's `Logger` does not await it, so it is an unhandled rejection that ends the process unless your
  application handles `unhandledRejection`.
- A listed route or component in an OpenAPI warning now also escapes the line and paragraph separators
  (U+2028, U+2029), the bidirectional controls (U+202A to U+202E, U+2066 to U+2069), the zero-width
  characters (U+200B to U+200F, U+2060) and the byte order mark (U+FEFF) as `\uXXXX`.
- The boot error for a contributor that declares a contract version this package does not speak no longer
  prints the declared value's text: it names the value's type (a number as itself), and the declared value is
  the `cause`. A declared value whose type cannot be read is named `a value that cannot be read`.

## [1.6.16] - 2026-11-20

A patch release. What your code threw is kept, as itself or as the `cause` of what this package logs or
raises, and the route and component lists of two OpenAPI warnings moved out of `message`.

**Apply to your observability:**

- A boot error for a metrics contributor that throws is now `"<name>" failed to register its metrics`,
  with what it threw as `cause` (wrapped in a `NonErrorThrownError` when it is not an `Error`); the text it
  threw is no longer part of the message. Match on the `cause`.
- `CORE_OPENAPI_UNSECURED` and `CORE_OPENAPI_COMPONENT_CONFLICT` carry the operation keys and the
  component entries in new fields, `routes` and `entries`, and no longer in `message`, which is this
  package's own text.
- `CORE_HANDLER_LATE_ERROR` and `CORE_HEALTH_SINK_FAILED` keep what your code threw. For
  `CORE_HANDLER_LATE_ERROR`, an `Error` is logged as it is, with its name, code and stack; a string or
  an object becomes a `NonErrorThrownError` (new export from the package root) holding the value as
  `cause`. `err` of `CORE_HEALTH_SINK_FAILED` is a new `Error` whose `cause` is what the sink threw,
  wrapped the same way when it is not an `Error`.
- A contributor to the OpenAPI document that throws now fails the boot with
  `[BymaxCoreModule] "<name>" failed to contribute to the OpenAPI document`, and what it threw is the
  `cause` (a `NonErrorThrownError` when it is not an `Error`); its text is no longer part of the message.
  A thrown value that cannot be inspected safely (a revoked proxy) is still wrapped in a `NonErrorThrownError`.
- `NonErrorThrownError` answers `instanceof` for an instance made by any entry of this package, so a
  `cause` from `./openapi` is an instance of the class exported from the root.
- An `Error` from another realm (a `vm` context, a worker) is carried as it is.
- A logger that throws while `CORE_HANDLER_LATE_ERROR` is written is ignored, as the request was already
  answered.
- A control character in an item of `routes` or `entries` is written as `\uXXXX`, and the item is
  then cut at 200 characters of that text, never in the middle of an escape.

The README now names every field of the pagination results (`items`, `nextCursor`, `meta`) and of
`ITraceContextProvider`.

## [1.6.15] - 2026-11-18

A patch release. Every health check has a gauge, every operational log line is an object message with an
event code, and the option checks go a little further: `helmet` values are typed, `openapi` schemes need
the fields the specification requires, and a built-in object is not accepted as a block.

**Apply to your observability:** every operational log line this package writes is now an object
message, `{ event: 'CORE_<EVENT>', message, ...fields }`, and a new gauge reports each health check. If you
match on the text of a line (an alert on `Health check "x" went down`, a log filter), match on `event`
instead; the codes and their fields are listed under **Log events** in the README.
`@bymax-one/nest-logger` 1.4.23 or later writes the object as structured fields; another logger receives
the object as it is.

- **Log lines are object messages with an `event` code** and closed or numeric fields: `CORE_HEALTH_DOWN`
  (`check`), `CORE_HEALTH_RECOVERED` (`check`), `CORE_HEALTH_SINK_FAILED`, `CORE_HANDLER_LATE_ERROR`,
  `CORE_SHUTDOWN_DEADLINE` (`deadlineMs`), `CORE_METRICS_SCRAPE_SLOW` (`timeoutMs`),
  `CORE_METRICS_CONTRIBUTORS` (`contributors`, `labels`), `CORE_OPENAPI_SERVED` (`path`, `jsonPath`),
  `CORE_OPENAPI_PRODUCTION_REFUSED`, `CORE_OPENAPI_UNSECURED` (`operations`) and
  `CORE_OPENAPI_COMPONENT_CONFLICT` (`components`). The text moved into `message`, which is this package's own text; where a field carries a number
  (`deadlineMs`, `timeoutMs`, `contributors`), the sentence no longer repeats it. An error that code of yours
  threw (a rejecting health indicator in `CORE_HEALTH_DOWN`, a transition sink in
  `CORE_HEALTH_SINK_FAILED`, a handler in `CORE_HANDLER_LATE_ERROR`) is an `Error` under `err`, never
  part of `message`; `CORE_HEALTH_DOWN` also carries `cause` (`rejected`, `timed-out`, `reported-down`) and
  `timeoutMs`.
- **`bymax_core_health_status{indicator}`**, a gauge, `1` while a health check's dependency is up and `0`
  while it is down, one series per check, set each time readiness observes it (so a check that is up
  reads `1` from its first probe). It exists only when `metrics` and `health` are both enabled; with
  either off nothing is registered and `prom-client` is not loaded.
- A spec now fails when a code or a metric in the source is missing from the README, or the README lists
  a code the source does not write.

**Apply to a derived backend:** options are checked a little further, and a configuration that booted
can fail to boot for one of these.

- **`helmet` options are checked by type.** A switch (`xPoweredBy`, `hidePoweredBy`, `noSniff`,
  `xContentTypeOptions`, `ieNoOpen`, `xDownloadOptions`, `originAgentCluster`, `xXssProtection`,
  `xssFilter`) must be `true` or `false`; any other option must be `true`, `false` or an object. A value
  `helmet` itself refuses inside an object is reported as `helmet refused its <option> option`, without
  the value: `helmet` quotes it, and it may be a secret. When no single option reproduces the refusal
  (two aliases given together), the error is `helmet refused the options given`.
- **`openapi` security schemes:** `oauth2` needs `flows` (an object) and `openIdConnect` needs a
  non-empty `openIdConnectUrl`, as the specification requires; `mutualTLS` is accepted as it is.
- **A `Date`, `Map`, `Set`, `RegExp`, `Promise`, `Error` or any other built-in object is refused where a
  block is expected** (the options object, any block, `bodyLimit`, `cors`, `helmet`, `openapi` blocks,
  `metrics.defaultLabels`); it used to be accepted as an empty block. The refusal names the built-in when it is one of the six named here (`received a Date`).
- **`metrics.defaultLabels` refuses reserved names:** a name starting with `__`, or one of `le`,
  `quantile`, `method`, `route` or `status_code`.
- The late-error log of a handler that threw after its `504` carries the handler's own error message;
  the README now says so.

## [1.6.14] - 2026-11-17

A patch release. Every option of every block is checked at boot, so a configuration that was silently
wrong fails at boot, and a refusal names the option and the type of the value, never the value.

**Apply to a derived backend:** options are now checked more strictly, and a configuration that booted
before can now fail to boot. Read every item below against what you pass: a boolean that is not
`true` or `false`, an option name a block does not document, an option of the wrong type (a
string for a list, a number for a route or a label), a `helmet` option that is `null` or misspelt,
and an `openapi` declaration that is not well formed. One change goes the other way: `cors: null` is
now CORS off, where it was refused.

- A **boolean option** must be `true` or `false` (or unset): `exposeInternals: 'false'` was kept as a
  truthy string and switched the feature on, and is now refused. This covers every `enabled`,
  `exposeInternals`, `autoDiscover`, `exposeIndicatorErrors`, `collectDefaultMetrics`, `edgeProtected`,
  `includeCoreSchemas`, `exposeTraceId` and `cors.credentials`.
- A **block, and the options object, refuse a key they do not document** (`envelope`, `timing`,
  `bodyDepth`, `health`, `metrics`, `handlerTimeout`, `shutdown`, `openapi`, `telemetry`, and the
  options of `applyHttpFloors` with `bodyLimit` and `cors`): a misspelt option used to do nothing.
  Check for options you pass that this package never read.
- **`helmet`** is an object or `false`, and an option name `helmet` does not have is refused (`helmet`
  ignores it, so a misspelt `contentSecurityPolcy` left the header on its default). An option given as
  `undefined` is dropped, so `{ strictTransportSecurity: undefined }` now keeps HSTS off as the
  default does; it used to turn helmet's own default back on. An option given as `null` is refused,
  so a `null` from configuration never silently switches a header off.
- **`openapi`** declarations are checked at boot and not when the document is first built: `servers`
  need a `url` (and take only a `url` and a string `description`), `title`, `description` and `version`
  are strings, a security scheme needs a `type` of the specification (`http` a `scheme`, `apiKey` an
  `in` of `header`, `query` or `cookie` and a `name`), requirements map scheme names to lists of
  strings, an `operationSecurity` key is `"<METHOD> /path"` with an upper-case method,
  `operationIdFactory` is a function, and `path` and `jsonPath` are routes with no space, query or
  fragment. A scheme such as `{ type: 'http' }` with no `scheme` is refused.
- **`metrics.defaultLabels`** must map Prometheus label names to strings; `metrics.authToken` must be a
  string; `health.path` and `metrics.path` are routes; `environment` is a string; `handlerTimeout.excludePaths`
  is a list. Every numeric option must be a number and every list option a list (of strings, where
  the entries are names or paths), and a value of another type is refused and named by its type.
- An option, or a whole block, given as `undefined` or `null` is read as unset and takes its default,
  in every block, except an option of `helmet` (see above), where `null` is refused:
  `applyHttpFloors({ cors: null })` is now CORS off, where it was refused.

### Changed

- **Refusals name the option and the type of the value, and never the value.** A message used to echo
  what it was given (a string for `keepAliveTimeoutMs`, a `cors.origins` entry, an `excludePaths` entry,
  a path) and a bigint origin threw a `TypeError` from the message itself. A list entry is now named by
  its position, and only a number is shown as itself.
- The late-error log of a handler that threw after its `504` is best effort: the hold that keeps the
  handler for one more `timeoutMs` does not keep the process alive, so a process that closes its
  application with nothing else open can exit before the error is logged.

## [1.6.13] - 2026-11-17

A patch release. `applyHttpFloors` holds idle keep-alive connections for longer than a load balancer's
idle timeout, states its body-size limits and takes an opt-in CORS allowlist; an open `/metrics` is
refused in production unless it has a token or the deployment says its edge protects it; and a handler
timeout and a shutdown deadline are available, both off unless set.

**Apply to a derived backend:**

- **Metrics in production now needs a token or a stated edge.** `BymaxCoreModule.forRoot` and
  `forRootAsync` refuse, at boot, `metrics.enabled: true` in production with no `metrics.authToken`.
  `NODE_ENV` decides production, and an unset `NODE_ENV` is production unless `environment` declares
  `development` or `test`. If the route is protected at your edge, set `metrics.edgeProtected: true`;
  otherwise set `metrics.authToken`. An application that runs with metrics on, in production, with
  neither, fails to start after this upgrade.
- If you call `applyHttpFloors`, idle keep-alive connections are now held for `65000` ms instead of
  Node's `5000`, so a load balancer with a 60 s idle timeout no longer reuses a socket the server has
  just closed (an intermittent `502`). Set `keepAliveTimeoutMs` to change it, above your balancer's own
  idle timeout; it and `connectionsCheckingIntervalMs` are refused above `2147483647`, which Node would
  read as one millisecond.
- If you call `applyHttpFloors`, the JSON and urlencoded body limits are now stated, at `'100kb'` each,
  which is what Express applied before. Nothing changes unless you set `bodyLimit`, which must be an
  object with only `json` and `urlencoded`, each at most `256mb`.
- A numeric option given as `null`, and `metrics.authToken` given as `null`, are now read as unset;
  `timing.slowRequestThresholdMs` used to refuse `null`, and `authToken` threw a `TypeError`.
- `handlerTimeout`, `shutdown` and `applyHttpFloors({ cors })` are off unless you set them, and nothing
  else here changes unless you do. To bound handlers, set
  `handlerTimeout: { enabled: true, timeoutMs, excludePaths }` and opt out the routes that legitimately
  run long (uploads, long polls) with `@NoHandlerTimeout()` or `excludePaths`; an `@Sse()` route is never
  bounded. The `504` frees the client and the connection, and the bound is the handler's whole duration.
  A handler that returns a promise runs to its end unless it takes `@HandlerSignal()` and acts on it; one
  that returns an `Observable` is unsubscribed one more `timeoutMs` after the `504`, so its teardown runs,
  and an error either kind throws meanwhile is logged. The bound covers `/health` and `/metrics` too: keep
  `timeoutMs` above `health.indicatorTimeoutMs` and `metrics.scrapeTimeoutMs`, or exclude those paths.

### Added

- `metrics.edgeProtected`, and the boot refusal above.
- `applyHttpFloors({ cors })`: an exact-match origin allowlist (`origins`), `credentials` off unless
  asked, and `methods` (upper-case HTTP methods), `allowedHeaders`, `exposedHeaders` and
  `maxAgeSeconds`. It is mounted after helmet and ahead of the body parsers, so a preflight and a parser
  refusal carry the headers. A request from an origin that is not listed, or with no `Origin`, gets none
  of the CORS headers, and an `OPTIONS` request from such an origin, or with no `Origin`, reaches your
  application; a listed origin's `OPTIONS` requests are answered by the CORS middleware. `Vary: Origin` is
  set on every response to a list of exact origins. `['*']` alone allows every origin and cannot be
  combined with `credentials`.
- `applyHttpFloors({ cors })` refuses at boot what it would otherwise pass on: an empty `origins` list
  (`methods`, `allowedHeaders` and `exposedHeaders` accept `[]`), a sparse list in any of the lists, and a
  header name in `allowedHeaders` or `exposedHeaders` that is not an HTTP token (a space, a colon or a line
  break in it). An application that passes one of these fails to start.
- `applyHttpFloors` takes `keepAliveTimeoutMs` (default `65000`) and `bodyLimit: { json?, urlencoded? }`
  (byte counts or size strings, default `'100kb'`, at most `256mb`), both validated before anything is
  applied; a body over its limit answers `413` in the error envelope.
- `handlerTimeout: { enabled, timeoutMs, excludePaths }`: a bound on how long a request's handler may
  run, answered `504` in the error envelope. `@NoHandlerTimeout()`, and `@HandlerSignal()`, an
  `AbortSignal` aborted at the bound and when the client goes away. A response whose headers are already
  out has its connection cut.
- `shutdown: { deadlineMs }`: when the shutdown has not finished within `deadlineMs` of being armed, one
  error line is logged and the process exits with code `1`. It is armed by a `SIGTERM` or `SIGINT` the
  application already handles, or by the first of this module's shutdown hooks, so a never-settling
  `beforeApplicationShutdown` or `onApplicationShutdown` is covered everywhere and a never-settling
  `onModuleDestroy` on a `SIGTERM` or `SIGINT`; with one, a programmatic `app.close()` and any other signal
  (`SIGHUP`, `SIGQUIT`, `SIGUSR2`) need their own timeout.

## [1.6.10] - 2026-11-14

A patch release. A `5xx` `HttpException` now reaches the unexpected-error sink, bounded so an outage
cannot become a log storm, and a `/metrics` scrape is bounded by a deadline.

**Apply to a derived backend:** `pnpm up @bymax-one/nest-core`, then:

- If you bind an `IUnexpectedErrorSink`, it now also receives a `5xx` `HttpException` (a library's
  `503`, say), once per status and code per window (default 60 s), and one summary with `repeated: N`
  when the window ends. The exception can carry a driver message with a host and a port in its `cause`:
  redact in your logger. Set `envelope.serverErrorWindowMs` to change the window.
- A scrape that is still collecting after `metrics.scrapeTimeoutMs` (default `5000`) now answers `503`
  instead of staying open. Set the option if your collectors legitimately take longer.

### Added

- **A `5xx` `HttpException` reaches the sink with its cause.** The exception filter answered it with
  a fixed body and never reported it, so the cause of a dependency outage was lost. The sink and the
  protected `onUnexpectedError` hook now receive it as thrown; a `4xx` never does, and a
  non-`HttpException` unexpected error is still reported every time. The response is unchanged: the
  same status, code and message, no cause and no repeat count in any body.
- **`envelope.serverErrorWindowMs`**, default `60000`, an integer in `1..2147483647`, refused at boot
  otherwise. The first occurrence of a `(status, code)` is reported at once, the repeats inside the
  window are counted, and one summary carries `repeated` and the latest exception. Shutdown reports
  the summaries still due.
- **`UnexpectedErrorReport.repeated`**, optional, present only on a summary.
- **`metrics.scrapeTimeoutMs`**, default `5000`, an integer in `1..2147483647`, refused at boot
  otherwise.

### Changed

- **Concurrent scrapes share one collection, and a scrape past the deadline answers `503`.**
  `prom-client` cannot cancel a collector or return a partial result, so a collection that is past
  its deadline stays in flight: every scrape answers `503` at once, one warning is logged, no second
  collection starts, and nothing is cached. When the collection settles, the next scrape starts a
  fresh one. A scrape no longer waits on a `collect()` that never settles.
- **Development dependencies.** `glob` and `minimatch` are lifted past their advisories, and the
  `brace-expansion` 2.x override, which nothing resolved, is removed. Nothing in the published package
  changes.

## [1.6.9] - 2026-11-14

A patch release. Documentation and metadata only: no runtime behaviour changes.

**Apply to a derived backend:** `pnpm up @bymax-one/nest-core`. Nothing to change in your code. If
you rely on `applyHttpFloors`' `requestTimeoutMs` to cap how long a request takes, read the first
item below: it bounds receiving the request, not serving it.

### Documentation

- **`requestTimeoutMs` bounds receiving the request, not serving it.** The README and the option's
  doc comment in the `./http` declarations said it was the longest a single request may take. Node's
  `requestTimeout` only bounds the time to receive the request (headers and body). Measured on Node 24
  with `requestTimeout: 1000` and a handler that takes 2.5 s, the response came back `200` after
  2510 ms. Handler time and response writing are not bounded (`server.timeout` stays `0`), so bound
  them with a per-route timeout interceptor or at the edge. The helper leaves `server.timeout` and any
  socket idle timeout alone on purpose, because they would cut server-sent events and long-poll streams.
- **A "What the floors do not set" section** in the README says what `applyHttpFloors` leaves to the
  deployment.
- **A "Production Checklist" section** in the README collects what a backend sets before it takes
  traffic.
- **The metrics section states the scrape cost** (about 0.4 ms per scrape with the default
  collectors, so an open endpoint is cheap but not free) and that a contributor's `collect()` that
  never settles keeps the scrape open.

### Changed

- **`repository.url` is `git+https://github.com/bymaxone/nest-core.git`**, the form npm normalises it
  to on publish, so the manifest and the registry agree.
- **The release workflow follows the org npm-release template.** The job that holds the publish
  credential installs nothing and runs no package code: it checks one tarball, packed once by a
  credential-free job, against the digest that job reported and publishes that file with provenance.

## [1.6.8] - 2026-11-13

A patch release. Readiness stops amplifying probe traffic, stops serving what an indicator returned,
and answers not ready once shutdown begins; invalid timing options now fail the boot; the README is
corrected.

**Apply to a derived backend:** `pnpm up @bymax-one/nest-core`, then:

- If you call `applyHttpFloors` after `app.init()`, move the call before it: it now throws there
  instead of applying only the timeouts.
- By default readiness answers can be up to one second old. Set `health.readinessCacheMs: 0` to keep every
  probe fresh; probes that overlap still share one run.
- Readiness no longer serves the `details` an indicator returns. If a dashboard or probe reads
  them, set `health.exposeIndicatorErrors: true` (development only) or move that data to the logger
  or a protected endpoint.
- Call `app.enableShutdownHooks()` if a `SIGTERM` should flip readiness to `503`; `app.close()`
  always does.
- `health.indicatorTimeoutMs` and `timing.slowRequestThresholdMs` must be positive integers, and the
  timeout at most `2147483647`, or the boot fails. A zero or negative value was accepted before and
  misbehaved silently; a fractional one was accepted too, and now has to be rounded.
- An indicator that can cancel its query should pass on the `signal` its `check()` now receives.

### Security

- **Readiness no longer fans out one run per probe.** `GET /<health.path>/ready` is usually
  reachable without credentials, and every probe ran every indicator: 200 concurrent probes made
  200 database and cache calls at once, and a check that timed out kept running. Probes that arrive
  while a run is in progress now share it, a finished answer is reused for
  `health.readinessCacheMs` (default `1000`, `0` turns it off, and the window is timed on a
  monotonic clock), and the signal passed to `check()` is aborted at the timeout. A run that throws is
  never cached.
- **Readiness no longer serves what an indicator returned.** An indicator's `details` were served
  verbatim even with `health.exposeIndicatorErrors` off. Each check now carries only its `name` and
  `status`; the timeout the aggregator itself reports is unchanged.

### Added

- **`health.readinessCacheMs`** and an optional `AbortSignal` argument to `IHealthIndicator.check()`.
  Existing indicators compile unchanged.

### Fixed

- **`bodyDepth` no longer expands a raw body.** A `Buffer` or typed array (a body read with
  `express.raw()` or `useBodyParser('raw')`) was walked with `Object.values`, which builds one element
  per byte: a 40 MB body stalled the event loop for about 0.7 s and grew the process by over 1 GB,
  with no credential needed. The walk now descends only into arrays and plain objects, so a Buffer, a typed
  array, a `Map` or a class instance is a leaf.
- **`applyHttpFloors` refuses an already initialised application.** After `app.init()` Nest's own
  parsers and the routes sit ahead of anything the helper mounts, so only the timeouts took effect
  while the call returned normally: a gzip body was no longer refused with `415` and no
  security headers were sent. It now throws "must run before app.init()", as it already did for a listening server.
- **Readiness answers not ready as soon as shutdown begins.** It kept returning the last healthy
  answer while the process drained, so a load balancer kept routing to it. From
  `beforeApplicationShutdown` it answers `503` with a `shutdown` check `down`, before it reads the
  cache or a run in progress and without running an indicator. Liveness is unchanged.
- **`health.indicatorTimeoutMs` and `timing.slowRequestThresholdMs` are validated.** A zero made
  every indicator report down with a timeout, or every request slow; `NaN` flagged none. A timeout
  above `2147483647` was clamped by Node to one millisecond and did the same. Each now fails the
  boot, naming the option.

### Documentation

- **The README states two limits of `applyHttpFloors`.** Only the JSON and urlencoded parsers refuse
  a compressed body, so a raw or text parser you add still decompresses; and
  `strictTransportSecurity: undefined` turns helmet's HSTS default back on.
- **The README says to raise `keepAliveTimeout` behind a load balancer.** It must exceed the
  balancer's idle timeout, or the balancer reuses a connection Node has closed and answers an
  intermittent `502`. On Node 24 a shorter `headersTimeout` did not close an idle keep-alive socket,
  so the two need no particular order.
- **The README states what `prom-client` leaves behind.** Its default collectors keep an unreferenced
  garbage-collection observer and event-loop histogram for the life of the process, which matters only
  to a host that creates many applications in one process.

- **README rewritten for correctness and length.** The mutation threshold, the subpath and optional-peer
  counts and the Tech Stack now match the code (`./http` and `helmet` included); the do-it-yourself
  body-depth guide is replaced by the `bodyDepth` option it described; the OpenAPI configuration and
  its section are merged; history and measurement narration are removed; and the Compatibility
  section is now "What This Library Does NOT Do". No API or behaviour change.
- **The README states the `prom-client` position.** npm marks `prom-client` 15.x deprecated in favour of
  `@prometheus-io/client`; this library stays on `prom-client` `^15` because collectors and the
  `MetricsRegistry` must come from one package. No API or behaviour change.

## [1.6.7] - 2026-11-12

A patch release. Two floors that every backend re-implemented move into the library; both are additive
and nothing changes for an application that does not turn them on.

**Apply to a derived backend:** `pnpm up @bymax-one/nest-core`, then replace a local body-depth
middleware with `bodyDepth: { enabled: true }` and a local helmet, parser and timeout block with
`await applyHttpFloors(app)` from `@bymax-one/nest-core/http` (add `helmet`). Call it right after
`applyAccessLog` and before the cookie parser, trusted proxies and `applyBymaxOpenApi`.

### Added

- **`bodyDepth` refuses a request body nested deeper than a limit with a `400`.** A body of about
  2,000 nested arrays is 4 KB, and the recursion in a validator or transformer overflows the stack
  on it, so the filter answered `500` for a request that was only malformed, with no credential
  needed (measured with Nest's `ValidationPipe`). The new `BymaxBodyDepthMiddleware` checks
  the body Nest's parsers already produced, before the application's validation, and answers
  `BYMAX_BAD_REQUEST` ("Request body is nested too deeply"). **Off by default** (`enabled: false`,
  `maxDepth: 32`) because turning it on rejects bodies that are accepted today. Express only; it is
  not mounted on Fastify, whose middleware runs before the body is parsed.
- **`applyHttpFloors` in the new `./http` subpath.** One bootstrap call for `helmet` without HSTS
  (options pass through, `helmet: false` leaves it out), JSON and urlencoded parsers that refuse a
  compressed body with `415` instead of decompressing it, and the header and request timeouts
  (15 s and 30 s), enforced within a second: it also sets the server's connection sweep to one
  second (`connectionsCheckingIntervalMs`), since Node's default of thirty would let a 15 s timeout
  cut anywhere up to 45 s; it throws when the server is already listening. `helmet` is an optional peer, loaded only when the helper runs. Express only.
- The root bundle's brotli budget moves from 17.25 to 17.75 KiB for the body-depth code; `./http`
  has a budget of 1 KiB.

## [1.6.6] - 2026-11-07

A patch release. The error envelope no longer returns the parser's own text for a request refused before
routing; see Fixed.

**Apply to a derived backend:** `pnpm up @bymax-one/nest-core`. A client that matched on those
message strings must match `code` instead. A middleware that throws a plain `BadRequestException`
before routing now answers `Malformed request` with the same 400; to keep its message, throw it with
a `code` (`new HttpException({ code: 'TENANT_REQUIRED', message }, 400)`).

### Fixed

- **A request refused before routing no longer has the parser's own text returned.** The message of
  a body-parser, router or decoding refusal quotes the request: V8's JSON excerpt (on a login body
  with a missing value it ends in the password's last characters), a charset or content-encoding
  header value, or the path. The status is unchanged and the envelope keeps its shape, but the
  message is now fixed per status. It is chosen from the error's own `type` (the body pipeline's
  refusals carry one) or, for the `SyntaxError` and `URIError` that Nest rewrites into a plain
  `BadRequestException`, from a 400 raised while the request matched no route. Not covered: Fastify,
  whose body errors take another path and were not measured here.

## [1.6.5] - 2026-10-31

A documentation release. The compiled JavaScript is byte-identical to `1.6.4`: what changes in the
package is the README and comments in the type declarations.

**Apply to a derived backend:** `pnpm up @bymax-one/nest-core`. No code change is needed.

### Documentation

- **README snippets are corrected so they compile.** The metrics `authToken` example no longer passes
  `string | undefined` where `exactOptionalPropertyTypes` requires `string`; the `environment` example
  reads the validated value with `getOrThrow`; the contributor example imports `Injectable`; and the
  `authOperationSecurity` example is a complete function and a complete `forRoot` call.
- **The README lists every error-code constant and the OpenAPI contract version.** Each code is in a
  catalog beside the status it maps from, and `BYMAX_OPENAPI_CONTRACT_VERSION` is documented and used
  by the contributor example instead of a literal `1`.
- **The README says this package mints no request id.** `correlationId` is whatever the bound
  `BYMAX_CORRELATION_PROVIDER` returns, and the id comes from what the application binds, such as the
  `@bymax-one/nest-logger` request-id middleware.
- **The README explains why `TimingInterceptor` is deprecated.** It records a second sample for every
  request that reaches a handler when wired next to the middleware, and it never saw a request a guard
  rejected.
- **The `TimingOptions` declarations name the middleware.** `timing.enabled` registers
  `BymaxTimingMiddleware`, not an interceptor.
- **The README's `RequestTimingSample` snippet lists the two optional trace fields.** The interface
  carries `traceId?` and `spanId?`, present when telemetry is enabled and a span was recording.

### Tests

- **`pnpm check:published` compiles every README snippet through the TypeScript API.** Syntax and type
  errors are reported together, snippets that do not import the package are checked too, a relative
  import resolves to the snippet that exports the name, and the names a snippet takes from its prose
  are typed in `scripts/readme-prelude.d.ts`, so a wrong method, option or field fails the gate
  instead of resolving to `any`. An option misspelled in a `forRootAsync` factory fails too.
- **`pnpm check:published` fails on three more kinds of README defect.** A syntax error in a snippet,
  a prelude import that stopped resolving, and a snippet that restates a shipped interface with a
  member added, dropped or retyped.
- **The README snippet gate no longer exempts a type error on an imported type or a union.** The
  exemption for an abbreviated local class now reads only the snippet's own declarations, accepts a
  plain identifier only, and handles a `$` in a class name.
- **The README's error-code catalog and contract version are pinned to the code.** A spec fails when an
  exported code constant has no row, a row names a status `codeForStatus` does not map to it, or the
  README states a contract version other than `BYMAX_OPENAPI_CONTRACT_VERSION`.
- **The README's option tables are pinned to the resolved defaults.** A spec parses every table under
  the Configuration section and fails when a documented default, or a documented option, differs from
  `DEFAULT_CORE_OPTIONS`, or when a resolved option has no row.

## [1.6.4] - 2026-10-30

A 5xx envelope no longer carries `details` unless `envelope.exposeInternals` is on, and the
message of the router's own 404 no longer carries the query string or the credentials of an
absolute-form target.

**Apply to a derived backend:**

- **`details` is absent from a response with status 500 or above, by default.** The filter used to pass the
  `details` of any `HttpException` through verbatim, so a library that put a payload fragment
  there (a cache preview, a query excerpt) published it in the body of a 5xx. The `code` and
  `message` are unchanged, and so is every 4xx, where `details` is the contract. A backend
  that read `details` from a 5xx body should log that context where the error is thrown instead.
  `envelope.exposeInternals` keeps the details, for local debugging only. The filter owns no
  logger and records nothing about them itself.
- **The router's 404 `message` names the path, not the URL.** For a request that matches no
  route, Nest answers `Cannot GET /orders?token=…` with the raw URL. A test or a client that
  matches that text for a request with a query string now reads `Cannot GET /orders`, and the
  userinfo of an absolute-form target (`GET http://user:pw@host/orders`) is gone from it too. A
  `NotFoundException` the application throws is not touched.

### Security

- **The router's 404 `message` no longer carries the query string or credentials.** 1.6.3 took
  the query out of `path`, "where reset codes and tokens travel", but the `message` of Nest's own
  404 (`Cannot ${method} ${url}`, built in `@nestjs/core` from the adapter's raw URL) still held
  it, and held the userinfo of an absolute-form target as well. Both now read
  `Cannot GET /path`, as `path` does. Only that exact framework message is rewritten, so a
  message the application wrote, and a domain error's message, stay as written.

- **A server error no longer publishes its `details` by default.** Both the flat `{ code, message, details }`
  and the nested `{ error: { code, message, details } }` shapes are cut for a status of 500 or
  above, as is a validation-shaped 5xx, because every mapping rule shares one builder.

- **Development dependencies lifted past four advisories.** `body-parser` 2.4.0
  (GHSA-27r3-jxmh-p828), `multer` 2.5.0 (GHSA-q7qp-rjg7-q26m) and `qs` 6.16.1
  (GHSA-6pq8-jhm2-2vcw) are now the only resolved copies, through `pnpm`
  overrides. `deepmerge` (GHSA-gcqx-w48m-w2h4) has no patched release and is
  reached only through `jest-config`, so it is ignored in `osv-scanner.toml`
  until 2027-01-27. All of them sit in the development tree: the package
  declares no `dependencies`, so none of them reaches a consumer.

### Changed

- Development tooling: `tsup` 9.0.0, `@opentelemetry/context-async-hooks`
  3.0.0, `@nestjs/common`, `core`, `platform-express`, `platform-fastify` and
  `testing` 11.2.8, `@opentelemetry/api` 1.10.0 and the CodeQL upload action
  4.39.1. None of them changes the published JavaScript. With `tsup` 9 the
  declaration files list type-only exports in a separate `export type { … }`
  statement instead of inline `type` modifiers; the exported names are the
  same. `SECURITY.md` and `CONTRIBUTING.md` now match the current release line
  and the pinned `pnpm`.

### Documentation

- **Support policy.** `SECURITY.md` states that only the latest minor (`1.6.x`)
  receives security fixes, and that earlier versions are not supported and
  get no backports: the guidance is to upgrade.
- **Issue template contact links.** The "Questions and discussion" link is
  removed from the issue chooser, since the repository has GitHub Discussions
  turned off. The private security contact stays.
- **Subpath lists.** `SECURITY.md` and both issue templates name the
  subpaths, including `./metrics` and `./openapi`, and `SECURITY.md` calls the
  request-timing component a middleware.
- **Unknown errors and the logger.** The README no longer says the message and
  stack of an unknown error are "captured for your logger". They go to the
  `BYMAX_UNEXPECTED_ERROR_SINK` seam when one is bound, and reach the response
  only under `envelope.exposeInternals`. It also no longer says the body of that
  500 carries only the code and the correlation id: it carries the fixed
  envelope fields and the generic message. The `package.json` description calls
  the request-timing component a middleware, as the module registers it.

## [1.6.3] - 2026-10-23

The error envelope's `path` carried the query string, and the documented
recipe for pairing with `@bymax-one/nest-logger` bound nothing.

**Apply to a derived backend:**

- **`path` changes in the response body.** An application that reads `path`
  from the envelope now gets the request path alone. `/invoices/42?token=x`
  and `http://host/invoices/42` both now read `/invoices/42`. The query string was never part of the documented
  contract, and is where reset codes and tokens travel.
- **The nest-logger correlation recipe changes.** An application that
  followed the previous README recipe bound
  `BYMAX_CORRELATION_PROVIDER` to `LogContextService` with `useExisting`, and
  got no correlation id at all. Replace it with the `useFactory` in the
  README's "Integration with `@bymax-one/nest-logger`", and make sure
  nest-logger's request-id middleware is mounted (`applyAccessLog(app)` or
  `applyRequestIdMiddleware(consumer)`). Without it there is no id to read.

### Fixed

- **The envelope `path` no longer carries the query string.** Both adapters
  report the original URL, query included: Express returns `originalUrl`, and
  Fastify the raw URL. The filter copied that into `path`, which is documented
  as the request URL path. So a query-string secret reached the client and any
  log that stores the envelope. An absolute-form target, as a proxy sends it,
  also carried its scheme, authority and any credentials; only the path is
  kept now. The `onUnexpectedError` context now receives the same path. The unexpected-error sink already reported the route
  template and is unaffected.
- **The nest-logger integration recipe binds what it promises.** It imported
  `NestLoggerModule`, which does not exist; the module is `BymaxLoggerModule`.
  It also aliased `LogContextService` with `useExisting`, but that service
  has no `getCorrelationId()`. The binding was inert, and silently so: the
  filter treats a failing correlation read as "no id". The README and the
  specification now adapt the `requestId` key with a factory; the README
  binds `PinoUnexpectedErrorSink` (nest-logger 1.4.1) beside it. The snippet
  passed the published-surface gate before only because that gate ignores
  diagnostics from a peer the fixture does not install.
- **A thrown value that cannot be described no longer breaks the response.**
  With `envelope.exposeInternals` on, a value with no prototype, or an `Error`
  whose `stack` getter throws, threw out of the filter. The internals dump now
  degrades to a fixed message, and the hooks still run.
- **The discard warning no longer claims a mismatch for identical entries.**
  It now says a generated client will not match the library's own types only
  where the two definitions differ.

### Changed

- **Served component order (since 1.6.1).** Since 1.6.1, a document's own
  `components.schemas` and `components.parameters` entries are listed before
  this package's catalogue and before contributed entries. The 1.6.1 entry did
  not say so. Order in a components map carries no meaning in OpenAPI, but it
  shows in Swagger UI's model list and in a stored `openapi.json` snapshot.

## [1.6.2] - 2026-10-22

An unexpected error became `500 BYMAX_INTERNAL_ERROR` and the application had no
way to record what it was. `BymaxCoreModule` builds the filter itself, and the
only seam — the protected `onUnexpectedError` — is reachable only by subclassing
a filter the module never lets you substitute. So the access log saw the status
and nothing else, and a 500 on a read endpoint left no recoverable cause.

**This patch adds public surface**, which a patch number cannot tell you: the
`BYMAX_UNEXPECTED_ERROR_SINK` token and the `IUnexpectedErrorSink` and
`UnexpectedErrorReport` types. All are additive and nothing is removed or
renamed, so the digit stays at a patch under this project's versioning policy.

**Apply to a derived backend:** nothing is required; with no sink bound the
filter behaves as before. To record each unexpected error's cause, bind an
`IUnexpectedErrorSink` under `BYMAX_UNEXPECTED_ERROR_SINK` from a `@Global()`
module of your own, as the README's "Recording the cause of a 500" shows. A
backend registered through `forRootAsync` with `telemetry.exposeTraceId` on
starts serving `traceId` in its error envelopes, which it was configured to do
and did not; see Fixed.

### Added

- **`BYMAX_UNEXPECTED_ERROR_SINK`, `IUnexpectedErrorSink` and
  `UnexpectedErrorReport`.** The filter calls `record(report)` once per
  unexpected error, before replying, with the original thrown value, the
  method, the matched route template (`<unmatched>` before routing), and the
  correlation and trace ids when they resolve. An `HttpException` and an
  exposed `4xx` from the body pipeline never reach it.

  The report carries no raw URL, query string, headers or body: a log outlives
  the request and a query string is where tokens end up. The thrown value is
  passed uncut whatever `envelope.exposeInternals` says, since that option
  governs the response and the sink is not the response.

  The response never depends on the sink. A synchronous throw is caught and an
  `async record()` rejection is contained, both silently. The interface is
  structural, so a logging library can ship a compatible class without
  importing this package. The protected `onUnexpectedError` seam is unchanged
  and runs alongside the sink.

### Fixed

- **`forRootAsync` never put the trace id in the error envelope.** The async
  filter slot is built by a factory whose injection list did not include
  `BYMAX_TRACE_CONTEXT`, so the filter fell back to its no-op reader: with
  `telemetry.exposeTraceId` on, `forRoot` served `traceId` and `forRootAsync`
  silently did not. The factory now injects every dependency the sync path
  resolves through the class.

## [1.6.1] - 2026-09-05

A library contributing an OpenAPI component under a name the application already
declared had its entry discarded, and neither side could tell. The document
validated, the served output looked exactly as it would have had nothing been
offered, and the contributing library received no signal at all — so the failure
was indistinguishable from success at both ends.

Two changes, and they are independent: an empty placeholder no longer counts as a
declaration, and every genuine collision is now reported.

**This patch adds public surface**, which a patch number cannot tell you:
`discarded` on `OpenApiMountOutcome`, and the `DiscardedComponent` type it holds.
Both are additive and nothing is removed or renamed, so the digit stays at a
patch under this project's versioning policy — which means this paragraph, rather
than the version, is what says there is something new to look for.

**Apply to a derived backend:** nothing is required, and no served document loses
anything it carried. A schema the application declares with a shape of its own
still wins, exactly as before. What changes is that a schema present only as
`{"type":"object","properties":{}}` — which `@nestjs/swagger` emits for every DTO
in a package built without its plugin — is now filled from the contribution
rather than preferred over it. Read `discarded` on the `OpenApiMountOutcome` to
see what a contributor offered and did not place; the boot log reports the same
entries.

### Added

- **`discarded` on `OpenApiMountOutcome`, and the `DiscardedComponent` type.**
  Lists every contributed component entry the document already declared with a
  shape of its own, naming the contributor, the member and the entry. Present
  whenever the document mounted, empty when every contribution was placed — an
  empty array reports that the merge looked and found none, which absence would
  confuse with not having looked.

  Carries the contributor's label because a collision is only actionable if you
  know whose entry lost: an application with several contributing libraries would
  otherwise be told a name was dropped without being told by whom.

  A warning reports the same entries on the way up, elided into a count on the
  same reasoning as the unsecured-operation line beside it — a library contributing a
  schema per DTO turns one collision into a hundred, and the version that prints
  them all is the one an operator learns to skip.

### Changed

- **A schema that describes no shape no longer counts as a declaration.** The
  merge still prefers what the document carries: a consumer authored theirs on
  purpose, and a library silently overwriting it is the worse defect wearing the
  other sign. But `@nestjs/swagger` emits `{"type":"object","properties":{}}` for
  every DTO in a package built without its plugin, so the name is never actually
  missing and a contributed schema under it would never be written. The more
  correct the library's own schema, the more completely it was discarded, because
  a correct schema and an empty one collide on the same key.

  This is the rule `mergeResponses` already applied to responses, arriving
  through a different placeholder — a `200` carrying a description and no
  `content` occupies its status the same way. Filling one in is additive: it
  constrains nothing before and describes a shape after.

  The test is deliberately narrow. `type` must be absent or `object`, because
  `{"type":"string"}` carries no properties and is nonetheless complete;
  reading "no properties" as "no shape" would discard a real schema, which is
  the failure this path exists to prevent. An empty `required` and a
  `description` do not change that; any other keyword, or a single property,
  makes the entry a declaration. A description the document
  wrote survives being filled in, the same carve-out `mergeResponses` makes.

  The carve-out applies to `schemas` alone. A parameter carries `name` and `in`
  rather than `properties`, so a schema-shaped emptiness test reads every one of
  them as a placeholder and would let a contributor overwrite one the consumer
  wrote — the precedence failure inverted, arriving through the fix for the
  other one.

  This package's own catalogue, under `openapi.includeCoreSchemas`, is placed by
  the same rule and before any library. A placeholder under a catalogue name is
  filled with the package's definition, so a library offering that name meets a
  declaration and is reported rather than outranking the package.

- **`fastify` and `@nestjs/platform-fastify` devDependency floors raised to
  `^5.12.5` and `^11.2.4`.** Shipped in the tarball's manifest only; `dist/` is
  unchanged by them.

## [1.6.0] - 2026-08-29

A readiness check that fails without rejecting left no record an operator would
ever read, and one that fails by rejecting left one per probe. Both are the same
missing seam, and this release adds it: the aggregator now holds the last state
of every check and reports each **change** — to its own logger, and to an
optional sink a consumer binds.

**Apply to a derived backend:** nothing is required. Transitions now reach Nest's
logger on every path, where before only a rejection did. Bind
`BYMAX_HEALTH_TRANSITION_SINK` to route them into a structured logging surface,
and read `cause.kind` to tell the three failure shapes apart. If you have written
a health reporter of your own, delete it — including any wrapper that races a
timer beneath `health.indicatorTimeoutMs` to recover a verdict, which this seam
makes unnecessary.

### Added

- **`IHealthTransitionSink`, bound under `BYMAX_HEALTH_TRANSITION_SINK`.**
  Receives one `HealthTransition` per change of readiness state, per check name —
  never one per probe. `@Optional()` and unbound by default, like
  `BYMAX_HEALTH_INDICATORS`, so a consumer's binding is never shadowed by a local
  one.

  With no sink the aggregator writes the transition to Nest's logger, so a
  readiness failure is never silent by default; binding one stands that line down
  in favour of the sink. Both destinations are usually the same logger in a
  consuming application, and two records of one transition side by side is the
  noise this feature exists to remove. The sink is handed the cause as structured
  data, strictly more than the line renders, so what reaches the log after that
  is the consumer's decision rather than this package's.

  The de-duplication rule lives in the aggregator rather than in the sink, and
  that is the whole point. A readiness check runs every few seconds, so a line
  per failing probe turns one outage into thousands of identical records that
  bury the one carrying the cause; leaving that rule to each consumer means every
  backend re-deriving it, slightly differently. A sink that never sees raw
  outcomes cannot get it wrong.

  Overlapping probes are ordered by when they started, not by when they
  finished. Readiness is not called one at a time — an orchestrator's probe and a
  load balancer's health check reach it concurrently — and a dependency that
  hangs until the bound elapses is exactly what makes an earlier probe finish
  last. Comparing states alone would write such an outage backwards: the later
  probe reports the recovery, and the earlier one's timeout lands behind it and
  reports the dependency down again on evidence that is already stale.

  The rule is asymmetric on a first observation, deliberately. A first
  observation that is **failing** is reported — a process that boots against a
  dependency already down would otherwise look healthy in the log forever — while
  a first observation that is healthy is not, since announcing the expected state
  would write one line per dependency on every boot.

- **`HealthTransitionCause`, distinguishing the three ways a check is down.**
  `reported-down` (the indicator answered and said so), `rejected` (carrying the
  summarized message, bounded to 300 characters), and `timed-out` (carrying the
  `timeoutMs` that elapsed). A discriminated union rather than a string, so a
  consumer switches exhaustively and the compiler names the arm it has not
  handled if a future version adds one.

  `timed-out` is the one that exists nowhere else. An indicator this package
  gave up on is never told, so it reports nothing, and a consumer racing its own
  timer beneath `indicatorTimeoutMs` still never learns the bound that actually
  applied. A hung dependency is also the common shape rather than a refused one:
  a database under load, a network partition and a paused container all hang,
  while a refusal returns immediately and would have been reported. The obstacle
  for a consumer is information, not effort — which is the argument for this
  living in the library at all.

### Fixed

- **An `Error` whose `message` is not a string broke the readiness aggregation.**
  `message` is a writable property, so `Object.assign(new Error(), { message:
null })` is an `Error` that reads without throwing and then throws on every
  string operation. The summarizer coerced a non-`Error` reason but trusted an
  `Error`'s own `message`, then measured and truncated it outside that guard.

  It surfaced where the guard was supposed to hold. Summarizing runs inside the
  rejection-to-`down` conversion, so an indicator rejecting with such an error
  rejected the whole aggregation: the probe answered `500` instead of `503`, and
  reported nothing about the dependencies that were healthy — the exact outcome
  the conversion exists to prevent.

  **This is present in 1.5.3 and earlier**, on the indicator path. The transition
  sink added in this release reaches the same summarizer, so the fix covers both.

- **An `async` timing sink could take the process down.** `ITimingSink.record`
  is declared to return `void`, and TypeScript accepts any return value in a
  void-returning position, so `async record()` compiles — and it is the natural
  shape when the backend behind the sink is async. Its rejection settled a
  microtask after the recorder's `try`/`catch` had exited, so instead of the
  contained failure the contract promises it became an unhandled rejection, able
  to kill the process under `--unhandled-rejections=strict`. An observer that can
  break what it observes is the one thing a fire-and-forget contract exists to
  rule out.

  Both the middleware and the deprecated interceptor were affected, and both now
  route delivery through one implementation rather than two copies of the same
  `try`/`catch` — the containment guarantee is worth exactly as much as its least
  careful copy. Nothing to change in a consumer: a sink that already returned
  synchronously behaves identically, and an `async` one is now caught.

  Found while reviewing the health transition sink, which had the same hole
  before release.

### Changed

- **A rejecting indicator is logged once per outage, not once per probe.** The
  aggregator already wrote a warning for a rejection, on every readiness check
  for as long as the dependency stayed down: roughly sixty identical lines for a
  ten-minute outage probed every ten seconds. That line now follows the
  transition rule like every other path. No API moves; log volume does, and a
  recovery now writes a line where nothing did before.

  This arrives with the upgrade, not with the binding — a deployment that wires
  no sink still stops repeating.

  The cost is stated rather than hidden: a dependency that stays down while its
  failure mode changes underneath keeps the cause observed **at the transition**.
  That is the trade for one line per outage instead of one per probe.

- **The root bundle's size budget moved from 15 to 17 KiB brotli**, measured
  14.25 → 15.82. Checked before the number moved: the transition contract is
  types-only and erases at build time, no module entered the root that was not
  already there, and the rationale prose was moved into the erased file — this
  bundle ships its comments — before the budget was touched.

## [1.5.3] - 2026-08-18

Three findings from a functional and security audit of a derived backend
running against real Postgres, Redis and MinIO, plus the corrections that
review found inside those fixes.

The one that reaches a running deployment: an unprotected `/metrics` was
documented as **requiring a credential**. The endpoint answers anyone when no
`metrics.authToken` is set — the documented "protected at the edge"
arrangement — and it inherited the document-level default instead of declaring
itself public. That is the opposite of what 1.5.0 fixed and the more dangerous
direction: documenting a guarded route as open fails loudly at the first
generated client that omits the credential, while documenting an open route as
guarded fails nowhere and hands the wrong answer to whoever opened the document
to ask what is exposed.

**Apply to a derived backend:** bump the dependency. Nothing to change in code.
If you serve a document and leave the scrape endpoint unprotected, re-render it
and confirm `/metrics` now carries `security: []`. If your page indexes reach
SQL, `maxOffset` is now available and is opt-in.

### Fixed

- **An unprotected `/metrics` was documented as requiring a credential.** This
  package writes an explicit `security: []` on its health probes so they do not
  inherit a document-level default, and did not do the same for the scrape
  endpoint. With `metrics.authToken` unset — the documented "protected at the
  edge" arrangement, where the endpoint answers anyone — `GET /metrics` fell
  through and inherited the default, so a document served by any backend with a
  default claimed a credential was required for an endpoint serving process
  metrics to whoever asked.

  Measured on a running derived backend, not reasoned about: no credential →
  `200` with the full Prometheus body, while the served document said
  `security: [{ bymaxAuthAccessCookie: [] }]`.

  **One half of the fix is covered by unit tests only, and that is worth saying
  rather than leaving it to look field-verified.** The reported symptom reaches
  a deployment through `openapi.security`, and that path was measured. Review
  then found the same hole on the other path — a document that arrives carrying
  its own default, whose `openapi.security` is therefore empty — and it is fixed
  by reading the effective default from the document that will be served. No
  consumer known to this project reaches that state today, so the only coverage
  that can be pointed at is this repository's tests — which is a statement about
  what is known, not a guarantee that nothing else exercises it. The health probes carried the same defect on
  that path and are fixed by the same change.

  This is the more dangerous of the two ways to describe a route wrongly, and
  the opposite of what 1.5.0 fixed. Documenting a **guarded** route as open
  fails loudly — a generated client omits the credential and gets a `401`.
  Documenting an **open** route as guarded fails nowhere, and hands the wrong
  answer to whoever opened the document to ask what is exposed.

### Added

- **`maxOffset`, a bound on how far into a dataset a request may start.**
  `normalizePageQuery` capped the page size through `maxLimit` and bounded the
  page index only for arithmetic safety, so `?page=1000000000&limit=20` resolved
  to `OFFSET 19999999980`. Harmless against an in-memory repository and paid in
  full by an offset-paginated database: twenty bytes of query for a table scan.

  It is **absent by default and deliberately so** — legitimate deep paging
  exists, and a silent ceiling would change the rows a working query returns.
  Set it wherever the page index reaches SQL. `0` is a valid bound meaning "the
  first page only"; any value that is not a non-negative safe integer reads as
  absent rather than as an invented cap. Clamping matches how `maxLimit` already
  behaves, and the resolved values come back in `meta`.

### Documentation

- **What the error filter classifies from, and what it cannot.** An error raised
  before any handler ran becomes a clean `4xx` because the filter recognizes it
  by **shape** — `expose: true` with a `4xx` status, the convention Node's body
  pipeline follows — not by class. An error carrying no such marking is a `500`
  even when a client caused it: a few kilobytes nested thousands of levels deep
  overflows the stack during validation and surfaces as `RangeError`, well under
  any size limit.

  That is deliberate. Mapping `RangeError` to a `4xx` would make the filter
  infer causation from an error class and would be wrong where it matters most —
  a genuine stack overflow in application code is a `500` that should page
  someone. Body-shape limits are the application's floor, applied in the one
  window where the body exists and nothing has walked it yet.

  **Apply to a derived backend:** cap nesting depth **after the body parser and
  before validation**, so a hostile body is rejected as the `400` it is instead
  of becoming a `5xx` that pollutes your error rate and writes a stack per
  request. On Express that means module middleware, not `app.use()` during
  bootstrap — measured, a middleware registered there runs ahead of Nest's own
  parser and sees `req.body` as `undefined`, so the guard inspects nothing and
  protects nothing while reading as present. Walk the parsed body iteratively; a
  recursive depth check on a hostile payload overflows the stack it exists to
  protect. The README carries the per-adapter table and a test that proves the
  floor by behaviour rather than by where it is registered.

## [1.5.2] - 2026-08-15

The production guard read `NODE_ENV` and nothing else, and treated an unset
variable as production. An application that validates its own `APP_ENV` and
never sets `NODE_ENV` was therefore classified as production on evidence it
never gave — the OpenAPI document was refused in a development deployment, with
no way to answer back. Two independent consumers reported the same split.

**Apply to a derived backend:** nothing to change. A deployment that sets
`NODE_ENV` behaves exactly as before. If yours validates its own variable
instead, pass it as `environment` and the document is served where that variable
says `development` or `test`.

### Added

- **`environment`, for applications that validate their own environment
  variable.** The production guard read `NODE_ENV` and nothing else, and treated
  an unset variable as production. An application that parses an `APP_ENV`
  through its config schema and never sets `NODE_ENV` was therefore classified
  as production on evidence it never gave — the OpenAPI document was refused in
  a development deployment, with no way to answer back. Two independent
  consumers reported the same split between the library's view of the
  environment and their own validated one.

  A top-level `environment` option is now consulted **where the process declares
  nothing**: `NODE_ENV` unset, or set to whitespace. `NODE_ENV` wins whenever it
  says anything at all, so no configured value can make a runtime that named
  itself production serve the document — asserted in both guards rather than in
  one. The declaration enters the same fail-closed classification, so an
  unrecognized name is production like any other: this is a second source for
  the value, never a second set of rules.

  The narrowing is stated rather than buried. Both guards previously classified
  from the process alone; now, in the single case where the process says
  nothing, the snapshot a consumer bound decides the answer, because there is
  nothing else to decide it with. Replacing a guess with a declaration is not an
  override, but it is a real change to what the second guard depends on.

  **Apply to a derived backend:** nothing to change. The option is optional and
  every existing classification is unchanged — a deployment that sets `NODE_ENV`
  behaves exactly as before.

## [1.5.1] - 2026-08-15

Documentation only; no source change. The 1.5.0 warning's known-limit note told
readers that no tool could catch the one shape the warning cannot report, and
that rendering the document twice was therefore the only check. That is true
only of something reading the rendered document alone — a consumer's own suite
knows the intent and can assert it on every commit — so the note was arguing
against the better practice.

**Apply to a derived backend:** nothing to change in code. Read the revised
"Documenting authentication" section and write the assertion it now shows; it
costs one test and replaces a manual step nobody remembers to run.

### Documentation

- **The credential-free warning's known limit no longer argues against the
  practice that covers it.** The README said no tool could distinguish a
  document that lost its requirements from one that never had any, and that
  rendering the document twice was therefore the only check. The first half is
  true only of something reading the rendered document alone; a consumer's own
  suite knows which of the two it is and can assert it on every commit. Saying
  otherwise did not merely overstate a limit — it told readers that the standing
  check they should write does not exist. The section now attributes the limit
  correctly, states why the warning cannot fire on that shape (it follows from
  the trigger, in every version), gives the assertion as the practice, and
  leaves render-and-diff the narrower job it is genuinely good at: seeing what
  moved when you change something, so you can turn it into an assertion.

- **A contributed scheme's presence is documented as part of the contributor's
  configuration.** Which security schemes a library contributes can depend on
  how that library is configured — the names are stable, their presence is not.
  A document-level default must therefore be derived from the same configuration
  the contributor reads. A literal is correct only for the configuration it was
  written against: elsewhere it either resolves while describing one of two
  credentials a route accepts (quietly incomplete) or names a scheme nobody
  declares (a failed document build). Guarding on whether the scheme exists
  clears the loud case and ships the quiet one.

- **What a document-level default does not let you say** is now stated. Its
  entries are alternatives applied to every operation that says nothing, so a
  backend with two credential families _can_ list both and nothing rejects it —
  the result asserts that either credential works for every inheriting route,
  which is false in the permissive direction. The minority family belongs in
  `openapi.operationSecurity`, which outranks the default.

## [1.5.0] - 2026-08-15

An OpenAPI document could stop requiring credentials without anything saying
so. Deleting a document-level `security` default — typically alongside the
per-operation entries a library has taken over describing — leaves every route
the backend itself owns with no requirement from any source, and the document
stays valid, no requirement dangles, and the runtime still answers `401`. The
only observable change is that a client generated from the document stops
sending credentials.

**Apply to a derived backend:** bump the dependency. No code change is needed.
If the boot log now names operations, they are the ones a generated client will
call without credentials — set `openapi.security`, or mark each public with an
explicit `[]` in `openapi.operationSecurity`.

### Added

- **The document build warns when an operation ends up requiring no credential
  at all.** Deleting a document-level `security` default — typically alongside
  the per-operation entries a library has taken over describing — leaves every
  route the backend itself owns with no requirement from any source. Nothing
  catches it today: the document is valid, no requirement dangles so
  `assertSchemesDeclared` is satisfied, the runtime still answers `401` so a
  status-code probe finds nothing, and a consumer's document test stays green if
  it asserts only the operations it enumerated. The only observable change is
  that a client generated from the document sends no credentials.
  `applyBymaxOpenApi` now emits one warning per build naming the affected
  operations, capped at ten with a count of the rest.

  It warns and never throws — an API that is public on purpose is legitimate —
  and the trigger is narrow so the line stays worth reading: only when the
  document declares no top-level `security`, **and** at least one other
  operation does state a requirement, **and** the operation is not one of the
  three this package registers. An explicit `[]` — from `operationSecurity`, a
  decorator, or a library's fragment — states the intent and stops the report.
  The known limit is documented rather than closed: a document with nothing
  explicit anywhere is indistinguishable from an API that is public on purpose,
  so removing _every_ requirement at once is not warned. Render the document
  with and without your libraries and diff the operations you mount.

## [1.4.0] - 2026-08-13

HTTP metrics were blind to every request that did not reach a handler. Nest runs
**middleware → guards → interceptors → pipes → handler**, and the recorder was an
interceptor, so authentication failures, authorization failures, throttled
requests and unknown paths were never counted. Measured on a running
application, three requests — a handler success, a guard rejection, an unknown
path — produced **one** sample. A deployment could be under a credential-stuffing
run, a privilege probe or route enumeration with a flat error graph, which makes
this a security fix rather than an observability improvement.

**Apply to a derived backend:** bump the dependency. No code change is needed.
Expect new `401`/`403`/`429` series on routes that already existed, a new
`route="<unmatched>"` series for `404`s, and a **lower success rate** — the
denominator finally includes the rejections. Existing `status_code="200"` series
keep their values.

### Security

- **Requests rejected before a handler are now counted.** The recorder moved
  from `APP_INTERCEPTOR` to middleware (`BymaxTimingMiddleware`), applied to
  every route when `timing.enabled` is `true`. Nest runs middleware, then
  guards, then interceptors: a request a guard rejects never reached
  `intercept()`, and a request matching no route never reached a controller.
  Measured on a real application, three requests — a handler success, a guard
  rejection and an unknown path — produced exactly **one** sample. `401`, `403`,
  `429` and `404` were all invisible, which is to say a deployment could be under
  a credential-stuffing run, a privilege probe or route enumeration with a flat
  error graph. All six cases are now counted, and the sample is emitted on the
  response's `'close'` event rather than `'finish'`, so a client that hangs up
  mid-request — what a scanner does — is counted too.
- **The root path is recorded.** On Express the middleware is mounted at `'/'`
  rather than through a wildcard pattern. The unbraced `'*splat'` skips the root outright,
  and the braced `'{*splat}'` that Nest 11's migration guide prescribes stops
  matching the _prefixed_ root once an application calls `setGlobalPrefix` —
  which production applications almost always do. That was reported as
  nest#14520 and fixed by nest#14522, whose regression test covers Fastify;
  measured on `@nestjs/core` 11.1.28 with the Express adapter, the prefixed root
  still reaches no middleware while the route itself answers `200`. Both
  patterns were measured against the mount, which matched every path in both
  configurations. Fastify needs the opposite choice — see the next entry. One
  limit remains and is documented: module middleware is scoped to the global
  prefix, so a request outside it entirely reaches no middleware.
- **Fastify records the same labels as Express**, which the documented support
  for both platforms had been promising without any test behind it. Nest runs
  middleware on Fastify through `@fastify/middie`, whose `runMiddie` calls
  `run(req.raw, reply.raw, next)` and copies only `id`, `hostname`, `protocol`,
  `ip`, `ips`, `log`, `query` and `body` onto that raw request — never
  `routeOptions`. The recorder therefore saw no route metadata at all and would
  have labelled every Fastify request `<unmatched>`, destroying the per-route
  breakdown and making a scan indistinguishable from ordinary traffic. Worse,
  `forRoutes('/')` is a mount on Express but an **exact match** on Fastify, so
  most requests produced no sample whatsoever. The module now selects the mount
  per adapter and registers an `onRequest` hook on Fastify that carries the
  resolved template to the recorder. Covered by a new Fastify end-to-end suite.
- **Unmatched requests record a bounded label.** A request that matched no route
  is recorded as `<unmatched>` (exported as `UNMATCHED_ROUTE`), never the
  requested path. The previous raw-URL fallback would have let anyone mint one
  Prometheus time series per probe, so counting scanner traffic under it would
  have turned this fix into a memory-exhaustion vector.

### Changed

- **`ITimingSink` implementations now receive more samples**, including requests
  that never reached a handler. Sinks that assumed "one sample per completed
  request" should expect "one sample per closed request". The built-in metrics
  bridge needs no change; a dashboard filtering on `2xx` sees its numbers
  unchanged and its error rates become correct.
- **No status is relabelled**, and that is deliberate. A client that hangs up
  mid-handler was already counted — destroying the socket does not cancel the
  JavaScript already running, so the handler finished and the interceptor
  recorded an ordinary `200` — and it still is, once, under the same `200`.
  Introducing a sentinel status for aborts would rewrite the value of
  `status_code="200"` series that already exist in every deployment, moving
  error-rate panels with no change in traffic. Whether an abort deserves its own
  status is a separate decision from whether the request is counted at all, and
  this release makes only the second one.
- **The timing recorder is registered once, not twice.** The middleware
  **replaced** the interceptor rather than joining it — two recorders would
  double every rate an alert threshold is tuned against, which is a quieter
  failure than the one being fixed.

### Deprecated

- **`TimingInterceptor`** is superseded by `BymaxTimingMiddleware` and is no
  longer registered by `BymaxCoreModule`. It stays exported so an application
  that wired it by hand keeps compiling; registering it alongside the middleware
  records a second sample for every request that reaches a handler.

### Added

- **`BymaxTimingMiddleware` and `UNMATCHED_ROUTE`** are exported from the package
  root.
- **A library can describe its own routes in a consumer's document.** A provider
  marked `@BymaxOpenApiContributor()` returns OpenAPI fragments keyed by handler
  identity — `'AuthController.login'` — and they are merged onto the operations
  those handlers produced. It exists because the two obvious alternatives do
  not work: decorating a library's controllers with `@nestjs/swagger` would load
  that peer in every application importing the library, and a consumer-side map
  keyed by path cannot be written by a library mounted through
  `RouterModule.register`, which does not know its own final paths.
- **`openapi.operationIdFactory`**, plus the exported `OpenApiOperationIdFactory`
  type. This package now always installs a factory so it can learn which handler
  produced which operation, and **delegates the id string** — to this option when
  set, to the format `@nestjs/swagger` itself produces otherwise. Choosing the id
  instead would have renamed every operation in every published document and
  broken any client generated from one; a test compares both documents to keep
  that true if the peer's format ever changes.
- **The contract types** `IOpenApiContributor`, `OpenApiFragment`,
  `OpenApiFragmentObject` and `OpenApiHandlerKey`, exported from `./openapi` so a
  sibling library can target them at its own compile time.
- **`BYMAX_OPENAPI_CONTRACT_VERSION`**, and a required `contractVersion` on every
  fragment. A fragment crosses a boundary between independently released
  packages, and on that boundary compile-time types protect nothing: each side
  type-checks against its own installed copy, so only the value travelling at
  runtime can say which shape it is. A revision this package does not speak fails
  the build naming both. Required rather than inferred from absence, following
  the pattern Kubernetes objects use for `apiVersion` — an optional discriminator
  is unambiguous only while exactly one revision exists, which is precisely when
  nobody checks it.

### Fixed

- **`DiscoveryModule` is imported when only the document is enabled.** It was
  imported on the synchronous registration path only when readiness discovery or
  metrics could scan, so an application enabling nothing but OpenAPI had no
  scanner — and a library's description of its own routes would have been
  silently dropped.

### Notes

- Deriving fragments from validation decorators is deliberately **not** in this
  package: it takes no dependency on any validation library. A library that
  wants its schemas to track its own decorators generates them in its own build,
  where that dependency already exists, and commits the result with a test
  asserting generated matches committed — so drift fails in the repository that
  caused it. An application's own DTOs need none of this; `@nestjs/swagger`'s CLI
  plugin already derives them, which is the route a precompiled library lacks.

## [1.3.2] - 2026-08-12

A consumer audit of the served document found that it described the library's
promises rather than the deployment: routes of features that were switched off
were still listed, the contributed schemas were never referenced by any
operation, and nothing said which operations needed authentication. Everything
below is additive — no option changes meaning, no existing document loses an
entry it had.

**Apply to a derived backend:** bump the dependency. The document improves with
no code change; the two new options are opt-in.

### Added

- **`openapi.security` and `openapi.operationSecurity`.** A document-level
  default requirement, plus per-operation overrides keyed `"<METHOD> <path>"`.
  An empty array marks an operation public, which is the specification's own way
  of overriding the default — and it matters for generated clients, since an
  operation with _absent_ security inherits the document default and a client
  would attach credentials to a public registration endpoint.
- **The operation key is a documented contract**, with `OpenApiOperationKey` and
  `OperationSecurityMap` exported as types so a sibling library can ship a
  plain-data map of its own operations and have it checked at its own compile
  time, with no runtime coupling. The path is written exactly as documented,
  **including any global prefix** — `@nestjs/swagger` puts `setGlobalPrefix` into
  the documented paths, so a library shipping such a map should expose a function
  taking the prefix rather than a frozen constant.
- **A key addressing no operation fails the document build**, listing both the
  keys that missed and the operations that exist. A stale key would otherwise
  leave a route silently documented as authenticated when it is not, or the
  reverse. Failing is safe here: the document is only ever built outside
  production.
- **A requirement naming an undeclared security scheme fails the same way.** A
  requirement is a reference, and a reference to nothing produces a document
  whose security cannot be resolved — a client generator looks the name up in
  `components.securitySchemes`, finds nothing, and either fails or emits an
  unauthenticated client. Configuring the requirement and forgetting the scheme
  is one edit apart. A scheme the document itself declares counts as declared,
  and marking an operation public names no scheme, so it needs none.

### Fixed

- **A disabled feature's routes are no longer documented.** With
  `metrics: { enabled: false }` the runtime answers `GET /metrics` with a 404
  envelope — on `forRootAsync` the controller is mounted unconditionally and
  guards each request, because route metadata is fixed before the async options
  resolve — while the document still advertised it. The filter reads the same
  resolved snapshot the guard reads, so the two cannot drift. `@nestjs/swagger`
  documents paths as the application serves them — the global prefix, and under
  `enableVersioning({ type: URI })` the version segment that follows it, so
  `/api/v1/metrics` — and both are **read from the application** rather than
  inferred from the document. Versioning matters as much as the prefix: without
  it, every versioned application kept advertising the routes of a feature it
  had switched off, and its health probes lost the payload schema and the public
  marking this package contributes. Inference is the trap: an application whose routes all sit under one
  controller prefix would have that treated as the global one, and a consumer
  route ending in `/health/live` deleted as though this package owned it. What
  leaves is also the **operation**, not the path item — a method the consumer
  mounted on the same path survives, and the path disappears only once nothing
  is left under it.
- **The automatic security policy is stated for `GET` alone.** These controllers
  expose no other method, so a consumer's `POST` on the same path is theirs and
  no longer inherits a requirement written for ours.
- **The envelope response follows the envelope feature.** With
  `envelope.enabled` off, errors are shaped by Nest or by the consumer's own
  handler, so documenting this package's envelope described a body the
  deployment never sends. The health response is a separate feature and is
  unaffected.
- **A response written as a bare `$ref` is a declaration.** It carries no
  `content`, so the placeholder rule would have overwritten it — discarding the
  reference and leaving `$ref` beside sibling keys, which is not a valid
  response object.
- **`BymaxMetricsAuth` is reserved while a scrape token is configured.** The
  name was silently overwritten or silently lost depending on where the other
  definition came from, and the losing case left the scrape operation pointing
  at a scheme that is not the bearer token the runtime checks. It now fails the
  document build with the collision named.
- **The contributed schemas are referenced by the operations that return them.**
  They shipped orphaned: `components.schemas` carried the envelope, the health
  response and the pagination shapes while no operation pointed at any of them,
  so a generated client had no error type at all. Every operation now carries a
  `default` response referencing `BymaxErrorEnvelope`, and the health endpoints
  an explicit `200` referencing `BymaxHealthResponse`. Gated by
  `includeCoreSchemas`, because referencing a schema that was not contributed
  would leave a dangling `$ref`.
- **A response is judged by whether it declares a shape.** `@nestjs/swagger`
  emits a placeholder `200` with a description and no content for every handler,
  so a plain "existing always wins" rule would never have written a contributed
  schema. A response carrying `content` is a real declaration and is untouched;
  one without it is filled in, keeping any description already written.
- **The library documents the security of its own three routes.** The health
  probes are marked public — an orchestrator polls them holding no credential —
  and the scrape endpoint carries a bearer requirement, with its scheme, exactly
  when `metrics.authToken` is set. The library owns both the routes and the
  option, so no consumer should have to restate either.

### Documentation

- The metrics naming rules are framed as an adoption guideline for sibling
  libraries, with the reason the rules live here: a Prometheus registry is a flat
  namespace, so two libraries picking the same metric name collide at the
  _consumer's_ boot, in an application neither library's CI ever assembles. A
  contributing library is asked to publish its own metric list; this package
  deliberately keeps no central catalogue.
- `applyBymaxOpenApi` documents that testing its enabled path under Jest needs
  `NODE_OPTIONS=--experimental-vm-modules`, because the optional peer is reached
  through a dynamic `import()`. Only the enabled case fails without it, which is
  what makes the omission confusing.

## [1.3.1] - 2026-08-11

A patch fixing a defect that existed only in the published artifact: `applyBymaxOpenApi` threw on
every consumer boot, including consumers that never enabled the OpenAPI document. No API changed —
the type declarations are byte-identical to `1.3.0` apart from one added documentation comment.

**Apply to a derived backend:** `pnpm up @bymax-one/nest-core`. No code change on the consumer
side; the DI token identities are internal to the package.

### Fixed

- **`applyBymaxOpenApi` resolves the options registered by `BymaxCoreModule` again.** The DI
  tokens were minted with `Symbol()`. This package ships one bundle per published subpath with the
  shared internals inlined into each, so `core.tokens` existed twice at runtime — once in
  `dist/index.cjs`, once in `dist/openapi/index.cjs` — and `Symbol('X') !== Symbol('X')`. The
  provider bound by the package root carried one identity and the `./openapi` helper looked up
  another, so `app.get()` found nothing and the helper threw its "could not resolve
  BYMAX_CORE_OPTIONS" error with `BymaxCoreModule` correctly registered. Under Nest's default
  `abortOnError` that took down the process. The feature flag did not protect anyone: the helper
  resolves the options before it reads `openapi.enabled`, so an application with the document
  switched off failed exactly the same way. Every token is now minted with `Symbol.for` against the
  runtime's global symbol registry, which is immune to bundle duplication by construction.
  `./health`, `./metrics` and `./pagination` were audited and carry no DI token at all, so
  `./openapi` was the only subpath where the defect could manifest; the remaining tokens are
  converted anyway, so a future subpath that starts consuming one is safe before the fact.

### Internal

- **The consumer load gate now boots a real application against the packed tarball.** It registers
  `BymaxCoreModule.forRootAsync` from the package root, calls `applyBymaxOpenApi` from the
  `./openapi` subpath, and asserts all three outcomes — disabled, mounted outside production, and
  refused in production — in ESM and in CommonJS. The unit suite structurally could not catch this
  class of defect: under ts-jest every module is loaded once, so tokens shared between two entries
  are the same object however they were minted, and the bug only exists once the code is bundled.
  The gate fails against the `1.3.0` artifact and passes against this one.
- The token specs assert that every exported token round-trips through `Symbol.for`, swept from the
  module namespace rather than a hand-maintained list, so a token added later is covered without
  anyone remembering to add it.

## [1.3.0] - 2026-08-11

Coordinated ecosystem release aligning every `@bymax-one/*` package after the ioredis 6 /
bullmq 6 migration. **No source, runtime, or public-API change in this package** — the
published `dist/` is byte-identical to `1.2.2`; the changes below are development
and CI tooling only.

### Changed

- Bumped the `dev-dependencies` group with 3 updates. None of these reaches the published bundle.
- Bumped the pinned `pnpm/action-setup` CI action from 6.0.9 to 6.0.10.
- Bumped the pinned `github/codeql-action/upload-sarif` CI action from 4.37.4 to 4.37.6 in the
  codeql group.

## [1.2.2] - 2026-08-10

Remediation of a local audit's metrics-auth and pagination-bound findings (merged in #62). No
API changed.

### Fixed

- **Offset-safe page cap.** `normalizePageQuery` resolves the limit first and caps `page` to
  `floor(MAX_SAFE_INTEGER / limit) + 1`, so a hostile `page` can no longer drive
  `(page - 1) * limit` past the safe-integer range and lose precision before a repository computes
  its offset.
- **The `/metrics` bearer scheme is matched case-insensitively.** An HTTP auth scheme is
  case-insensitive (RFC 7235) and may be separated from the credential by more than one space or a
  tab; the check now accepts `bearer`/`BEARER`/mixed case and that whitespace, and anchors the
  scheme to the start of the header to close a mid-string smuggling path.
- **A misconfigured scrape token fails closed.** A `metrics.authToken` configured empty or
  whitespace-only is now rejected at boot instead of being silently treated as unset — which left
  `/metrics` open. A real token is kept verbatim.

### Documentation

- `metrics.authToken` is documented in the README and the technical specification, including a
  protected-scrape example.

## [1.2.1] - 2026-08-08

A patch: the envelope fix below changes a response status for a class of client errors, without
touching the module's API or any option.

### Fixed

- **An error carrying a 4xx status it marked exposable keeps that status, instead of collapsing to 500.** Express's body pipeline throws `http-errors` instances before any handler runs — a payload
  past the limit is `PayloadTooLargeError` (413), malformed JSON is a `SyntaxError` (400), an
  unsupported media type is 415. None is a Nest `HttpException`, so each reached the generic
  500 collapse: a client that sent too large a body, or malformed JSON, was told the server failed,
  and a monitor counted a 5xx for a request that never entered the application. The filter now reads
  the `expose: true` flag and the numeric status these carry and honours it — restricted to the 4xx
  range, because a self-reported 5xx is still a server failure whose account of itself must not
  surface, so it stays a generic 500.

## [1.2.0] - 2026-08-08

Both entries change what a caller receives, which is why this is a minor rather than a patch: an
application wiring `@bymax-one/nest-auth` starts seeing that library's own error codes where it
previously saw one collapsed `BYMAX_BAD_REQUEST`, and a deployment with a feature disabled starts
answering `404` where it answered `500`.

### Fixed

- **A feature disabled on the `forRootAsync` path answers `404` instead of `500`.** Route metadata
  is fixed before the async options resolve, so the health and metrics controllers register
  regardless and guard at request time. That guard threw a plain `Error`, which the envelope
  renders as `BYMAX_INTERNAL_ERROR` — so every consumer registering asynchronously with
  `metrics: { enabled: false }`, which is the ordinary configuration and the one that keeps the
  optional `prom-client` peer unloaded, served an unauthenticated `/metrics` that answered a
  server error to anyone who asked. It counted as a real failure in alerting, in error budgets and
  in any uptime check pointed at the service, describing a state nothing was wrong with.

  The route now reads as absent, which is what the caller would have seen had the framework been
  able to skip the registration. Only the feature's _absence_ is normalised: a resolved path that
  disagrees with the route the controller was registered at is a genuine misconfiguration and
  still throws.

- **A domain error's `details` reach the caller, and a nested `{ error: { … } }` body is read as
  readily as a flat one.** The filter passed an explicit `code` through but dropped the structured
  context beside it, and recognised the fields only when they sat directly on the response.

  `@bymax-one/nest-auth` builds `{ error: { code, message, details } }`, so a backend wiring both
  libraries rendered every distinct auth failure identically — a duplicate e-mail, a password below
  the policy floor, a missing field all arrived as `BYMAX_BAD_REQUEST` / `"Auth Exception"` with no
  details. A client could not branch on the failure, and neither could whoever was debugging it.

  A nested object is followed only when it carries a string `code`, since `error` is an ordinary
  word for a response body to use; a flat code still wins over a nested one; and a `details` value
  that is neither an array nor an object — including the `null` `AuthException` writes to mean
  "none" — is omitted rather than reshaped, so the field stays present only when context exists.

## [1.1.1] - 2026-08-07

**Documentation and tooling.** `dist/` differs from `1.1.0` only in the text of the comments
described below; no runtime code changed.

### Changed

- **Equivalent mutants are documented in the source instead of only in the report.** The nine
  now carry `// Stryker disable next-line <Mutator>: <reason>` on the line they apply to,
  which is the convention now shared across the `@bymax-one/nest-*` libraries. The measured
  score moves from **98.76%** to **100%** — no test and no production logic changed; Stryker
  excludes an ignored mutant from the denominator instead of counting it as one the suite
  failed to kill.

  Two needed the block `disable`/`restore` form, because `next-line` binds to the following
  statement and those mutants do not sit on one: the cursor-parse catch body, and
  `setExtras({ isGlobal: true }, …)` inside the builder chain. The second was already known —
  the note above that call said a directive does not attach there and left the mutant counted.
  That prose is now the directive's reason, and the block brackets the builder statement alone
  so nothing else in the file loses its `ObjectLiteral` mutants. Both were confirmed by
  running them: the pass reports zero survivors where it reported nine.

- The README claimed **Zero suppressions** as a rule. It states what is true now: every
  suppression carries its reason, in the grammar Stryker parses.

### Added

- `check:mutants` gate (`scripts/check-mutation-directives.mjs`) — validates every
  `// Stryker` comment against the parser's own regular expression, rejecting a reason
  written after `--` instead of a colon, a reason wrapped onto a second comment line, a stray
  comma in the mutator list, and a mutator name Stryker does not know, which matches nothing
  and so silences nothing. Wired into CI and `prepublishOnly`.

## [1.1.0] - 2026-08-05

Four optional integrations, each off by default and each loading nothing until it
is turned on: OpenAPI documents in development, health-indicator discovery, a
metrics contribution contract, and OpenTelemetry trace correlation.

### Added

- **OpenAPI documents, development only.** A new `openapi` option block and a new
  `./openapi` subpath exporting `applyBymaxOpenApi`. Enabling the block and calling
  the helper once during bootstrap serves an interactive UI and the raw document,
  carrying the schemas this package already owns — the error envelope and its code
  catalog, the health response, and the offset and cursor page shapes with their
  query parameters.

  `@nestjs/swagger` is an optional peer, reached only through a lazy dynamic import,
  exactly like `prom-client`: an application that leaves the feature off never loads
  it, and enabling the feature without installing it fails at boot with a message
  naming the package and the install command.

  The schemas are contributed as plain specification objects rather than decorated
  classes. A decorator runs when its class is defined, so describing these contracts
  with `@ApiProperty` would load the peer in every application that imports this
  package, including the ones that never enable the feature.

  A contributed entry never overwrites one the document already defines.

- **Health-indicator discovery.** A new `health.autoDiscover` option and a
  `@BymaxHealthIndicator()` marker, exported from the `./health` subpath alongside
  the contract it belongs to. With discovery enabled, every marked provider in the
  application joins readiness — so a library an application merely imports can
  contribute its own check without the application registering anything.

  Discovery matches the marker, never the shape of an object: a provider that
  happens to expose a `name` and a `check` is not a readiness probe, and scraping
  one in would let an unrelated failure take an application out of rotation. A
  provider that is marked but does not implement `IHealthIndicator` fails the boot
  naming the class, rather than being skipped silently.

  Explicit registration still wins: an indicator bound under
  `BYMAX_HEALTH_INDICATORS` keeps its name and its position, and a discovered one
  with the same name is dropped. Discovered indicators are sorted by name, so the
  `checks` array is stable across restarts. The provider graph is walked once, at
  bootstrap.

  Off by default. It changes which failures can fail a readiness probe, which is
  a decision an application makes rather than one it inherits from its imports.

- **A metrics contribution contract.** A new `./metrics` subpath exporting
  `IMetricsContributor` and a `@BymaxMetricsContributor()` marker. A marked provider
  is handed the registry once at bootstrap and registers its own collectors, so a
  library's metrics appear on the application's existing scrape endpoint with
  nothing wired.

  Contributors receive the registry rather than injecting `BYMAX_METRICS_REGISTRY`:
  a library that injected the token would depend on this package's DI tokens, and
  therefore on the module. Receiving it as an argument means the only thing a
  contributing library imports is the contract and the marker.

  Registration failures are rethrown with the contributor named and the original
  error chained. `prom-client` reports a duplicate metric name but not who
  registered it, which in an application composing several libraries is the hard
  half of the question. Contributors run sorted by class name, so a collision fails
  the same way on every boot.

  No separate flag: contribution rides on the metrics feature. With metrics
  disabled no contributor runs and `prom-client` is still never loaded.

  This is the one subpath whose types name `prom-client`. Implementing the contract
  means constructing `prom-client` collectors, so anyone importing it already
  depends on the peer; every other subpath stays free of it.

- **Trace correlation.** A new `telemetry` option block reads the active OpenTelemetry
  span and carries its identifiers into the request-timing sample, into the exception
  filter's observability seam, and — behind `telemetry.exposeTraceId` — into the error
  envelope served to the client.

  `@opentelemetry/api` is an optional peer. Unlike the other two it is read on every
  request, so it is loaded once at bootstrap rather than at the point of use, and only
  when the feature is enabled.

  This package reads; it never traces. No span is created, no SDK configured, no
  exporter registered: all of that belongs to the instrumentation an operator already
  runs, and duplicating it would produce two spans per request.

  A request with nothing recording, or an all-zero span context, resolves to no trace:
  the fields are absent rather than set to a sentinel. Trace identifiers are never used
  as metric labels — a trace id is unbounded, and one unbounded label is enough to make
  a scrape endpoint the most expensive route in a service.

### Changed

- **The marker-based provider scan is now shared.** Readiness discovery and metrics
  contribution use one scan, which reads Nest's provider graph, matches a literal
  metadata key, and labels each match by class name — falling back to the provider
  token for an anonymous class. Behavior is unchanged for readiness.

### Security

- **A trace id is not published in a response body by default.** `telemetry.exposeTraceId`
  is off: a trace id is not a secret, but in a response it tells a caller that a tracing
  backend exists and hands them the identifier correlating their request with everything
  else in that trace. With the option off the identifiers still reach the timing sample and
  the logging seam.
- **The OpenAPI document is never served in production.** `NODE_ENV` decides, and
  the decision is fail-closed: only `development` and `test` are non-production, so
  an unset or unrecognized value is production. The guard runs in two independent
  layers — the option resolver forces the feature off, and the bootstrap helper
  refuses again without trusting that resolution — and there is no override. Asking
  for the document in production is a no-op with a warning, not an error, so one
  configuration can be shared across environments.

### Notes

- `applyBymaxOpenApi` must be called **before** `app.listen()`. Mounting the document
  re-registers routes on the HTTP adapter, and doing that against an
  already-initialized Express 5 application replaces the router: every other route,
  including this package's health endpoints, stops resolving.

## [1.0.1] - 2026-08-04

**Behaviour change on the readiness endpoint.** A failing indicator's message no
longer appears in the HTTP response by default; it goes to the logger instead.

### Security

- **The readiness response no longer publishes an indicator's failure message.**
  `GET /health/ready` returned `details.error` carrying the rejecting indicator's
  `Error#message`. That endpoint is typically unauthenticated and reachable by
  whatever probes it — and an indicator rarely authors its own failure text: it
  writes `await this.redis.ping()` and lets the driver's error propagate. Driver
  errors carry hosts, ports and, for a connection string, credentials. An
  indicator failing with `connection refused: postgres://<user>:<password>@db:5432`
  served that string to anyone who could reach the probe.

  A failing check is now `{ name, status: 'down' }` and nothing more. The message
  is written to Nest's `Logger` instead, so the diagnostic survives in a channel
  that already has access control rather than being lost.

  `health.exposeIndicatorErrors` (default `false`) puts it back in the response
  for local debugging — the same shape, and the same warning, as
  `envelope.exposeInternals`. The library made opposite choices about the same
  risk in two places; they now agree.

  `timedOutAfterMs` is unaffected: that number is one this library chose, not text
  an indicator produced.

### Changed

- **The Health and Security Model sections describe the split**, and the
  configuration table documents the new option. The previous text said an
  indicator "cannot leak more than it already chose to put in a message", which
  assigned a choice the indicator's author usually never makes.

## [1.0.0] - 2026-08-03

First published release. Everything below ships in it.

The `Fixed` and `Security` entries record defects found and corrected before
publication, not regressions any consumer saw — there is no earlier release to
have regressed from. They are kept because the reasoning is worth having.

### Added

- Repository scaffold: `package.json` with the three-subpath exports map (`.`, `./pagination`, `./health`), zero direct dependencies, and the required peer set
- Strict TypeScript configuration (base, build, jest, e2e variants) and a three-entry tsup build producing ESM + CJS + `.d.ts`
- Flat ESLint config, Prettier, and local commit governance (husky, commitlint, lint-staged)
- Jest unit and aggregated coverage configurations enforcing a 100% threshold on every axis, plus the Stryker mutation-testing configuration for the pre-release gate
- CI, CodeQL, OpenSSF Scorecard, and tag-driven release workflows, Dependabot, and issue templates
- Zero-dependency bundle-size and dogfood smoke-test guard scripts
- `BymaxCoreModule` with `forRoot` and `forRootAsync`, conditional registration per feature, and an `isGlobal` extra
- Error envelope: a stable, versioned JSON contract with a `BYMAX_` error-code catalog and custom-code pass-through
- Request timing interceptor: one sample per request to a pluggable `ITimingSink`, with a configurable slow-request flag
- Pagination subpath (`./pagination`): offset and cursor helpers, with an opaque, validated cursor codec
- Health subpath (`./health`): a pluggable indicator contract behind liveness and readiness endpoints
- Optional Prometheus metrics endpoint: a lazily-loaded optional peer, with default HTTP request-count and duration metrics
- An end-to-end test suite proving both registration paths, all features together, and every feature disabled
- The complete public README: feature tour, configuration reference, and integration examples
- Mutation-testing gate at the family threshold (score at least 95, `break: 95`), with the surviving mutants documented as genuine equivalents
- Bundle-size budgets calibrated to the real release artifacts (KiB brotli per subpath, headroom below 2x)

- **`pnpm check:exports`** runs `attw --pack . --profile strict` against the packed
  tarball. Its absence is why both defects above went unnoticed: a source-level
  typecheck compiles `src` and never resolves through the `exports` map.
- **`pnpm check:runtime`** packs the tarball, lays it out the way npm would, and
  loads every subpath from it in ESM _and_ CommonJS, asserting the expected values
  are really exported. `attw` proves the declarations resolve; it never runs the
  JavaScript. Both gates run in CI.

### Fixed

- **CommonJS consumers resolved ESM type declarations.** The `exports` map
  declared a single `types` condition, so `require()` landed on `.d.ts` instead of
  `.d.cts` — `attw --profile strict` reports it as _Masquerading as ESM_ on every
  subpath. Types are now declared per condition.

- **`node10` type resolution failed outright**: the manifest carried no complete
  set of `main`, `module`, `types` and `typesVersions`. All four are now present.

### Security

- **Peer floors raised to exclude known-vulnerable NestJS versions.** The declared
  ranges were `@nestjs/common ^11.0.0` and `@nestjs/core ^11.0.0`, and both
  admitted versions carrying published advisories:

  | Peer             | Advisory                                                                                                                                    | Vulnerable                    | New floor  |
  | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- | ---------- |
  | `@nestjs/common` | [GHSA-cj7v-w2c7-cp7c](https://github.com/advisories/GHSA-cj7v-w2c7-cp7c) — remote code execution via the `Content-Type` header              | `>= 11.0.0-next.1, < 11.0.16` | `^11.0.16` |
  | `@nestjs/core`   | [GHSA-36xv-jgw5-4q75](https://github.com/advisories/GHSA-36xv-jgw5-4q75) — improper neutralization of special elements in downstream output | `<= 11.1.17`                  | `^11.1.18` |

  A peer range is a statement about which versions this library supports. A floor
  below a published advisory tells a consumer that a vulnerable install is a
  supported one, and nothing in their tooling contradicts it — the install resolves
  cleanly and silently. Corrected before the first publish, so no released version
  ever carried the permissive range. No runtime behaviour changed.

[1.1.0]: https://github.com/bymaxone/nest-core/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/bymaxone/nest-core/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/bymaxone/nest-core/releases/tag/v1.0.0
[1.1.1]: https://github.com/bymaxone/nest-core/compare/v1.1.0...v1.1.1
[1.3.2]: https://github.com/bymaxone/nest-core/compare/v1.3.1...v1.3.2
[1.3.1]: https://github.com/bymaxone/nest-core/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/bymaxone/nest-core/compare/v1.2.2...v1.3.0
[1.2.2]: https://github.com/bymaxone/nest-core/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/bymaxone/nest-core/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/bymaxone/nest-core/compare/v1.1.1...v1.2.0
[1.4.0]: https://github.com/bymaxone/nest-core/compare/v1.3.2...v1.4.0
[1.5.0]: https://github.com/bymaxone/nest-core/compare/v1.4.0...v1.5.0
[1.5.1]: https://github.com/bymaxone/nest-core/compare/v1.5.0...v1.5.1
[1.5.2]: https://github.com/bymaxone/nest-core/compare/v1.5.1...v1.5.2
[1.5.3]: https://github.com/bymaxone/nest-core/compare/v1.5.2...v1.5.3
[1.6.0]: https://github.com/bymaxone/nest-core/compare/v1.5.3...v1.6.0
[1.6.1]: https://github.com/bymaxone/nest-core/compare/v1.6.0...v1.6.1
[1.6.2]: https://github.com/bymaxone/nest-core/compare/v1.6.1...v1.6.2
[1.6.3]: https://github.com/bymaxone/nest-core/compare/v1.6.2...v1.6.3
[1.6.4]: https://github.com/bymaxone/nest-core/compare/v1.6.3...v1.6.4
[1.6.5]: https://github.com/bymaxone/nest-core/compare/v1.6.4...v1.6.5
[1.6.6]: https://github.com/bymaxone/nest-core/compare/v1.6.5...v1.6.6
[1.6.7]: https://github.com/bymaxone/nest-core/compare/v1.6.6...v1.6.7
[1.6.8]: https://github.com/bymaxone/nest-core/compare/v1.6.7...v1.6.8
[1.6.9]: https://github.com/bymaxone/nest-core/compare/v1.6.8...v1.6.9
[1.6.10]: https://github.com/bymaxone/nest-core/compare/v1.6.9...v1.6.10
[1.6.13]: https://github.com/bymaxone/nest-core/compare/v1.6.10...v1.6.13
[1.6.14]: https://github.com/bymaxone/nest-core/compare/v1.6.13...v1.6.14
[1.6.15]: https://github.com/bymaxone/nest-core/compare/v1.6.14...v1.6.15
[1.6.24]: https://github.com/bymaxone/nest-core/compare/v1.6.23...v1.6.24
[1.6.23]: https://github.com/bymaxone/nest-core/compare/v1.6.22...v1.6.23
[1.6.22]: https://github.com/bymaxone/nest-core/compare/v1.6.21...v1.6.22
[1.6.21]: https://github.com/bymaxone/nest-core/compare/v1.6.20...v1.6.21
[1.6.20]: https://github.com/bymaxone/nest-core/compare/v1.6.19...v1.6.20
[1.6.19]: https://github.com/bymaxone/nest-core/compare/v1.6.18...v1.6.19
[1.6.18]: https://github.com/bymaxone/nest-core/compare/v1.6.17...v1.6.18
[1.6.17]: https://github.com/bymaxone/nest-core/compare/v1.6.16...v1.6.17
[1.6.16]: https://github.com/bymaxone/nest-core/compare/v1.6.15...v1.6.16
[Unreleased]: https://github.com/bymaxone/nest-core/compare/v1.9.1...HEAD
[1.9.1]: https://github.com/bymaxone/nest-core/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/bymaxone/nest-core/compare/v1.8.7...v1.9.0
[1.8.7]: https://github.com/bymaxone/nest-core/compare/v1.8.6...v1.8.7
[1.8.6]: https://github.com/bymaxone/nest-core/compare/v1.8.5...v1.8.6
[1.8.5]: https://github.com/bymaxone/nest-core/compare/v1.8.4...v1.8.5
[1.8.4]: https://github.com/bymaxone/nest-core/compare/v1.8.3...v1.8.4
[1.8.3]: https://github.com/bymaxone/nest-core/compare/v1.8.2...v1.8.3
[1.8.2]: https://github.com/bymaxone/nest-core/compare/v1.8.1...v1.8.2
[1.8.1]: https://github.com/bymaxone/nest-core/compare/v1.8.0...v1.8.1
[1.8.0]: https://github.com/bymaxone/nest-core/compare/v1.7.4...v1.8.0
[1.7.4]: https://github.com/bymaxone/nest-core/compare/v1.7.3...v1.7.4
[1.7.3]: https://github.com/bymaxone/nest-core/compare/v1.7.2...v1.7.3
[1.7.2]: https://github.com/bymaxone/nest-core/compare/v1.7.1...v1.7.2
[1.7.1]: https://github.com/bymaxone/nest-core/compare/v1.7.0...v1.7.1
[1.7.0]: https://github.com/bymaxone/nest-core/compare/v1.6.26...v1.7.0
[1.6.26]: https://github.com/bymaxone/nest-core/compare/v1.6.25...v1.6.26
[1.6.25]: https://github.com/bymaxone/nest-core/compare/v1.6.24...v1.6.25
